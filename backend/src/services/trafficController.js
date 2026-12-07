const db = require('../db/database');
const { DIRECTIONS, buildSignalMap } = require('../domain/invariants');
const { computeNextStep } = require('../domain/stateMachine');
const { selectBestDirection } = require('../domain/scheduler');
const { sendCommandToController, processControllerResponse } = require('./controllerService');

const activeTimers = {};
const timerTokens = {};
const holdAckPending = {};

const SIMULATED_PLC_ACK_MS = 120;
const DEFAULT_MANUAL_TTL_MS = 30000;
let stateChangeListener = null;

function setStateChangeListener(listener) {
    stateChangeListener = typeof listener === 'function' ? listener : null;
}

function notifyStateChange(junctionId) {
    if (!stateChangeListener) return;
    try {
        const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);
        if (!junction) return;
        const queues = db.prepare('SELECT * FROM queues WHERE junction_id = ?').all(junctionId);
        stateChangeListener(junctionId, {
            junction: {
                ...junction,
                desired_signals: buildSignalMap(junction.desired_state, junction.desired_direction),
                actual_signals: buildSignalMap(junction.actual_state, junction.actual_direction)
            },
            queues
        });
    } catch (err) {
        console.error('State change listener error:', err.message);
    }
}

function cancelTimer(junctionId) {
    if (activeTimers[junctionId]) {
        clearTimeout(activeTimers[junctionId]);
        delete activeTimers[junctionId];
    }
    timerTokens[junctionId] = (timerTokens[junctionId] || 0) + 1;
}

function scheduleWithToken(junctionId, delayMs, fn) {
    cancelTimer(junctionId);
    const token = timerTokens[junctionId];
    activeTimers[junctionId] = setTimeout(() => {
        if (timerTokens[junctionId] !== token) return;
        delete activeTimers[junctionId];
        fn();
    }, Math.max(0, delayMs));
}

function getQueuesMap(junctionId) {
    const rows = db.prepare('SELECT * FROM queues WHERE junction_id = ?').all(junctionId);
    const map = {};
    for (const q of rows) {
        map[q.direction] = q;
    }
    return map;
}

function pickEmergencyDirection(queuesObj, now) {
    const emergencyOnly = {};
    for (const [dir, q] of Object.entries(queuesObj)) {
        if (q.vehicle_count > 0 && q.highest_priority === 'EMERGENCY') {
            emergencyOnly[dir] = q;
        }
    }
    const best = selectBestDirection(emergencyOnly, now);
    return best.direction;
}

function dispatchTransition(junctionId, nextState, nextDirection, options = {}) {
    const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);
    if (!junction || junction.mode === 'DEGRADED' || junction.controller_status !== 'ONLINE') {
        return;
    }

    const { commandId } = sendCommandToController(junctionId, nextState, nextDirection);
    notifyStateChange(junctionId);
    const shouldHoldAck = Boolean(options.holdAck || holdAckPending[junctionId]);

    // Hold final GREEN (or immediate step) when manual PLC ACK testing is requested
    if (shouldHoldAck && nextState === 'GREEN') {
        delete holdAckPending[junctionId];
        return;
    }

    if (!options.holdAck) {
        scheduleWithToken(junctionId, SIMULATED_PLC_ACK_MS, () => {
            handleControllerResponse(junctionId, 'ACKED', commandId);
        });
    }
}

function runJunctionLogic(junctionId, options = {}) {
    const now = Date.now();
    const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);

    if (!junction || junction.mode === 'DEGRADED' || junction.controller_status !== 'ONLINE') {
        cancelTimer(junctionId);
        return;
    }

    // Do not issue overlapping hardware commands if one is already PENDING
    const pendingCmd = db.prepare(`
        SELECT id FROM controller_commands
        WHERE junction_id = ? AND status = 'PENDING'
        ORDER BY sent_at DESC LIMIT 1
    `).get(junctionId);

    if (pendingCmd) {
        return;
    }

    const queuesObj = getQueuesMap(junctionId);
    let targetDirection = null;

    if (junction.mode === 'MANUAL') {
        targetDirection = junction.desired_direction;
    } else if (junction.mode === 'EMERGENCY') {
        targetDirection = pickEmergencyDirection(queuesObj, now);
        if (!targetDirection) {
            // All emergency vehicles have cleared -> return safely to AUTOMATIC
            db.prepare(`UPDATE junctions SET mode = 'AUTOMATIC', updated_at = ? WHERE id = ?`).run(now, junctionId);
            db.prepare(`
                INSERT INTO audit_log (junction_id, event_type, mode, details, created_at)
                VALUES (?, 'EMERGENCY_CLEARED', 'AUTOMATIC', ?, ?)
            `).run(junctionId, JSON.stringify({ reason: 'All emergency vehicles cleared' }), now);

            const best = selectBestDirection(queuesObj, now);
            targetDirection = best.direction;
        }
    } else {
        const best = selectBestDirection(queuesObj, now);
        targetDirection = best.direction;
    }

    if (options.holdAck) {
        holdAckPending[junctionId] = true;
    } else if (junction.mode !== 'MANUAL') {
        delete holdAckPending[junctionId];
    }

    const refreshedJunction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);
    const step = computeNextStep(refreshedJunction, targetDirection, now);

    if (step.action === 'IDLE' || step.action === 'HOLD') {
        // Ensure desired_state matches actual_state while idle/holding
        if (
            refreshedJunction.desired_state !== refreshedJunction.actual_state ||
            refreshedJunction.desired_direction !== refreshedJunction.actual_direction
        ) {
            db.prepare(`UPDATE junctions SET desired_state = ?, desired_direction = ?, updated_at = ? WHERE id = ?`)
              .run(refreshedJunction.actual_state, refreshedJunction.actual_direction, now, junctionId);
        }

        // Only poll on a slow interval while holding or idle
        scheduleWithToken(junctionId, step.delayMs, () => {
            runJunctionLogic(junctionId);
        });
        return;
    }

    if (step.action === 'TRANSITION') {
        if (step.delayMs <= 20) {
            dispatchTransition(junctionId, step.nextState, step.nextDirection, options);
        } else {
            scheduleWithToken(junctionId, step.delayMs, () => {
                dispatchTransition(junctionId, step.nextState, step.nextDirection, options);
            });
        }
    }
}

function handleControllerResponse(junctionId, status, commandId = null) {
    const result = processControllerResponse(junctionId, status, commandId);
    if (result.error) {
        return result;
    }

    if (status === 'NACKED' || status === 'OFFLINE') {
        cancelTimer(junctionId);
        notifyStateChange(junctionId);
        return result;
    }

    if (status === 'ACKED' || status === 'ONLINE') {
        notifyStateChange(junctionId);
        runJunctionLogic(junctionId);
    }

    return result;
}

function triggerTrafficCheck(junctionId) {
    const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);
    if (!junction || junction.mode === 'DEGRADED' || junction.controller_status !== 'ONLINE') {
        return;
    }

    // Wake up idle ALL_RED junction immediately when vehicles arrive
    if (junction.actual_state === 'ALL_RED') {
        runJunctionLogic(junctionId);
    } else if (junction.mode === 'EMERGENCY') {
        runJunctionLogic(junctionId);
    }
}

function handleEmergency(junctionId, direction) {
    const now = Date.now();
    const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);
    if (!junction) return;

    if (junction.mode === 'DEGRADED' || junction.controller_status !== 'ONLINE') {
        db.prepare(`
            INSERT INTO audit_log (junction_id, event_type, direction, mode, details, created_at)
            VALUES (?, 'EMERGENCY_BLOCKED_DEGRADED', ?, 'DEGRADED', ?, ?)
        `).run(junctionId, direction, JSON.stringify({ reason: 'Controller offline/degraded, maintaining ALL_RED fail-safe' }), now);
        return;
    }

    db.transaction(() => {
        db.prepare(`
            UPDATE junctions
            SET mode = 'EMERGENCY', desired_direction = ?, manual_expires_at = NULL, updated_at = ?
            WHERE id = ?
        `).run(direction, now, junctionId);

        db.prepare(`
            INSERT INTO audit_log (junction_id, event_type, direction, from_state, mode, details, created_at)
            VALUES (?, 'EMERGENCY_PREEMPTION', ?, ?, 'EMERGENCY', ?, ?)
        `).run(junctionId, direction, junction.actual_state, JSON.stringify({ emergency_direction: direction }), now);
    })();

    console.log(`🚨 [${junctionId}] EMERGENCY preemption triggered for ${direction} (current: ${junction.actual_state} ${junction.actual_direction || ''})`);

    // Immediately evaluate safe transition: if GREEN on another dir, computeNextStep goes YELLOW (5s) -> ALL_RED (2s) -> GREEN
    cancelTimer(junctionId);
    runJunctionLogic(junctionId);
}

function runWatchdogs() {
    const now = Date.now();

    // 1. Controller command timeout watchdog -> DEGRADED / FAIL_SAFE
    const expiredCommands = db.prepare(`
        SELECT * FROM controller_commands
        WHERE status = 'PENDING' AND timeout_at < ?
    `).all(now);

    for (const cmd of expiredCommands) {
        db.transaction(() => {
            const j = db.prepare('SELECT actual_state, actual_direction FROM junctions WHERE id = ?').get(cmd.junction_id);
            db.prepare(`UPDATE controller_commands SET status = 'TIMEOUT' WHERE id = ?`).run(cmd.id);
            db.prepare(`
                UPDATE junctions
                SET mode = 'DEGRADED',
                    controller_status = 'OFFLINE',
                    actual_state = 'ALL_RED',
                    actual_direction = NULL,
                    desired_state = 'ALL_RED',
                    desired_direction = NULL,
                    manual_expires_at = NULL,
                    state_entered_at = ?,
                    updated_at = ?
                WHERE id = ?
            `).run(now, now, cmd.junction_id);

            db.prepare(`
                INSERT INTO audit_log (junction_id, event_type, direction, from_state, to_state, mode, details, created_at)
                VALUES (?, 'FAIL_SAFE_TRIGGER', ?, ?, 'ALL_RED', 'DEGRADED', ?, ?)
            `).run(cmd.junction_id, j?.actual_direction || null, j?.actual_state || null, JSON.stringify({ reason: 'Controller ACK Timeout', command_id: cmd.id }), now);
        })();

        cancelTimer(cmd.junction_id);
        notifyStateChange(cmd.junction_id);
        console.log(`⏰ Timeout for command ${cmd.id} at ${cmd.junction_id} -> DEGRADED`);
    }

    // 2. Manual override expiration watchdog -> return to AUTOMATIC
    const expiredManuals = db.prepare(`
        SELECT id FROM junctions
        WHERE mode = 'MANUAL' AND manual_expires_at IS NOT NULL AND manual_expires_at < ?
    `).all(now);

    for (const j of expiredManuals) {
        db.transaction(() => {
            db.prepare(`
                UPDATE junctions
                SET mode = 'AUTOMATIC', manual_expires_at = NULL, updated_at = ?
                WHERE id = ?
            `).run(now, j.id);

            db.prepare(`
                INSERT INTO audit_log (junction_id, event_type, mode, details, created_at)
                VALUES (?, 'MANUAL_EXPIRED', 'AUTOMATIC', ?, ?)
            `).run(j.id, JSON.stringify({ reason: 'Manual override TTL expired' }), now);
        })();

        runJunctionLogic(j.id);
    }
}

function recoverJunctionsOnStartup() {
    runWatchdogs();
    const now = Date.now();
    const junctions = db.prepare('SELECT * FROM junctions').all();
    for (const j of junctions) {
        // Ensure state_entered_at is populated on older rows
        if (!j.state_entered_at) {
            db.prepare('UPDATE junctions SET state_entered_at = ? WHERE id = ?').run(now, j.id);
        }

        // Normalize legacy rows that had GREEN/YELLOW without a recorded direction
        if ((j.actual_state === 'GREEN' || j.actual_state === 'YELLOW') && !j.actual_direction) {
            db.prepare(`
                UPDATE junctions
                SET actual_state = 'ALL_RED', actual_direction = NULL, desired_state = 'ALL_RED', desired_direction = NULL, state_entered_at = ?, updated_at = ?
                WHERE id = ?
            `).run(now, now, j.id);
            db.prepare(`
                INSERT INTO audit_log (junction_id, event_type, from_state, to_state, mode, details, created_at)
                VALUES (?, 'CRASH_RECOVERY', ?, 'ALL_RED', ?, ?, ?)
            `).run(j.id, j.actual_state, j.mode, JSON.stringify({ reason: 'Missing direction on persisted active state, reset to ALL_RED' }), now);
        }

        // Normalize MANUAL rows without desired_direction
        if (j.mode === 'MANUAL' && !j.desired_direction) {
            db.prepare(`UPDATE junctions SET mode = 'AUTOMATIC', manual_expires_at = NULL, updated_at = ? WHERE id = ?`)
              .run(now, j.id);
        }

        // If a non-expired PENDING command survived restart, re-schedule its ACK
        if (j.controller_status === 'ONLINE') {
            const pending = db.prepare(`SELECT id FROM controller_commands WHERE junction_id = ? AND status = 'PENDING' ORDER BY sent_at DESC LIMIT 1`).get(j.id);
            if (pending) {
                scheduleWithToken(j.id, SIMULATED_PLC_ACK_MS, () => {
                    handleControllerResponse(j.id, 'ACKED', pending.id);
                });
                continue;
            }
        }
        runJunctionLogic(j.id);
    }
}

function executeJunctionCommand(junctionId, body = {}) {
    const { command, direction, hold_ack, ttl_seconds } = body || {};
    const now = Date.now();

    const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);
    if (!junction) {
        const err = new Error('Junction not found');
        err.statusCode = 404;
        throw err;
    }

    if (command === 'MANUAL_GREEN_REQUEST') {
        if (!DIRECTIONS.includes(direction)) {
            const err = new Error(`direction must be one of: ${DIRECTIONS.join(', ')}`);
            err.statusCode = 400;
            throw err;
        }
        if (junction.mode === 'EMERGENCY') {
            const err = new Error('Cannot apply manual override while EMERGENCY preemption is active');
            err.statusCode = 409;
            throw err;
        }
        if (junction.mode === 'DEGRADED' || junction.controller_status !== 'ONLINE') {
            const err = new Error('Junction is in DEGRADED fail-safe mode. Recover controller to ONLINE first.');
            err.statusCode = 409;
            throw err;
        }

        const ttlMs = Number.isFinite(ttl_seconds) && ttl_seconds > 0
            ? Math.min(ttl_seconds * 1000, 300000)
            : DEFAULT_MANUAL_TTL_MS;
        const expiresAt = now + ttlMs;

        db.transaction(() => {
            db.prepare(`
                UPDATE junctions
                SET mode = 'MANUAL', desired_direction = ?, manual_expires_at = ?, updated_at = ?
                WHERE id = ?
            `).run(direction, expiresAt, now, junctionId);

            db.prepare(`
                INSERT INTO audit_log (junction_id, event_type, direction, mode, details, created_at)
                VALUES (?, 'MANUAL_OVERRIDE', ?, 'MANUAL', ?, ?)
            `).run(
                junctionId,
                direction,
                JSON.stringify({ command, target_direction: direction, expires_at: expiresAt }),
                now
            );
        })();

        runJunctionLogic(junctionId, { holdAck: Boolean(hold_ack) });
        notifyStateChange(junctionId);

        const pending = db.prepare(`
            SELECT id FROM controller_commands WHERE junction_id = ? AND status = 'PENDING' ORDER BY sent_at DESC LIMIT 1
        `).get(junctionId);

        return {
            message: `Manual green requested for ${direction} (enforcing safe clearance sequence)`,
            junction_id: junctionId,
            mode: 'MANUAL',
            desired_direction: direction,
            manual_expires_at: expiresAt,
            pending_command_id: pending ? pending.id : null
        };
    }

    if (command === 'RETURN_TO_AUTOMATIC') {
        if (junction.mode === 'DEGRADED' || junction.controller_status !== 'ONLINE') {
            const err = new Error('Controller is offline/degraded. Bring controller ONLINE first.');
            err.statusCode = 409;
            throw err;
        }
        if (junction.mode === 'EMERGENCY') {
            const err = new Error('Cannot return to automatic while an EMERGENCY vehicle is still active.');
            err.statusCode = 409;
            throw err;
        }

        db.transaction(() => {
            db.prepare(`
                UPDATE junctions
                SET mode = 'AUTOMATIC', manual_expires_at = NULL, updated_at = ?
                WHERE id = ?
            `).run(now, junctionId);

            db.prepare(`
                INSERT INTO audit_log (junction_id, event_type, from_state, mode, details, created_at)
                VALUES (?, 'MODE_CHANGE', ?, 'AUTOMATIC', ?, ?)
            `).run(junctionId, junction.actual_state, JSON.stringify({ command }), now);
        })();

        runJunctionLogic(junctionId);
        notifyStateChange(junctionId);

        return { message: 'Returned to automatic mode', junction_id: junctionId, mode: 'AUTOMATIC' };
    }

    const err = new Error('Unknown command. Supported: MANUAL_GREEN_REQUEST, RETURN_TO_AUTOMATIC');
    err.statusCode = 400;
    throw err;
}

module.exports = {
    runJunctionLogic,
    triggerTrafficCheck,
    handleEmergency,
    handleControllerResponse,
    executeJunctionCommand,
    setStateChangeListener,
    notifyStateChange,
    runWatchdogs,
    recoverJunctionsOnStartup,
    cancelTimer
};

const db = require('../db/database');
const { isValidTransition, isSafeSignalMap, buildSignalMap } = require('../domain/invariants');

const COMMAND_TIMEOUT_MS = 5000;

/**
 * Sends a signal change command to the controller hardware simulation.
 * Updates desired_state / desired_direction while keeping actual_state unchanged until ACK.
 */
const sendCommandToController = db.transaction((junctionId, targetState, targetDirection = null) => {
    const now = Date.now();
    const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);
    if (!junction) {
        const err = new Error(`Junction '${junctionId}' not found`);
        err.statusCode = 404;
        throw err;
    }

    // Enforce hard safety invariants before issuing hardware command
    if (!isValidTransition(junction.actual_state, junction.actual_direction, targetState, targetDirection)) {
        const err = new Error(
            `Safety invariant blocked transition ${junction.actual_state}(${junction.actual_direction}) -> ${targetState}(${targetDirection})`
        );
        err.statusCode = 409;
        throw err;
    }

    if (!isSafeSignalMap(buildSignalMap(targetState, targetDirection))) {
        const err = new Error(`Safety invariant blocked unsafe signal state ${targetState}(${targetDirection})`);
        err.statusCode = 409;
        throw err;
    }

    // Supersede any stale PENDING commands for this junction
    db.prepare(`
        UPDATE controller_commands
        SET status = 'SUPERSEDED'
        WHERE junction_id = ? AND status = 'PENDING'
    `).run(junctionId);

    // Update desired state on junction
    db.prepare(`
        UPDATE junctions
        SET desired_state = ?, desired_direction = ?, updated_at = ?
        WHERE id = ?
    `).run(targetState, targetDirection, now, junctionId);

    const timeoutAt = now + COMMAND_TIMEOUT_MS;
    const result = db.prepare(`
        INSERT INTO controller_commands (junction_id, command_type, target_state, target_direction, status, sent_at, timeout_at)
        VALUES (?, 'SET_SIGNAL', ?, ?, 'PENDING', ?, ?)
    `).run(junctionId, targetState, targetDirection, now, timeoutAt);

    return {
        commandId: result.lastInsertRowid,
        timeoutAt
    };
});

/**
 * Processes a controller response (ACKED, NACKED, OFFLINE, or ONLINE recovery).
 */
const processControllerResponse = db.transaction((junctionId, status, commandId = null) => {
    const now = Date.now();
    const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(junctionId);
    if (!junction) {
        return { error: `Junction '${junctionId}' not found`, statusCode: 404 };
    }

    if (status === 'ONLINE') {
        db.prepare(`
            UPDATE controller_commands SET status = 'CANCELLED'
            WHERE junction_id = ? AND status = 'PENDING'
        `).run(junctionId);

        db.prepare(`
            UPDATE junctions
            SET controller_status = 'ONLINE',
                mode = 'AUTOMATIC',
                desired_state = 'ALL_RED',
                desired_direction = NULL,
                actual_state = 'ALL_RED',
                actual_direction = NULL,
                manual_expires_at = NULL,
                state_entered_at = ?,
                updated_at = ?
            WHERE id = ?
        `).run(now, now, junctionId);

        db.prepare(`
            INSERT INTO audit_log (junction_id, event_type, from_state, to_state, mode, details, created_at)
            VALUES (?, 'CONTROLLER_RECOVERED', ?, 'ALL_RED', 'AUTOMATIC', ?, ?)
        `).run(junctionId, junction.actual_state, JSON.stringify({ status: 'ONLINE' }), now);

        return {
            message: 'Controller recovered ONLINE. Junction returned to AUTOMATIC at ALL_RED.',
            controller_status: 'ONLINE',
            mode: 'AUTOMATIC',
            actual_state: 'ALL_RED',
            actual_direction: null
        };
    }

    if (status === 'NACKED' || status === 'OFFLINE') {
        db.prepare(`
            UPDATE controller_commands
            SET status = ?, acked_at = ?
            WHERE junction_id = ? AND status = 'PENDING'
        `).run(status, now, junctionId);

        db.prepare(`
            UPDATE junctions
            SET controller_status = ?,
                mode = 'DEGRADED',
                desired_state = 'ALL_RED',
                desired_direction = NULL,
                actual_state = 'ALL_RED',
                actual_direction = NULL,
                manual_expires_at = NULL,
                state_entered_at = ?,
                updated_at = ?
            WHERE id = ?
        `).run(status, now, now, junctionId);

        db.prepare(`
            INSERT INTO audit_log (junction_id, event_type, direction, from_state, to_state, mode, details, created_at)
            VALUES (?, 'FAIL_SAFE_TRIGGER', ?, ?, 'ALL_RED', 'DEGRADED', ?, ?)
        `).run(junctionId, junction.actual_direction, junction.actual_state, JSON.stringify({ reason: status }), now);

        return {
            message: `Controller ${status}. System entered DEGRADED fail-safe mode (ALL_RED).`,
            controller_status: status,
            mode: 'DEGRADED',
            actual_state: 'ALL_RED',
            actual_direction: null
        };
    }

    if (status === 'ACKED') {
        const command = commandId
            ? db.prepare(`SELECT * FROM controller_commands WHERE id = ? AND junction_id = ? AND status = 'PENDING'`).get(commandId, junctionId)
            : db.prepare(`SELECT * FROM controller_commands WHERE junction_id = ? AND status = 'PENDING' ORDER BY sent_at DESC LIMIT 1`).get(junctionId);

        if (!command) {
            return { error: 'No pending command found for this junction', statusCode: 404 };
        }

        // Re-verify safety invariants at commit time
        if (!isValidTransition(junction.actual_state, junction.actual_direction, command.target_state, command.target_direction)) {
            db.prepare(`UPDATE controller_commands SET status = 'REJECTED_INVARIANT' WHERE id = ?`).run(command.id);
            return { error: 'Command rejected by safety invariant check', statusCode: 409 };
        }

        db.prepare(`UPDATE controller_commands SET status = 'ACKED', acked_at = ? WHERE id = ?`)
          .run(now, command.id);

        db.prepare(`
            UPDATE junctions
            SET controller_status = 'ONLINE',
                actual_state = ?,
                actual_direction = ?,
                state_entered_at = ?,
                updated_at = ?
            WHERE id = ?
        `).run(command.target_state, command.target_direction, now, now, junctionId);

        // Reset wait fairness timer for the direction whose GREEN phase just ended
        if (junction.actual_state === 'GREEN' && command.target_state === 'YELLOW' && junction.actual_direction) {
            db.prepare(`
                UPDATE queues SET last_served_at = ?
                WHERE junction_id = ? AND direction = ?
            `).run(now, junctionId, junction.actual_direction);
        }

        db.prepare(`
            INSERT INTO audit_log (junction_id, event_type, direction, from_state, to_state, mode, details, created_at)
            VALUES (?, 'STATE_TRANSITION', ?, ?, ?, ?, ?, ?)
        `).run(
            junctionId,
            command.target_direction || junction.actual_direction,
            junction.actual_state,
            command.target_state,
            junction.mode,
            JSON.stringify({ command_id: command.id, target_direction: command.target_direction }),
            now
        );

        return {
            message: 'Command ACKED successfully',
            command_id: command.id,
            actual_state: command.target_state,
            actual_direction: command.target_direction
        };
    }

    return { error: 'Invalid status. Expected ACKED, NACKED, OFFLINE, or ONLINE.', statusCode: 400 };
});

module.exports = {
    COMMAND_TIMEOUT_MS,
    sendCommandToController,
    processControllerResponse
};

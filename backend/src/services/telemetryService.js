const db = require('../db/database');
const { DIRECTIONS } = require('../domain/invariants');
const { PRIORITY_SCORES } = require('../domain/scheduler');

const VALID_VEHICLE_TYPES = Object.keys(PRIORITY_SCORES);
const VALID_EVENT_TYPES = ['VEHICLE_ARRIVED', 'VEHICLE_CLEARED'];

function recomputeQueueMetrics(junctionId, direction, fallbackCount, fallbackPriority, fallbackOldest) {
    const activeVehicles = db.prepare(`
        SELECT vehicle_type, arrived_at
        FROM vehicle_states
        WHERE junction_id = ? AND direction = ? AND status = 'PRESENT'
    `).all(junctionId, direction);

    if (fallbackCount <= 0) {
        return { vehicle_count: 0, highest_priority: null, oldest_wait_since: null };
    }

    if (activeVehicles.length > 0) {
        let bestPriority = null;
        let bestRank = -1;
        let oldestArrived = null;

        for (const v of activeVehicles) {
            const rank = PRIORITY_SCORES[v.vehicle_type] || 0;
            if (rank > bestRank) {
                bestRank = rank;
                bestPriority = v.vehicle_type;
            }
            if (v.arrived_at && (oldestArrived === null || v.arrived_at < oldestArrived)) {
                oldestArrived = v.arrived_at;
            }
        }

        // If legacy seeded queue had extra untracked count, preserve higher priority if needed
        if (fallbackCount > activeVehicles.length && fallbackPriority) {
            const fallbackRank = PRIORITY_SCORES[fallbackPriority] || 0;
            if (fallbackRank > bestRank) {
                bestPriority = fallbackPriority;
            }
        }

        return {
            vehicle_count: fallbackCount,
            highest_priority: bestPriority,
            oldest_wait_since: oldestArrived || fallbackOldest
        };
    }

    return {
        vehicle_count: fallbackCount,
        highest_priority: fallbackPriority,
        oldest_wait_since: fallbackOldest
    };
}

function validateTelemetryPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return 'Payload must be a JSON object';
    }
    const { event_id, junction_id, vehicle_id, vehicle_type, direction, event_type, sequence_no, timestamp } = payload;

    if (typeof event_id !== 'string' || !event_id.trim()) return 'Valid event_id is required';
    if (typeof junction_id !== 'string' || !junction_id.trim()) return 'Valid junction_id is required';
    if (typeof vehicle_id !== 'string' || !vehicle_id.trim()) return 'Valid vehicle_id is required';
    if (!VALID_VEHICLE_TYPES.includes(vehicle_type)) {
        return `vehicle_type must be one of: ${VALID_VEHICLE_TYPES.join(', ')}`;
    }
    if (!DIRECTIONS.includes(direction)) {
        return `direction must be one of: ${DIRECTIONS.join(', ')}`;
    }
    if (!VALID_EVENT_TYPES.includes(event_type)) {
        return `event_type must be one of: ${VALID_EVENT_TYPES.join(', ')}`;
    }
    if (!Number.isInteger(sequence_no) || sequence_no < 0) {
        return 'sequence_no must be a non-negative integer';
    }
    if (timestamp === undefined || timestamp === null || Number.isNaN(Number(new Date(timestamp).getTime()))) {
        return 'Valid timestamp is required';
    }
    return null;
}

const processTelemetryTransaction = db.transaction((payload) => {
    const now = Date.now();
    const {
        event_id,
        junction_id,
        vehicle_id,
        vehicle_type,
        direction,
        event_type,
        sequence_no,
        timestamp
    } = payload;

    const parsedTimestamp = typeof timestamp === 'number' ? timestamp : new Date(timestamp).getTime();

    // 1. Verify junction exists
    const junction = db.prepare('SELECT id, mode FROM junctions WHERE id = ?').get(junction_id);
    if (!junction) {
        const err = new Error(`Junction '${junction_id}' not found`);
        err.statusCode = 404;
        throw err;
    }

    // 2. Idempotent Deduplication by event_id
    const existingEvent = db.prepare('SELECT event_id FROM telemetry_events WHERE event_id = ?').get(event_id);
    if (existingEvent) {
        const q = db.prepare('SELECT vehicle_count FROM queues WHERE junction_id = ? AND direction = ?').get(junction_id, direction);
        return {
            status: 'IGNORED',
            reason: 'DUPLICATE_EVENT_ID',
            message: 'Duplicate event_id ignored idempotently',
            current_queue: q ? q.vehicle_count : 0
        };
    }

    // 3. Record raw telemetry event
    db.prepare(`
        INSERT INTO telemetry_events
        (event_id, junction_id, vehicle_id, vehicle_type, direction, event_type, sequence_no, event_timestamp, received_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(event_id, junction_id, vehicle_id, vehicle_type, direction, event_type, sequence_no, parsedTimestamp, now);

    // Ensure queue row exists
    let queue = db.prepare('SELECT * FROM queues WHERE junction_id = ? AND direction = ?').get(junction_id, direction);
    if (!queue) {
        db.prepare('INSERT INTO queues (junction_id, direction, vehicle_count, highest_priority, oldest_wait_since) VALUES (?, ?, 0, NULL, NULL)')
          .run(junction_id, direction);
        queue = db.prepare('SELECT * FROM queues WHERE junction_id = ? AND direction = ?').get(junction_id, direction);
    }

    // 4. Out-of-order sequence_no protection per (junction_id, vehicle_id)
    const vehicleState = db.prepare('SELECT * FROM vehicle_states WHERE junction_id = ? AND vehicle_id = ?').get(junction_id, vehicle_id);
    if (vehicleState && sequence_no <= vehicleState.last_sequence_no) {
        db.prepare(`
            INSERT INTO audit_log (junction_id, event_type, direction, mode, details, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(
            junction_id,
            event_type,
            direction,
            junction.mode,
            JSON.stringify({
                event_id,
                vehicle_id,
                vehicle_type,
                sequence_no,
                last_sequence_no: vehicleState.last_sequence_no,
                out_of_order: true
            }),
            now
        );

        return {
            status: 'IGNORED_OUT_OF_ORDER',
            message: `Out-of-order sequence_no (${sequence_no} <= ${vehicleState.last_sequence_no}) safely ignored`,
            current_queue: queue.vehicle_count
        };
    }

    // 5. Update per-vehicle state & queue safely
    let newCount = queue.vehicle_count;
    let fallbackPriority = queue.highest_priority;
    let fallbackOldest = queue.oldest_wait_since;

    if (event_type === 'VEHICLE_ARRIVED') {
        const alreadyPresent = vehicleState && vehicleState.status === 'PRESENT';

        db.prepare(`
            INSERT INTO vehicle_states (junction_id, vehicle_id, vehicle_type, direction, status, last_sequence_no, arrived_at, updated_at)
            VALUES (?, ?, ?, ?, 'PRESENT', ?, ?, ?)
            ON CONFLICT(junction_id, vehicle_id) DO UPDATE SET
                vehicle_type = excluded.vehicle_type,
                direction = excluded.direction,
                status = 'PRESENT',
                last_sequence_no = excluded.last_sequence_no,
                arrived_at = CASE WHEN vehicle_states.status = 'PRESENT' THEN vehicle_states.arrived_at ELSE excluded.arrived_at END,
                updated_at = excluded.updated_at
        `).run(junction_id, vehicle_id, vehicle_type, direction, sequence_no, now, now);

        if (!alreadyPresent) {
            newCount += 1;
        }
        const currentRank = PRIORITY_SCORES[fallbackPriority] || 0;
        const incomingRank = PRIORITY_SCORES[vehicle_type] || 0;
        if (incomingRank > currentRank) {
            fallbackPriority = vehicle_type;
        }
        if (!fallbackOldest) {
            fallbackOldest = now;
        }
    } else if (event_type === 'VEHICLE_CLEARED') {
        const wasPresent = vehicleState && vehicleState.status === 'PRESENT';
        const clearDirection = wasPresent ? vehicleState.direction : direction;

        db.prepare(`
            INSERT INTO vehicle_states (junction_id, vehicle_id, vehicle_type, direction, status, last_sequence_no, arrived_at, updated_at)
            VALUES (?, ?, ?, ?, 'CLEARED', ?, NULL, ?)
            ON CONFLICT(junction_id, vehicle_id) DO UPDATE SET
                status = 'CLEARED',
                last_sequence_no = excluded.last_sequence_no,
                updated_at = excluded.updated_at
        `).run(junction_id, vehicle_id, vehicle_type, clearDirection, sequence_no, now);

        newCount = Math.max(0, newCount - 1);
        if (newCount === 0) {
            fallbackPriority = null;
            fallbackOldest = null;
            // Ensure no stale PRESENT rows remain when queue reaches 0
            db.prepare(`
                UPDATE vehicle_states
                SET status = 'CLEARED', updated_at = ?
                WHERE junction_id = ? AND direction = ? AND status = 'PRESENT'
            `).run(now, junction_id, clearDirection);
        } else {
            if (!wasPresent) {
                // Generic clearance (e.g. simulator - Clear button): retire one active vehicle from this bay
                const candidate = db.prepare(`
                    SELECT vehicle_id
                    FROM vehicle_states
                    WHERE junction_id = ? AND direction = ? AND status = 'PRESENT'
                    ORDER BY
                        CASE WHEN vehicle_type = ? THEN 0 ELSE 1 END ASC,
                        CASE vehicle_type
                            WHEN 'EMERGENCY' THEN 4
                            WHEN 'TRUCK' THEN 3
                            WHEN 'FORKLIFT' THEN 2
                            ELSE 1
                        END DESC,
                        arrived_at ASC
                    LIMIT 1
                `).get(junction_id, clearDirection, vehicle_type);

                if (candidate) {
                    db.prepare(`
                        UPDATE vehicle_states
                        SET status = 'CLEARED', updated_at = ?
                        WHERE junction_id = ? AND vehicle_id = ?
                    `).run(now, junction_id, candidate.vehicle_id);
                }
            }
            if (vehicle_type === 'EMERGENCY' && fallbackPriority === 'EMERGENCY') {
                fallbackPriority = null;
            }
        }
    }

    const metrics = recomputeQueueMetrics(junction_id, direction, newCount, fallbackPriority, fallbackOldest);

    db.prepare(`
        UPDATE queues
        SET vehicle_count = ?, highest_priority = ?, oldest_wait_since = ?,
            last_served_at = CASE WHEN ? = 0 THEN NULL ELSE last_served_at END
        WHERE junction_id = ? AND direction = ?
    `).run(metrics.vehicle_count, metrics.highest_priority, metrics.oldest_wait_since, metrics.vehicle_count, junction_id, direction);

    // 6. Record immutable audit log
    db.prepare(`
        INSERT INTO audit_log (junction_id, event_type, direction, mode, details, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(
        junction_id,
        event_type,
        direction,
        junction.mode,
        JSON.stringify({ event_id, vehicle_id, vehicle_type, sequence_no }),
        now
    );

    return {
        status: 'SUCCESS',
        message: 'Event processed successfully',
        event_type,
        vehicle_type,
        direction,
        current_queue: metrics.vehicle_count
    };
});

module.exports = {
    VALID_VEHICLE_TYPES,
    VALID_EVENT_TYPES,
    validateTelemetryPayload,
    processTelemetryTransaction
};

const express = require('express');
const router = express.Router();
const db = require('../db/database');
const { DIRECTIONS, buildSignalMap } = require('../domain/invariants');
const { runJunctionLogic, executeJunctionCommand } = require('../services/trafficController');

function enrichJunction(junction) {
    return {
        ...junction,
        desired_signals: buildSignalMap(junction.desired_state, junction.desired_direction),
        actual_signals: buildSignalMap(junction.actual_state, junction.actual_direction)
    };
}

// GET /api/junctions - List all junctions dynamically
router.get('/', (req, res) => {
    try {
        const junctions = db.prepare('SELECT * FROM junctions ORDER BY id ASC').all();
        const result = junctions.map(j => {
            const queues = db.prepare('SELECT * FROM queues WHERE junction_id = ?').all(j.id);
            const pendingCommand = db.prepare(`
                SELECT id, command_type, target_state, target_direction, status, sent_at, timeout_at
                FROM controller_commands
                WHERE junction_id = ? AND status = 'PENDING'
                ORDER BY sent_at DESC LIMIT 1
            `).get(j.id);
            return {
                junction: enrichJunction(j),
                queues,
                pending_command: pendingCommand || null
            };
        });
        res.json({ junctions: result });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// POST /api/junctions - Create a new junction dynamically
router.post('/', (req, res) => {
    try {
        const rawId = req.body?.id;
        const name = req.body?.name;
        if (typeof rawId !== 'string' || !rawId.trim() || typeof name !== 'string' || !name.trim()) {
            return res.status(400).json({ error: 'Valid id and name are required' });
        }

        const id = rawId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
        const now = Date.now();

        db.transaction(() => {
            db.prepare(`
                INSERT INTO junctions
                (id, name, mode, desired_state, desired_direction, actual_state, actual_direction, controller_status, state_entered_at, created_at, updated_at)
                VALUES (?, ?, 'AUTOMATIC', 'ALL_RED', NULL, 'ALL_RED', NULL, 'ONLINE', ?, ?, ?)
            `).run(id, name.trim(), now, now, now);

            const insertQueue = db.prepare(`
                INSERT OR IGNORE INTO queues (junction_id, direction, vehicle_count) VALUES (?, ?, 0)
            `);
            DIRECTIONS.forEach(dir => insertQueue.run(id, dir));

            db.prepare(`
                INSERT INTO audit_log (junction_id, event_type, to_state, mode, details, created_at)
                VALUES (?, 'JUNCTION_CREATED', 'ALL_RED', 'AUTOMATIC', ?, ?)
            `).run(id, JSON.stringify({ name: name.trim() }), now);
        })();

        runJunctionLogic(id);

        const created = db.prepare('SELECT * FROM junctions WHERE id = ?').get(id);
        res.status(201).json({
            message: 'Junction created successfully',
            junction_id: id,
            junction: enrichJunction(created)
        });
    } catch (error) {
        if (error.message.includes('UNIQUE')) {
            return res.status(409).json({ error: 'Junction already exists' });
        }
        res.status(500).json({ error: error.message });
    }
});

// GET /api/junctions/:id - Get single junction state, signals, queues, and pending command
router.get('/:id', (req, res) => {
    try {
        const junction = db.prepare('SELECT * FROM junctions WHERE id = ?').get(req.params.id);
        if (!junction) return res.status(404).json({ error: 'Junction not found' });

        const queues = db.prepare('SELECT * FROM queues WHERE junction_id = ?').all(req.params.id);
        const pendingCommand = db.prepare(`
            SELECT id, command_type, target_state, target_direction, status, sent_at, timeout_at
            FROM controller_commands
            WHERE junction_id = ? AND status = 'PENDING'
            ORDER BY sent_at DESC LIMIT 1
        `).get(req.params.id);

        res.json({
            junction: enrichJunction(junction),
            queues,
            pending_command: pendingCommand || null
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// POST /api/junctions/:id/commands - Operator Manual Override & Return to Automatic
router.post('/:id/commands', (req, res) => {
    try {
        const result = executeJunctionCommand(req.params.id, req.body);
        return res.json(result);
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        return res.status(500).json({ error: error.message });
    }
});

module.exports = router;

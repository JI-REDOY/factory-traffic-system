const express = require('express');
const router = express.Router();
const db = require('../db/database');

// GET /api/junctions/:id/history
// Filters: ?event_type=VEHICLE_ARRIVED&direction=NORTH&mode=AUTOMATIC&limit=100
router.get('/:id/history', (req, res) => {
    try {
        const junctionId = req.params.id;
        const junction = db.prepare('SELECT id FROM junctions WHERE id = ?').get(junctionId);
        if (!junction) {
            return res.status(404).json({ error: 'Junction not found' });
        }

        const { event_type, direction, mode, limit } = req.query;
        const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);

        let query = 'SELECT * FROM audit_log WHERE junction_id = ?';
        const params = [junctionId];

        if (event_type && event_type !== 'ALL') {
            query += ' AND event_type = ?';
            params.push(event_type);
        }
        if (direction && direction !== 'ALL') {
            query += ' AND direction = ?';
            params.push(direction);
        }
        if (mode && mode !== 'ALL') {
            query += ' AND mode = ?';
            params.push(mode);
        }

        query += ' ORDER BY created_at DESC, id DESC LIMIT ?';
        params.push(parsedLimit);

        const logs = db.prepare(query).all(...params);
        res.json({ count: logs.length, logs });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

module.exports = router;

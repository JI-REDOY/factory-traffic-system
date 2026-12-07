const express = require('express');
const router = express.Router();
const { handleControllerResponse } = require('../services/trafficController');

const VALID_ACK_STATUSES = ['ACKED', 'NACKED', 'OFFLINE', 'ONLINE'];

// POST /api/controller/ack
// Body: { junction_id, status: 'ACKED' | 'NACKED' | 'OFFLINE' | 'ONLINE', command_id?, delay_ms? }
router.post('/ack', (req, res) => {
    try {
        const { junction_id, status, command_id, delay_ms } = req.body || {};

        if (!junction_id || !status) {
            return res.status(400).json({ error: 'junction_id and status are required' });
        }
        if (!VALID_ACK_STATUSES.includes(status)) {
            return res.status(400).json({ error: `status must be one of: ${VALID_ACK_STATUSES.join(', ')}` });
        }

        const delay = Number(delay_ms);
        if (Number.isFinite(delay) && delay > 0) {
            const boundedDelay = Math.min(delay, 10000);
            setTimeout(() => {
                handleControllerResponse(junction_id, status, command_id || null);
            }, boundedDelay);

            return res.status(202).json({
                status: 'SCHEDULED',
                message: `Controller ${status} scheduled in ${boundedDelay}ms`,
                junction_id,
                delay_ms: boundedDelay
            });
        }

        const result = handleControllerResponse(junction_id, status, command_id || null);
        if (result.error) {
            return res.status(result.statusCode || 404).json({ error: result.error });
        }

        return res.json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

module.exports = router;

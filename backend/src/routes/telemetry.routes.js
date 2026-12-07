const express = require('express');
const router = express.Router();
const { validateTelemetryPayload, processTelemetryTransaction } = require('../services/telemetryService');
const { triggerTrafficCheck, handleEmergency, notifyStateChange } = require('../services/trafficController');

// POST /api/telemetry/events
router.post('/events', (req, res) => {
    try {
        const validationError = validateTelemetryPayload(req.body);
        if (validationError) {
            return res.status(400).json({ error: validationError });
        }

        const result = processTelemetryTransaction(req.body);

        if (result.status === 'SUCCESS') {
            if (req.body.event_type === 'VEHICLE_ARRIVED' && req.body.vehicle_type === 'EMERGENCY') {
                handleEmergency(req.body.junction_id, req.body.direction);
            } else {
                triggerTrafficCheck(req.body.junction_id);
            }
            notifyStateChange(req.body.junction_id);
        }

        return res.status(200).json(result);
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Telemetry error:', error);
        return res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;

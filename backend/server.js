const express = require('express');
const cors = require('cors');
require('dotenv').config();

const db = require('./src/db/database');
const { recoverJunctionsOnStartup, runWatchdogs } = require('./src/services/trafficController');
const { startMqttTransport } = require('./src/transport/mqttTransport');

const telemetryRoutes = require('./src/routes/telemetry.routes');
const junctionRoutes = require('./src/routes/junction.routes');
const historyRoutes = require('./src/routes/history.routes');
const controllerRoutes = require('./src/routes/controller.routes');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

app.use('/api/telemetry', telemetryRoutes);
app.use('/api/junctions', junctionRoutes);
app.use('/api/junctions', historyRoutes);
app.use('/api/controller', controllerRoutes);

app.get('/', (req, res) => {
    const junctions = db.prepare('SELECT count(*) as count FROM junctions').get();
    res.json({
        message: 'Factory Traffic & Bay Interlock System backend is running',
        database_status: 'Connected',
        total_junctions: junctions.count
    });
});

app.listen(PORT, () => {
    console.log(`✅ Server running on http://localhost:${PORT}`);

    // Crash recovery: inspect persisted states, resolve expired commands/overrides, and resume state machines
    recoverJunctionsOnStartup();

    // Non-blocking watchdog for controller timeouts (5s) and manual override expiration (30s)
    setInterval(() => {
        runWatchdogs();
    }, 1000);

    // Optional/Bonus MQTT Transport Layer (embedded broker on port 1883 or external MQTT_BROKER_URL)
    startMqttTransport().catch(err => {
        console.warn('⚠️ MQTT transport failed to start:', err.message);
    });
});

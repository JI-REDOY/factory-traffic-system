const net = require('net');
const mqtt = require('mqtt');
const { validateTelemetryPayload, processTelemetryTransaction } = require('../services/telemetryService');
const {
    triggerTrafficCheck,
    handleEmergency,
    handleControllerResponse,
    executeJunctionCommand,
    setStateChangeListener,
    notifyStateChange
} = require('../services/trafficController');

const VALID_ACK_STATUSES = ['ACKED', 'NACKED', 'OFFLINE', 'ONLINE'];

function safeParseJson(bufferOrString) {
    try {
        const text = Buffer.isBuffer(bufferOrString) ? bufferOrString.toString('utf8') : String(bufferOrString);
        return JSON.parse(text);
    } catch {
        return null;
    }
}

/**
 * Handles inbound MQTT messages across telemetry, operator command, and PLC controller topics.
 * Calls the exact same domain/service entrypoints as the REST transport layer.
 */
function handleMqttMessage(topic, payloadBuf, publishFn) {
    // Ignore internal outbound topics
    if (topic.endsWith('/state') || topic === 'factory/telemetry/ack') {
        return;
    }

    const payload = safeParseJson(payloadBuf);
    if (!payload) {
        return;
    }

    // 1. Telemetry ingestion: factory/telemetry/events OR factory/junctions/:id/telemetry
    const telemetryMatch = topic.match(/^factory\/junctions\/([^/]+)\/telemetry$/);
    if (topic === 'factory/telemetry/events' || telemetryMatch) {
        if (telemetryMatch && !payload.junction_id) {
            payload.junction_id = telemetryMatch[1];
        }

        const validationError = validateTelemetryPayload(payload);
        if (validationError) {
            publishFn('factory/telemetry/ack', { status: 'ERROR', error: validationError, event_id: payload.event_id || null });
            return;
        }

        try {
            const result = processTelemetryTransaction(payload);
            if (result.status === 'SUCCESS') {
                if (payload.event_type === 'VEHICLE_ARRIVED' && payload.vehicle_type === 'EMERGENCY') {
                    handleEmergency(payload.junction_id, payload.direction);
                } else {
                    triggerTrafficCheck(payload.junction_id);
                }
                notifyStateChange(payload.junction_id);
            }
            publishFn('factory/telemetry/ack', { ...result, event_id: payload.event_id });
        } catch (err) {
            publishFn('factory/telemetry/ack', { status: 'ERROR', error: err.message, event_id: payload.event_id });
        }
        return;
    }

    // 2. Operator commands: factory/junctions/:id/commands
    const cmdMatch = topic.match(/^factory\/junctions\/([^/]+)\/commands$/);
    if (cmdMatch) {
        try {
            executeJunctionCommand(cmdMatch[1], payload);
        } catch (err) {
            console.warn(`⚠️ MQTT command rejected for ${cmdMatch[1]}:`, err.message);
        }
        return;
    }

    // 3. Controller ACK/NACK/OFFLINE: factory/controller/ack
    if (topic === 'factory/controller/ack') {
        const { junction_id, status, command_id, delay_ms } = payload;
        if (!junction_id || !VALID_ACK_STATUSES.includes(status)) return;

        const delay = Number(delay_ms);
        if (Number.isFinite(delay) && delay > 0) {
            setTimeout(() => {
                handleControllerResponse(junction_id, status, command_id || null);
            }, Math.min(delay, 10000));
            return;
        }
        handleControllerResponse(junction_id, status, command_id || null);
    }
}

/**
 * Starts the optional/bonus MQTT transport layer.
 * - If MQTT_BROKER_URL is set, connects to the external broker.
 * - Otherwise starts an embedded Aedes MQTT broker on MQTT_PORT (default 1883).
 */
async function startMqttTransport() {
    const brokerUrl = process.env.MQTT_BROKER_URL;
    const mqttPort = Number(process.env.MQTT_PORT || 1883);

    if (brokerUrl) {
        const client = mqtt.connect(brokerUrl);
        const publishFn = (topic, data) => {
            if (client.connected) {
                client.publish(topic, JSON.stringify(data));
            }
        };

        client.on('connect', () => {
            console.log(`📡 MQTT client connected to external broker: ${brokerUrl}`);
            client.subscribe([
                'factory/telemetry/events',
                'factory/junctions/+/telemetry',
                'factory/junctions/+/commands',
                'factory/controller/ack'
            ]);
        });

        client.on('message', (topic, message) => {
            handleMqttMessage(topic, message, publishFn);
        });

        client.on('error', (err) => {
            console.warn(`⚠️ MQTT client error (${brokerUrl}):`, err.message);
        });

        setStateChangeListener((junctionId, snapshot) => {
            publishFn(`factory/junctions/${junctionId}/state`, snapshot);
        });

        return { mode: 'client', close: () => client.end(true) };
    }

    const { Aedes } = await import('aedes');
    const aedes = await Aedes.createBroker();
    const server = net.createServer(aedes.handle);

    const publishFn = (topic, data) => {
        aedes.publish({
            topic,
            payload: Buffer.from(JSON.stringify(data)),
            qos: 0,
            retain: false
        }, () => {});
    };

    aedes.on('publish', (packet, client) => {
        // Only process packets published by connected MQTT clients (not internal broker broadcasts)
        if (!client) return;
        handleMqttMessage(packet.topic, packet.payload, publishFn);
    });

    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.warn(`⚠️ MQTT port ${mqttPort} already in use; embedded MQTT broker skipped.`);
            return;
        }
        console.warn('⚠️ Embedded MQTT broker error:', err.message);
    });

    server.listen(mqttPort, () => {
        console.log(`📡 Embedded MQTT broker listening on mqtt://localhost:${mqttPort}`);
    });

    setStateChangeListener((junctionId, snapshot) => {
        publishFn(`factory/junctions/${junctionId}/state`, snapshot);
    });

    return {
        mode: 'broker',
        aedes,
        server,
        close: () => {
            server.close();
            aedes.close();
        }
    };
}

module.exports = {
    startMqttTransport,
    handleMqttMessage
};

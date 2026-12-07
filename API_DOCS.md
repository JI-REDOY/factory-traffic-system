# Factory Traffic & Bay Interlock API Documentation

Base URL: `http://localhost:3000/api`

---

## 1. Health Check
- **GET** `http://localhost:3000/`
- **Response (`200 OK`)**:
```json
{
  "message": "Factory Traffic & Bay Interlock System backend is running",
  "database_status": "Connected",
  "total_junctions": 2
}
```

---

## 2. Junction Management

### List All Junctions
- **GET** `/junctions`
- **Response (`200 OK`)**: Returns `{ junctions: [{ junction, queues, pending_command }] }`, including `desired_signals` and `actual_signals`.

### Create a New Junction
- **POST** `/junctions`
- **Body**:
```json
{
  "id": "JUNCTION_C",
  "name": "Cold Storage Junction C"
}
```
- **Responses**: `201 Created`, `400 Bad Request`, `409 Conflict` (duplicate ID).

### Get Junction State
- **GET** `/junctions/:id`
- **Response (`200 OK`)**:
```json
{
  "junction": {
    "id": "JUNCTION_A",
    "name": "Main Factory Junction A",
    "mode": "AUTOMATIC",
    "desired_state": "GREEN",
    "desired_direction": "NORTH",
    "actual_state": "ALL_RED",
    "actual_direction": null,
    "controller_status": "ONLINE",
    "desired_signals": { "NORTH": "GREEN", "SOUTH": "RED", "EAST": "RED", "WEST": "RED" },
    "actual_signals": { "NORTH": "RED", "SOUTH": "RED", "EAST": "RED", "WEST": "RED" }
  },
  "queues": [],
  "pending_command": { "id": 12, "target_state": "GREEN", "target_direction": "NORTH", "status": "PENDING" }
}
```

---

## 3. Idempotent Telemetry Ingestion

### Ingest Vehicle Event
- **POST** `/telemetry/events`
- **Body**:
```json
{
  "event_id": "evt-1001",
  "junction_id": "JUNCTION_A",
  "vehicle_id": "agv-42",
  "vehicle_type": "TRUCK",
  "direction": "NORTH",
  "event_type": "VEHICLE_ARRIVED",
  "sequence_no": 1,
  "timestamp": 1796587600000
}
```
- **Enums**:
  - `vehicle_type`: `EMERGENCY | TRUCK | FORKLIFT | EMPLOYEE_VEHICLE`
  - `direction`: `NORTH | SOUTH | EAST | WEST`
  - `event_type`: `VEHICLE_ARRIVED | VEHICLE_CLEARED`
- **Responses**:
  - `200 OK` (`status: "SUCCESS"` | `"IGNORED"` for duplicate `event_id` | `"IGNORED_OUT_OF_ORDER"` for stale `sequence_no`)
  - `400 Bad Request` (malformed payload)
  - `404 Not Found` (unknown `junction_id`)

---

## 4. Operator Manual Override Commands

### Send Command
- **POST** `/junctions/:id/commands`
- **Body (`MANUAL_GREEN_REQUEST`)**:
```json
{
  "command": "MANUAL_GREEN_REQUEST",
  "direction": "NORTH",
  "hold_ack": false,
  "ttl_seconds": 30
}
```
- **Body (`RETURN_TO_AUTOMATIC`)**:
```json
{
  "command": "RETURN_TO_AUTOMATIC"
}
```
- **Responses**: `200 OK`, `400 Bad Request`, `404 Not Found`, `409 Conflict` (blocked during `EMERGENCY` or `DEGRADED`).

---

## 5. PLC Controller Simulation

### Send Controller Response / Fault Injection
- **POST** `/controller/ack`
- **Body**:
```json
{
  "junction_id": "JUNCTION_A",
  "status": "ACKED",
  "delay_ms": 0
}
```
- **`status` values**:
  - `ACKED`: Confirms latest `PENDING` command, updates `actual_state`/`actual_direction`.
  - `NACKED`: Rejects command and enters `DEGRADED` (`ALL_RED`).
  - `OFFLINE`: Simulates PLC disconnect and enters `DEGRADED` (`ALL_RED`).
  - `ONLINE`: Recovers a `DEGRADED`/`OFFLINE` controller back to `ONLINE` + `AUTOMATIC` (`ALL_RED`).
  - Optional `delay_ms` (up to `10000`) returns `202 Accepted` and executes non-blocking delayed response.

---

## 6. Audit & Event History

### Query Audit Log
- **GET** `/junctions/:id/history?event_type=STATE_TRANSITION&direction=NORTH&mode=AUTOMATIC&limit=100`
- **Query Params (all optional)**: `event_type`, `direction`, `mode`, `limit` (`1..500`).

---

## 7. MQTT Transport Layer (Optional / Bonus)

Starts automatically on `mqtt://localhost:1883` (embedded `aedes` broker, configurable via `MQTT_PORT`) or connects to an external broker if `MQTT_BROKER_URL` is set.

### Inbound Topics (Publish to Backend)
- **`factory/telemetry/events`** or **`factory/junctions/:id/telemetry`**
  - Same JSON payload as `POST /api/telemetry/events` (`junction_id` auto-filled from topic when using `factory/junctions/:id/telemetry`).
- **`factory/junctions/:id/commands`**
  - Same JSON payload as `POST /api/junctions/:id/commands` (`MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`).
- **`factory/controller/ack`**
  - Same JSON payload as `POST /api/controller/ack` (`ACKED`, `NACKED`, `OFFLINE`, `ONLINE`, optional `delay_ms`).

### Outbound Topics (Subscribe from Backend)
- **`factory/telemetry/ack`**: Processing status (`SUCCESS`, `IGNORED`, `IGNORED_OUT_OF_ORDER`, or `ERROR`).
- **`factory/junctions/:id/state`**: Live junction state snapshot (`desired_signals`, `actual_signals`, `mode`, `controller_status`, `queues`).

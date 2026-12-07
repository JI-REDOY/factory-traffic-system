# Factory Traffic & Bay Interlock System

An event-driven Industrial IoT backend and real-time operator console for managing factory floor corridors and bay interlocks across multiple dynamically provisioned junctions (`JUNCTION_A`, `JUNCTION_B`, etc.).

## Tech Stack
- **Backend:** Node.js, Express 5, Aedes + MQTT.js (Optional/Bonus MQTT Transport)
- **Persistence:** SQLite (`better-sqlite3`, WAL mode, transactional writes)
- **Frontend:** React 19 (Vite), Axios, Lucide Icons
- **Testing:** Framework-agnostic domain test suite (`backend/src/domain/test-domain.js`)

## Quick Start
```bash
# 1. Backend (Port 3000)
cd backend
npm install
node seed.js        # Optional: seeds JUNCTION_A and JUNCTION_B
npm test            # Runs framework-agnostic domain engine tests
npm start

# 2. Frontend (Port 5173)
cd frontend
npm install
npm run dev
```

---

## 1. Architecture & Concurrency Strategy

### Architectural Separation
- **Transport Layer (`backend/src/routes/` & `backend/src/transport/`)**: Express REST API (`telemetry.routes.js`, `junction.routes.js`, `history.routes.js`, `controller.routes.js`) plus an optional/bonus **MQTT Transport Adapter** (`mqttTransport.js` with embedded `aedes` broker on port `1883` or external `MQTT_BROKER_URL`). Both transports invoke the exact same validation and service entrypoints with zero business logic in the transport layer.
- **Domain Engine (`backend/src/domain/`)**: Pure, framework-agnostic state machine (`stateMachine.js`), deterministic scheduler (`scheduler.js`), and safety invariants (`invariants.js`). Tested directly via `npm test` without HTTP, Express, SQLite, or a browser.
- **Persistence Layer (`backend/src/db/`)**: SQLite database (`schema.sql`, `database.js`) persisting junctions, per-direction queues, idempotency event records, per-vehicle sequence states, controller commands, and immutable audit logs.
- **Controller & Service Layer (`backend/src/services/`)**: Orchestrates atomic SQLite transactions, non-blocking phase timers, PLC hardware simulation (`ACK`/`NACK`/`OFFLINE`/Timeout), and watchdog recovery.

### Concurrency & Race-Condition Prevention
- **Atomic SQLite Transactions**: Every telemetry ingestion (`processTelemetryTransaction`), controller handshake (`processControllerResponse`), command dispatch (`sendCommandToController`), and watchdog check runs inside `db.transaction(...)` using `better-sqlite3`'s synchronous execution. Concurrent HTTP requests arriving milliseconds apart are serialized cleanly inside the Node.js event loop and SQLite WAL transaction boundary.
- **Timer Generation Tokens (`timerTokens`)**: Non-blocking `setTimeout` phase transitions in `trafficController.js` carry an incrementing per-junction generation token. Any preemption (e.g., emergency arrival or controller `NACK`/`OFFLINE`) cancels pending timers and increments the token so stale callbacks can never mutate state out of order.
- **Idempotency & Sequence Safety**: `telemetry_events.event_id` is a `PRIMARY KEY` for exact deduplication. `vehicle_states` tracks `(junction_id, vehicle_id) -> last_sequence_no`, ensuring out-of-order stale events (`sequence_no <= last_sequence_no`) are safely logged and ignored without corrupting queue counts or letting queues drop below `0`.

---

## 2. Scheduling & State Machine

### Hard Safety Invariants (`invariants.js`)
1. **No Conflicting Greens**: `NORTH`/`SOUTH` and `EAST`/`WEST` can never be `GREEN` or `YELLOW` simultaneously (`isSafeSignalMap`).
2. **Mandatory Clearance Sequence**: `GREEN (5s) → YELLOW (5s) → ALL_RED (2s) → GREEN`. Direct `GREEN → GREEN` transitions or skipping `YELLOW` are blocked by `isValidTransition`.
3. **No Direct State Writes**: Clients only submit intents/commands (`MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`); only the controller state machine transitions physical signal states.
4. **Desired vs. Actual State Tracking**: `desired_state`/`desired_direction` and `desired_signals` are tracked separately from `actual_state`/`actual_direction` and `actual_signals`. Any divergence that times out (>5s) or receives `NACKED`/`OFFLINE` forces `DEGRADED / FAIL_SAFE (ALL_RED)`.

### Scheduling Formula (`scheduler.js`)
Each direction is scored deterministically:
```text
Score = (vehicle_count * 1) + priority_score + floor(wait_time_seconds) + starvation_bonus
```
- **Priority Scores**: `EMERGENCY = 100`, `TRUCK = 20`, `FORKLIFT = 10`, `EMPLOYEE_VEHICLE = 5`.
- **Wait Time**: Computed continuously from `oldest_wait_since` (in seconds) of waiting vehicles in that direction.
- **Starvation Protection**: If `wait_time_seconds > 60`, a `+50` starvation bonus is added so low-priority lanes are never starved indefinitely.

### Emergency & Manual Override Arbitration Policies
- **Emergency During Manual or Automatic**: Immediately switches `mode` to `EMERGENCY` (unless `DEGRADED`/`OFFLINE`). If another direction is currently `GREEN`, the state machine immediately initiates `YELLOW (5s) → ALL_RED (2s) → GREEN` for the emergency bay—never skipping `YELLOW`. Once all `EMERGENCY` vehicles clear, the junction returns to `AUTOMATIC`.
- **Conflicting Operator Commands**:
  - `MANUAL_GREEN_REQUEST` during active `EMERGENCY` or `DEGRADED` is rejected with `409 Conflict`.
  - Sending a new `MANUAL_GREEN_REQUEST` for a different direction while `MANUAL` is active updates `desired_direction` and transitions safely through `YELLOW (5s) → ALL_RED (2s) → GREEN`.
- **Manual Override Expiration**: `MANUAL` mode carries a `manual_expires_at` TTL (default `30s`, configurable via `ttl_seconds`). The watchdog automatically reverts expired manual overrides to `AUTOMATIC` and logs `MANUAL_EXPIRED`.

---

## 3. Crash Recovery Protocol
- **Persisted State**: `junctions` persists `mode`, `desired_state`, `desired_direction`, `actual_state`, `actual_direction`, `controller_status`, `manual_expires_at`, and `state_entered_at`. All queues, `vehicle_states`, `controller_commands`, and `audit_log` rows are durably stored in SQLite WAL.
- **Startup Recovery (`recoverJunctionsOnStartup`)**:
  1. **Expired Watchdogs**: Checks any `PENDING` controller commands whose `timeout_at` passed while the process was down and transitions those junctions to `DEGRADED` (`ALL_RED`). Checks any expired `MANUAL` overrides and returns them to `AUTOMATIC`.
  2. **Mid-Transition Resume**: Using `actual_state` and `state_entered_at`, `computeNextStep` computes the exact remaining clearance time. If the process was killed 2 seconds into a 5-second `YELLOW` phase, on restart it waits the remaining 3 seconds, transitions to `ALL_RED (2s)`, and only then grants `GREEN`—guaranteeing safety across crashes.
  3. **Corrupt/Legacy Safety Fallback**: Any persisted `GREEN`/`YELLOW` row missing a valid direction is safely normalized to `ALL_RED` and logged as `CRASH_RECOVERY`.

---

## 4. Assumptions / Questions / Requirement Issues
- **Single Active Green Policy**: Only one bay (`NORTH`, `SOUTH`, `EAST`, or `WEST`) holds `GREEN` at a time rather than pairing `NORTH+SOUTH` simultaneously, eliminating opposing left-turn/cross-aisle forklift collisions in narrow plant corridors.
- **Simulated PLC Modes**: In normal operation, the simulated PLC acknowledges state-machine transitions after 120ms so automatic traffic cycles smoothly. Operators can check `Hold PLC ACK on Manual Request` (`hold_ack: true` on `MANUAL_GREEN_REQUEST`) or use `Delayed ACK` to observe `desired_signals` vs `actual_signals` divergence and test `ACK`, `NACK`, `OFFLINE`, and 5s timeout fail-safes.
- **Generic Clearances vs. Tracked Vehicles**: While `vehicle_states` tracks individual `vehicle_id` sequence numbers for out-of-order protection and priority recomputation, `VEHICLE_CLEARED` events with synthetic IDs still safely decrement the queue (clamped at `>= 0`) to support manual simulator controls.

---

## 5. Implementation Status & Next Steps
### Completed
- Framework-agnostic domain engine (`invariants.js`, `scheduler.js`, `stateMachine.js`) + automated unit tests (`npm test`).
- Idempotent telemetry API with payload validation, `event_id` deduplication, per-vehicle out-of-order `sequence_no` protection, and non-negative queue clamping.
- Non-blocking state machine (`GREEN 5s → YELLOW 5s → ALL_RED 2s → GREEN`), wait-time & starvation scoring, emergency preemption, and manual override arbitration with 30s expiration.
- PLC controller simulation (`ACKED`, `NACKED`, `OFFLINE`, `ONLINE` recovery, `delay_ms`, 5s timeout watchdog → `DEGRADED`).
- Dynamic multi-junction management (`GET/POST /api/junctions`) and server-side filterable audit log (`event_type`, `direction`, `mode`).
- Operational React dashboard with live 4-way signal visualization (`desired` vs `actual`), fault injection, concurrent stress test, and toast/error feedback.
- Optional/Bonus **MQTT Transport Layer** (`mqttTransport.js`): Embedded `aedes` MQTT broker (`mqtt://localhost:1883`) or external broker via `MQTT_BROKER_URL`, supporting telemetry ingestion, operator commands, controller ACK/NACK/OFFLINE, and live state publishing (`factory/junctions/:id/state`).
- API documentation (`API_DOCS.md`) and Postman collection (`API_COLLECTION.json`).

### Next Steps
- Replace 1s frontend polling with Server-Sent Events (SSE) or WebSockets for sub-100ms push updates.
- Add operator authentication / RBAC for manual override and fail-safe recovery endpoints.

---

## 6. AI / Tool Usage
- **AI Tools Used**: AI coding assistants were used for reviewing safety invariants, identifying concurrency/state-machine edge cases, refactoring UI components, and generating API documentation/collection boilerplate.
- **Verification**: All domain invariants, state transitions, SQLite transactions, and frontend builds/linting were verified by executing automated tests and build checks.

-- 1. Junctions Table
CREATE TABLE IF NOT EXISTS junctions (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    mode                TEXT NOT NULL DEFAULT 'AUTOMATIC',
    desired_state       TEXT NOT NULL DEFAULT 'ALL_RED',
    desired_direction   TEXT,
    actual_state        TEXT NOT NULL DEFAULT 'ALL_RED',
    actual_direction    TEXT,
    controller_status   TEXT NOT NULL DEFAULT 'ONLINE',
    manual_expires_at   INTEGER,
    state_entered_at    INTEGER,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

-- 2. Queues Table (per junction + direction)
CREATE TABLE IF NOT EXISTS queues (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    junction_id       TEXT NOT NULL,
    direction         TEXT NOT NULL,
    vehicle_count     INTEGER NOT NULL DEFAULT 0,
    highest_priority  TEXT,
    oldest_wait_since INTEGER,
    last_served_at    INTEGER,
    UNIQUE(junction_id, direction),
    FOREIGN KEY (junction_id) REFERENCES junctions(id)
);

-- 3. Telemetry Events (Idempotent deduplication store)
CREATE TABLE IF NOT EXISTS telemetry_events (
    event_id        TEXT PRIMARY KEY,
    junction_id     TEXT NOT NULL,
    vehicle_id      TEXT NOT NULL,
    vehicle_type    TEXT NOT NULL,
    direction       TEXT NOT NULL,
    event_type      TEXT NOT NULL,
    sequence_no     INTEGER NOT NULL,
    event_timestamp INTEGER NOT NULL,
    received_at     INTEGER NOT NULL,
    FOREIGN KEY (junction_id) REFERENCES junctions(id)
);

-- 4. Per-Vehicle Sequence & Presence Tracking (Out-of-order & priority safety)
CREATE TABLE IF NOT EXISTS vehicle_states (
    junction_id      TEXT NOT NULL,
    vehicle_id       TEXT NOT NULL,
    vehicle_type     TEXT NOT NULL,
    direction        TEXT NOT NULL,
    status           TEXT NOT NULL,
    last_sequence_no INTEGER NOT NULL,
    arrived_at       INTEGER,
    updated_at       INTEGER NOT NULL,
    PRIMARY KEY (junction_id, vehicle_id),
    FOREIGN KEY (junction_id) REFERENCES junctions(id)
);

-- 5. Immutable Audit Log
CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    junction_id TEXT NOT NULL,
    event_type  TEXT NOT NULL,
    direction   TEXT,
    from_state  TEXT,
    to_state    TEXT,
    mode        TEXT,
    details     TEXT,
    created_at  INTEGER NOT NULL,
    FOREIGN KEY (junction_id) REFERENCES junctions(id)
);

-- 6. Controller Commands (Desired vs Actual Hardware Handshake)
CREATE TABLE IF NOT EXISTS controller_commands (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    junction_id      TEXT NOT NULL,
    command_type     TEXT NOT NULL,
    target_state     TEXT NOT NULL,
    target_direction TEXT,
    status           TEXT NOT NULL DEFAULT 'PENDING',
    sent_at          INTEGER NOT NULL,
    acked_at         INTEGER,
    timeout_at       INTEGER,
    FOREIGN KEY (junction_id) REFERENCES junctions(id)
);

CREATE INDEX IF NOT EXISTS idx_commands_status ON controller_commands(status);
CREATE INDEX IF NOT EXISTS idx_audit_junction_time ON audit_log(junction_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vehicle_states_lookup ON vehicle_states(junction_id, direction, status);

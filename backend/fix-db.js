const db = require('./src/db/database');

const createTable = `
CREATE TABLE IF NOT EXISTS controller_commands (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    junction_id   TEXT NOT NULL,
    command_type  TEXT NOT NULL,
    target_state  TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'PENDING',
    sent_at       INTEGER NOT NULL,
    acked_at      INTEGER,
    timeout_at    INTEGER,
    FOREIGN KEY (junction_id) REFERENCES junctions(id)
);
`;

try {
    db.exec(createTable);
    console.log('✅ controller_commands table created successfully!');
} catch (error) {
    console.error('❌ Error:', error.message);
}
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dbPath = path.join(__dirname, '..', '..', 'database.sqlite');
const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

const schemaPath = path.join(__dirname, 'schema.sql');
const schema = fs.readFileSync(schemaPath, 'utf8');
db.exec(schema);

// Safe additive migrations for pre-existing database.sqlite files
function ensureColumn(table, column, definition) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some(c => c.name === column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        console.log(`🔄 Migrated ${table}: added column ${column}`);
    }
}

ensureColumn('junctions', 'desired_direction', 'TEXT');
ensureColumn('junctions', 'actual_direction', 'TEXT');
ensureColumn('junctions', 'state_entered_at', 'INTEGER');
ensureColumn('queues', 'last_served_at', 'INTEGER');
ensureColumn('controller_commands', 'target_direction', 'TEXT');

console.log('✅ Database connected and tables verified.');

module.exports = db;

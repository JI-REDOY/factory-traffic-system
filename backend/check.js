const db = require('./src/db/database');

console.log('--- Checking Database ---');
const junctions = db.prepare('SELECT * FROM junctions').all();
console.log('Junctions in DB:', junctions);

const queues = db.prepare('SELECT * FROM queues').all();
console.log('Queues in DB:', queues);
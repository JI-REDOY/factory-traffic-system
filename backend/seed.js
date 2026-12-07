const db = require('./src/db/database');

console.log('--- Seeding Database ---');

try {
    const insertJunction = db.prepare(`
        INSERT OR IGNORE INTO junctions 
        (id, name, mode, desired_state, actual_state, controller_status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // JUNCTION_A তৈরি
    insertJunction.run('JUNCTION_A', 'Main Factory Junction A', 'AUTOMATIC', 'ALL_RED', 'ALL_RED', 'ONLINE', Date.now(), Date.now());
    
    // JUNCTION_B তৈরি
    insertJunction.run('JUNCTION_B', 'Packaging Bay Junction B', 'AUTOMATIC', 'ALL_RED', 'ALL_RED', 'ONLINE', Date.now(), Date.now());

    // কিউ তৈরি করা
    const insertQueue = db.prepare(`
        INSERT OR IGNORE INTO queues (junction_id, direction, vehicle_count) VALUES (?, ?, 0)
    `);
    
    ['JUNCTION_A', 'JUNCTION_B'].forEach(junction => {
        ['NORTH', 'SOUTH', 'EAST', 'WEST'].forEach(dir => {
            insertQueue.run(junction, dir);
        });
    });

    console.log('✅ JUNCTION_A and JUNCTION_B created/verified successfully!');
    
    const check = db.prepare('SELECT id, name FROM junctions').all();
    console.log('Junctions in DB:', check);

} catch (error) {
    console.error('❌ Error seeding database:', error.message);
}
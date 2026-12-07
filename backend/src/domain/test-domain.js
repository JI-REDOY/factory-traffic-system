const assert = require('assert');
const { buildSignalMap, isSafeSignalMap, isValidTransition } = require('./invariants');
const { calculateDirectionScore, selectBestDirection } = require('./scheduler');
const { TIMINGS, getNextState, computeNextStep } = require('./stateMachine');

console.log('--- Running Framework-Agnostic Domain Engine Tests ---');

// 1. Invariant: No Conflicting Greens
assert.strictEqual(isSafeSignalMap({ NORTH: 'GREEN', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' }), true);
assert.strictEqual(isSafeSignalMap({ NORTH: 'GREEN', SOUTH: 'RED', EAST: 'GREEN', WEST: 'RED' }), false, 'NORTH + EAST GREEN must fail');
assert.strictEqual(isSafeSignalMap({ NORTH: 'YELLOW', SOUTH: 'RED', EAST: 'RED', WEST: 'GREEN' }), false, 'NORTH YELLOW + WEST GREEN must fail');
assert.strictEqual(isSafeSignalMap(buildSignalMap('ALL_RED', null)), true);

// 2. Invariant: No direct GREEN -> GREEN or skipping YELLOW
assert.strictEqual(isValidTransition('GREEN', 'NORTH', 'GREEN', 'EAST'), false, 'Direct GREEN -> GREEN must be forbidden');
assert.strictEqual(isValidTransition('GREEN', 'NORTH', 'GREEN', 'NORTH'), false, 'Direct GREEN -> GREEN same dir must be forbidden');
assert.strictEqual(isValidTransition('GREEN', 'NORTH', 'ALL_RED', null), false, 'Skipping YELLOW must be forbidden');
assert.strictEqual(isValidTransition('GREEN', 'NORTH', 'YELLOW', 'NORTH'), true);
assert.strictEqual(isValidTransition('YELLOW', 'NORTH', 'ALL_RED', null), true);
assert.strictEqual(isValidTransition('ALL_RED', null, 'GREEN', 'EAST'), true);

// 3. State Machine: Timings & Emergency Preemption Sequence (GREEN -> YELLOW 5s -> ALL_RED 2s -> GREEN)
assert.strictEqual(TIMINGS.YELLOW, 5000);
assert.strictEqual(TIMINGS.ALL_RED, 2000);
assert.strictEqual(getNextState('GREEN'), 'YELLOW');
assert.strictEqual(getNextState('YELLOW'), 'ALL_RED');

const now = 1000000;
const emergencyPreemptStep = computeNextStep(
    { actual_state: 'GREEN', actual_direction: 'NORTH', mode: 'EMERGENCY', state_entered_at: now - 1000 },
    'WEST',
    now
);
assert.strictEqual(emergencyPreemptStep.nextState, 'YELLOW', 'Emergency while NORTH is GREEN must go to YELLOW first');
assert.strictEqual(emergencyPreemptStep.nextDirection, 'NORTH');
assert.strictEqual(emergencyPreemptStep.delayMs, 0, 'Emergency preemption triggers YELLOW immediately');

const yellowStep = computeNextStep(
    { actual_state: 'YELLOW', actual_direction: 'NORTH', mode: 'EMERGENCY', state_entered_at: now - 2000 },
    'WEST',
    now
);
assert.strictEqual(yellowStep.nextState, 'ALL_RED');
assert.strictEqual(yellowStep.delayMs, 3000, 'Remaining 3s of 5s YELLOW');

const allRedStep = computeNextStep(
    { actual_state: 'ALL_RED', actual_direction: null, mode: 'EMERGENCY', state_entered_at: now - 500 },
    'WEST',
    now
);
assert.strictEqual(allRedStep.nextState, 'GREEN');
assert.strictEqual(allRedStep.nextDirection, 'WEST');
assert.strictEqual(allRedStep.delayMs, 1500, 'Remaining 1.5s of 2s ALL_RED');

// 4. Scheduler: Priority, Wait Time & Starvation Protection
const queues = {
    NORTH: { vehicle_count: 2, highest_priority: 'TRUCK', oldest_wait_since: now - 5000 },
    SOUTH: { vehicle_count: 0, highest_priority: null, oldest_wait_since: null },
    EAST: { vehicle_count: 1, highest_priority: 'EMERGENCY', oldest_wait_since: now },
    WEST: { vehicle_count: 5, highest_priority: 'EMPLOYEE_VEHICLE', oldest_wait_since: now - 10000 }
};
const winner = selectBestDirection(queues, now);
assert.strictEqual(winner.direction, 'EAST');
assert.strictEqual(winner.score, 101);

// Starvation test: >60s wait adds +50 bonus
const starvedScore = calculateDirectionScore({ vehicle_count: 1, highest_priority: 'EMPLOYEE_VEHICLE' }, 65);
// 1 + 5 + 65 + 50 = 121
assert.strictEqual(starvedScore, 121);

// Fairness test: after NORTH was just served, waiting WEST must win next cycle
const fairWinner = selectBestDirection({
    NORTH: { vehicle_count: 1, highest_priority: 'FORKLIFT', oldest_wait_since: now - 30000, last_served_at: now - 2000 },
    SOUTH: { vehicle_count: 0 },
    EAST: { vehicle_count: 0 },
    WEST: { vehicle_count: 1, highest_priority: 'FORKLIFT', oldest_wait_since: now - 29000, last_served_at: null }
}, now);
assert.strictEqual(fairWinner.direction, 'WEST', 'Unserved waiting lane must beat recently served lane');

const emptyWinner = selectBestDirection({
    NORTH: { vehicle_count: 0 },
    SOUTH: { vehicle_count: 0 },
    EAST: { vehicle_count: 0 },
    WEST: { vehicle_count: 0 }
}, now);
assert.strictEqual(emptyWinner.direction, null);
assert.strictEqual(emptyWinner.score, 0);

console.log('✅ All domain invariants, state machine, and scheduler tests passed!');

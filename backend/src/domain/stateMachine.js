const { isValidTransition, buildSignalMap, isSafeSignalMap } = require('./invariants');

// Mandatory Clearance Timings (Spec Section 2.2: GREEN -> YELLOW (5s) -> ALL_RED (2s) -> GREEN)
const TIMINGS = {
    GREEN: 5000,
    YELLOW: 5000,
    ALL_RED: 2000,
    IDLE_POLL: 1000
};

function getNextState(currentState) {
    switch (currentState) {
        case 'ALL_RED':
            return 'GREEN';
        case 'GREEN':
            return 'YELLOW';
        case 'YELLOW':
            return 'ALL_RED';
        default:
            return 'ALL_RED';
    }
}

function getStateDuration(state) {
    return TIMINGS[state] || 2000;
}

/**
 * Pure state-machine planner: given current junction state & desired target direction,
 * returns the next safe transition { nextState, nextDirection, delayMs } or null if holding.
 */
function computeNextStep(junction, targetDirection, now = Date.now()) {
    const currentState = junction.actual_state || 'ALL_RED';
    const currentDirection = junction.actual_direction || null;
    const enteredAt = junction.state_entered_at || now;
    const elapsed = Math.max(0, now - enteredAt);

    if (currentState === 'GREEN') {
        // Hold GREEN in MANUAL mode if already green for the requested manual direction
        if (junction.mode === 'MANUAL' && targetDirection && targetDirection === currentDirection) {
            return { action: 'HOLD', nextState: 'GREEN', nextDirection: currentDirection, delayMs: 1000 };
        }

        // In EMERGENCY mode, if already GREEN on the emergency direction, hold until emergency clears
        if (junction.mode === 'EMERGENCY' && targetDirection && targetDirection === currentDirection) {
            return { action: 'HOLD', nextState: 'GREEN', nextDirection: currentDirection, delayMs: 1000 };
        }

        // If preempted (EMERGENCY or MANUAL targeting another direction), start YELLOW immediately!
        const preempted =
            targetDirection &&
            targetDirection !== currentDirection &&
            (junction.mode === 'EMERGENCY' || junction.mode === 'MANUAL');

        const remainingGreen = preempted ? 0 : Math.max(0, TIMINGS.GREEN - elapsed);

        if (!isValidTransition('GREEN', currentDirection, 'YELLOW', currentDirection)) {
            throw new Error(`Invalid transition GREEN(${currentDirection}) -> YELLOW(${currentDirection})`);
        }

        return {
            action: 'TRANSITION',
            nextState: 'YELLOW',
            nextDirection: currentDirection,
            delayMs: remainingGreen
        };
    }

    if (currentState === 'YELLOW') {
        const remainingYellow = Math.max(0, TIMINGS.YELLOW - elapsed);
        if (!isValidTransition('YELLOW', currentDirection, 'ALL_RED', null)) {
            throw new Error(`Invalid transition YELLOW(${currentDirection}) -> ALL_RED`);
        }
        return {
            action: 'TRANSITION',
            nextState: 'ALL_RED',
            nextDirection: null,
            delayMs: remainingYellow
        };
    }

    if (currentState === 'ALL_RED') {
        if (!targetDirection) {
            return { action: 'IDLE', nextState: 'ALL_RED', nextDirection: null, delayMs: TIMINGS.IDLE_POLL };
        }

        const remainingAllRed = Math.max(0, TIMINGS.ALL_RED - elapsed);
        if (!isValidTransition('ALL_RED', null, 'GREEN', targetDirection)) {
            throw new Error(`Invalid transition ALL_RED -> GREEN(${targetDirection})`);
        }
        const signals = buildSignalMap('GREEN', targetDirection);
        if (!isSafeSignalMap(signals)) {
            throw new Error(`Safety invariant violated for GREEN(${targetDirection})`);
        }

        return {
            action: 'TRANSITION',
            nextState: 'GREEN',
            nextDirection: targetDirection,
            delayMs: remainingAllRed
        };
    }

    return { action: 'IDLE', nextState: 'ALL_RED', nextDirection: null, delayMs: TIMINGS.IDLE_POLL };
}

module.exports = {
    TIMINGS,
    getNextState,
    getStateDuration,
    computeNextStep
};

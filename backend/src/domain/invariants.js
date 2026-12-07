// Hard Safety Invariants (Framework-Agnostic)

const DIRECTIONS = ['NORTH', 'SOUTH', 'EAST', 'WEST'];
const VALID_STATES = ['ALL_RED', 'YELLOW', 'GREEN'];

const CONFLICTING_GROUPS = {
    NORTH: ['EAST', 'WEST'],
    SOUTH: ['EAST', 'WEST'],
    EAST: ['NORTH', 'SOUTH'],
    WEST: ['NORTH', 'SOUTH']
};

/**
 * Builds a per-direction signal map from a (state, direction) pair.
 */
function buildSignalMap(state, direction) {
    const signals = {
        NORTH: 'RED',
        SOUTH: 'RED',
        EAST: 'RED',
        WEST: 'RED'
    };

    if ((state === 'GREEN' || state === 'YELLOW') && DIRECTIONS.includes(direction)) {
        signals[direction] = state;
    }

    return signals;
}

/**
 * Hard Invariant #1: No Conflicting Greens (or active Yellows) on perpendicular axes,
 * and at most one direction active at a time in single-green mode.
 */
function isSafeSignalMap(signals) {
    if (!signals || typeof signals !== 'object') return false;

    const activeDirs = DIRECTIONS.filter(dir => signals[dir] === 'GREEN' || signals[dir] === 'YELLOW');
    if (activeDirs.length <= 1) return true;

    // Specifically forbid NORTH/SOUTH active while EAST/WEST is active
    for (const dir of activeDirs) {
        const conflicts = CONFLICTING_GROUPS[dir] || [];
        if (activeDirs.some(other => conflicts.includes(other))) {
            return false;
        }
    }

    // Single-active-green safety policy
    return false;
}

/**
 * Hard Invariant #2: Mandatory Clearance Sequence
 * GREEN -> YELLOW -> ALL_RED -> GREEN
 * Direct GREEN -> GREEN transitions and skipping YELLOW are forbidden.
 */
function isValidTransition(fromState, fromDirection, toState, toDirection) {
    if (!VALID_STATES.includes(fromState) || !VALID_STATES.includes(toState)) {
        return false;
    }

    // Idle stay-at-ALL_RED
    if (fromState === 'ALL_RED' && toState === 'ALL_RED') {
        return true;
    }

    // ALL_RED -> GREEN requires a valid target direction
    if (fromState === 'ALL_RED' && toState === 'GREEN') {
        return DIRECTIONS.includes(toDirection);
    }

    // ALL_RED -> YELLOW is invalid
    if (fromState === 'ALL_RED' && toState === 'YELLOW') {
        return false;
    }

    // GREEN -> GREEN (same or different direction) is strictly forbidden
    if (fromState === 'GREEN' && toState === 'GREEN') {
        return false;
    }

    // GREEN -> ALL_RED (skipping YELLOW) is strictly forbidden for normal/emergency transitions
    if (fromState === 'GREEN' && toState === 'ALL_RED') {
        return false;
    }

    // GREEN -> YELLOW must preserve the active direction
    if (fromState === 'GREEN' && toState === 'YELLOW') {
        return DIRECTIONS.includes(fromDirection) && fromDirection === toDirection;
    }

    // YELLOW -> ALL_RED clears to null direction
    if (fromState === 'YELLOW' && toState === 'ALL_RED') {
        return true;
    }

    // YELLOW -> GREEN or YELLOW -> YELLOW is forbidden
    return false;
}

module.exports = {
    DIRECTIONS,
    VALID_STATES,
    CONFLICTING_GROUPS,
    buildSignalMap,
    isSafeSignalMap,
    isValidTransition
};

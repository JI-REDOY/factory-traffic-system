// Deterministic Phase Scoring & Starvation Protection (Framework-Agnostic)

const { DIRECTIONS } = require('./invariants');

const PRIORITY_SCORES = {
    EMERGENCY: 100,
    TRUCK: 20,
    FORKLIFT: 10,
    EMPLOYEE_VEHICLE: 5
};

const STARVATION_THRESHOLD_SECONDS = 60;
const STARVATION_BONUS = 50;

/**
 * Scoring Formula:
 *   Score = (vehicle_count * 1) + priority_score + floor(wait_time_seconds) + starvation_bonus
 *   where starvation_bonus = 50 if wait_time_seconds > 60 else 0.
 */
function calculateDirectionScore(queueData, waitTimeSeconds = 0) {
    if (!queueData || !queueData.vehicle_count || queueData.vehicle_count <= 0) {
        return 0;
    }

    const vehicleCount = queueData.vehicle_count;
    const priorityScore = PRIORITY_SCORES[queueData.highest_priority] || 0;
    const waitSeconds = Math.max(0, Math.floor(waitTimeSeconds));

    let score = (vehicleCount * 1) + priorityScore + waitSeconds;

    if (waitSeconds > STARVATION_THRESHOLD_SECONDS) {
        score += STARVATION_BONUS;
    }

    return score;
}

/**
 * Selects the highest-scoring direction across all 4 approaches.
 * Returns { direction: null, score: 0, scores } if all queues are empty.
 */
function selectBestDirection(queues, now = Date.now()) {
    let bestDirection = null;
    let highestScore = 0;
    const scores = {};

    for (const dir of DIRECTIONS) {
        const queue = queues ? queues[dir] : null;
        const waitOrigin =
            queue && queue.last_served_at && queue.oldest_wait_since
                ? Math.max(queue.oldest_wait_since, queue.last_served_at)
                : queue?.oldest_wait_since;

        const waitTimeSeconds =
            queue && queue.vehicle_count > 0 && waitOrigin
                ? Math.max(0, (now - waitOrigin) / 1000)
                : 0;

        const score = calculateDirectionScore(queue, waitTimeSeconds);
        scores[dir] = score;

        if (score > highestScore) {
            highestScore = score;
            bestDirection = dir;
        }
    }

    return { direction: bestDirection, score: highestScore, scores };
}

module.exports = {
    PRIORITY_SCORES,
    STARVATION_THRESHOLD_SECONDS,
    STARVATION_BONUS,
    calculateDirectionScore,
    selectBestDirection
};

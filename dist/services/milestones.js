"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SEASON_GOAL_THRESHOLDS = void 0;
exports.detectMilestones = detectMilestones;
exports.gamesPlayedMilestone = gamesPlayedMilestone;
exports.milestonePostLines = milestonePostLines;
exports.SEASON_GOAL_THRESHOLDS = [20, 30, 40, 50, 60, 70];
function scorerName(goal) {
    return `${goal.firstName.default} ${goal.lastName.default}`;
}
// Goals that actually count toward a player's season/career totals — i.e. not shootout goals.
function realGoalsBy(playerId, goalsSoFar) {
    return goalsSoFar.filter(g => g.playerId === playerId && g.periodType !== 'SO');
}
function assistsBy(playerId, goalsSoFar) {
    return goalsSoFar.filter(g => g.assists.some(a => a.playerId === playerId)).length;
}
function detectMilestones(input) {
    const { goal, goalsSoFar, periodType, gameType, isPrimaryTeam, careerBefore } = input;
    // Shootout goals don't count toward any real stat (goalsToDate is unchanged by an SO
    // goal, and realGoalsBy already excludes them from hat trick/career counts), so they
    // can never actually produce a milestone. Bail out before re-evaluating a goal whose
    // count was already reached by an earlier regulation goal in the same game.
    if (periodType === 'SO') {
        return [];
    }
    const milestones = [];
    // --- Factual tags: available regardless of primary team or game type ---
    const scorerRealGoals = realGoalsBy(goal.playerId, goalsSoFar);
    const goalsInGame = scorerRealGoals.length;
    const name = scorerName(goal);
    if (goalsInGame === 3) {
        milestones.push({ kind: 'hat_trick', label: `🧢🧢🧢 HAT TRICK! ${name}'s 3rd of the night`, celebrate: isPrimaryTeam });
    }
    else if (goalsInGame === 4) {
        milestones.push({ kind: 'four_goal', label: `🧢🧢🧢🧢 FOUR-GOAL GAME! ${name}`, celebrate: isPrimaryTeam });
    }
    else if (goalsInGame >= 5) {
        milestones.push({ kind: 'four_goal', label: `${goalsInGame}-GOAL GAME! ${name}`, celebrate: isPrimaryTeam });
    }
    // Only the factual, goal-count tags (hat_trick/four_goal) apply to a non-primary-team
    // scorer. ot_winner, season_goals, and career milestones all require isPrimaryTeam.
    if (!isPrimaryTeam) {
        return milestones;
    }
    if (periodType === 'OT') {
        milestones.push({ kind: 'ot_winner', label: 'OT WINNER!', celebrate: isPrimaryTeam });
    }
    // Season and career milestones only apply to regular-season games.
    if (gameType !== 2) {
        return milestones;
    }
    if (exports.SEASON_GOAL_THRESHOLDS.includes(goal.goalsToDate)) {
        milestones.push({ kind: 'season_goals', label: `${goal.goalsToDate}th goal of the season`, celebrate: isPrimaryTeam, player: name });
    }
    if (careerBefore) {
        const careerAfterGoals = careerBefore.goals + scorerRealGoals.length;
        const careerAfterPoints = careerBefore.points + scorerRealGoals.length + assistsBy(goal.playerId, goalsSoFar);
        if (careerAfterGoals === 1) {
            milestones.push({ kind: 'first_nhl_goal', label: 'FIRST NHL GOAL!', celebrate: isPrimaryTeam, player: name });
        }
        else {
            if (careerAfterGoals % 100 === 0) {
                milestones.push({ kind: 'career_goals', label: `Career goal #${careerAfterGoals}`, celebrate: isPrimaryTeam, player: name });
            }
            if (careerAfterPoints % 100 === 0) {
                milestones.push({ kind: 'career_points', label: `Career point #${careerAfterPoints}`, celebrate: isPrimaryTeam, player: name });
            }
        }
    }
    // Assisters reaching a hundred career points (e.g. Keller's 600th was an assist) or assists
    for (const a of goal.assists) {
        const before = input.assistersCareerBefore?.get(a.playerId);
        if (!before)
            continue;
        const pointsAfter = before.points + realGoalsBy(a.playerId, goalsSoFar).length + assistsBy(a.playerId, goalsSoFar);
        if (pointsAfter % 100 === 0) {
            milestones.push({ kind: 'career_points', label: `${a.lastName.default}: career point #${pointsAfter} (assist)`, celebrate: isPrimaryTeam });
        }
        if (before.assists !== undefined) {
            const assistsAfter = before.assists + assistsBy(a.playerId, goalsSoFar);
            if (assistsAfter % 100 === 0) {
                milestones.push({ kind: 'career_assists', label: `${a.lastName.default}: career assist #${assistsAfter}`, celebrate: isPrimaryTeam });
            }
        }
    }
    return milestones;
}
/**
 * Tonight's games-played milestone for a player with `careerGamesBefore` regular-season
 * games: their NHL debut, or a hundredth game (100th, 200th, ...). Null otherwise.
 */
function gamesPlayedMilestone(careerGamesBefore) {
    if (careerGamesBefore === 0)
        return 'NHL debut';
    const tonight = careerGamesBefore + 1;
    return tonight % 100 === 0 ? `${tonight}th NHL game` : null;
}
// Milestones that also get their own post after the goal card. Not the OT winner (the final
// card covers it), the xG debt joke, or games played (that one posts at puck drop).
const POSTED_KINDS = new Set([
    'hat_trick', 'four_goal', 'first_nhl_goal', 'season_goals', 'career_goals', 'career_points', 'career_assists',
]);
/** Lines for the separate milestone post, e.g. "Clayton Keller: Career goal #200". */
function milestonePostLines(milestones) {
    return milestones
        .filter(m => m.celebrate && POSTED_KINDS.has(m.kind))
        .map(m => (m.player ? `**${m.player}**: ${m.label}` : m.label));
}
//# sourceMappingURL=milestones.js.map
import type { LandingGoal } from '../nhl/types.js';
export interface CareerTotals {
    goals: number;
    points: number;
    assists?: number;
    gamesPlayed?: number;
}
export interface MilestoneInput {
    goal: LandingGoal;
    goalsSoFar: LandingGoal[];
    periodType: string;
    gameType: number;
    isPrimaryTeam: boolean;
    careerBefore?: CareerTotals;
    assistersCareerBefore?: Map<number, CareerTotals>;
}
export interface Milestone {
    kind: 'hat_trick' | 'four_goal' | 'ot_winner' | 'first_nhl_goal' | 'season_goals' | 'career_goals' | 'career_points' | 'career_assists' | 'games_played' | 'debt_payment';
    label: string;
    celebrate: boolean;
    player?: string;
}
export declare const SEASON_GOAL_THRESHOLDS: number[];
export declare function detectMilestones(input: MilestoneInput): Milestone[];
/**
 * Tonight's games-played milestone for a player with `careerGamesBefore` regular-season
 * games: their NHL debut, or a hundredth game (100th, 200th, ...). Null otherwise.
 */
export declare function gamesPlayedMilestone(careerGamesBefore: number): string | null;
/** Lines for the separate milestone post, e.g. "Clayton Keller: Career goal #200". */
export declare function milestonePostLines(milestones: Milestone[]): string[];
//# sourceMappingURL=milestones.d.ts.map
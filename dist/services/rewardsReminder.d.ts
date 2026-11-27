import { Client, Guild, Role, TextChannel } from 'discord.js';
export declare const REWARDS_ROLE_NAME = "Rewards";
export declare const REWARDS_CHANNEL_NAME = "rewards";
export declare const REWARDS_PING_INTERVAL_MS: number;
export interface RewardsSchedule {
    anchorAt: number;
    lastSlot: number;
}
export declare const REWARDS_LATE_GRACE_MS: number;
/**
 * Starting schedule for a game with no pings recorded yet. 0:00 is the listed start time,
 * not puck drop: that's when the Mammoth app opens check-in (and pregame questions), and
 * puck drop is usually several minutes later. Marks more than 5 minutes old are skipped.
 */
export declare function initialRewardsSchedule(scheduledStart: number, now: number): RewardsSchedule;
/**
 * Returns the mark to ping now, or null if none is due. If several marks passed
 * (e.g. during downtime) only the latest is returned, so it pings once.
 * Callers stop invoking this at FINAL, so nothing fires after the game.
 */
export declare function dueRewardsSlot(schedule: RewardsSchedule, now: number): number | null;
/**
 * Find the Rewards role (saved ID first, then by name, case-insensitive).
 * With `create`, makes the role if it doesn't exist. Saves the ID to guild config.
 */
export declare function resolveRewardsRole(guild: Guild, create: boolean): Promise<Role | null>;
/**
 * Read-only for the Rewards role, hidden from everyone else. Tusky and mod roles
 * (Manage Messages, excluding bot-managed roles) can see and post; admins bypass overwrites.
 */
export declare function rewardsChannelOverwrites(guild: Guild, role: Role): ({
    id: string;
    allow: bigint[];
} | {
    id: string;
    deny: bigint[];
    allow?: undefined;
} | {
    id: string;
    allow: bigint[];
    deny: bigint[];
})[];
/**
 * Find the #rewards channel (saved ID first, then by name). If missing, creates it
 * with rewardsChannelOverwrites(). An existing channel is used as-is.
 */
export declare function resolveRewardsChannel(guild: Guild, role: Role): Promise<TextChannel | null>;
/**
 * Called on every PRE_GAME and LIVE tick. Pings the Rewards role in #rewards at the listed
 * start time and every 45 minutes after it (see initialRewardsSchedule). The schedule is
 * persisted per game so a bot restart resumes it instead of re-pinging.
 */
export declare function maybeSendRewardsReminder(client: Client, guildId: string, gameId: number, scheduledStart: number): Promise<void>;
export declare const DAILY_CHECKIN_HOUR = 17;
/**
 * Pure: whether today's 5pm reminder is due. In the configured season window it is due
 * from 5pm until midnight (a bot that was down at 5pm still posts later that day).
 * Outside the window the caller must check for remaining playoff games.
 */
export declare function dailyCheckInStatus(localHour: number, todayISO: string, window: {
    start: string;
    end: string;
}): 'not_yet' | 'due' | 'check_playoffs';
export declare function startDailyCheckInService(client: Client): void;
export declare function stopDailyCheckInService(): void;
//# sourceMappingURL=rewardsReminder.d.ts.map
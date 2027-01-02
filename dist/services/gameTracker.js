"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startTracker = startTracker;
exports.stopTracker = stopTracker;
exports.stopAllTrackers = stopAllTrackers;
const discord_js_1 = require("discord.js");
const pino_1 = __importDefault(require("pino"));
const nhlClient = __importStar(require("../nhl/client.js"));
const queries_js_1 = require("../db/queries.js");
const goalCard_js_1 = require("./goalCard.js");
const finalCard_js_1 = require("./finalCard.js");
const milestones_js_1 = require("./milestones.js");
const pbpGoal_js_1 = require("./pbpGoal.js");
const shootoutCard_js_1 = require("./shootoutCard.js");
const xgVictim_js_1 = require("./xgVictim.js");
const xgVictimTracker_js_1 = require("./xgVictimTracker.js");
const leaders_js_1 = require("./leaders.js");
const rewardsReminder_js_1 = require("./rewardsReminder.js");
const postGame_js_1 = require("./postGame.js");
const follows_js_1 = require("./follows.js");
const serverEmoji_js_1 = require("./serverEmoji.js");
const spoiler_js_1 = require("./spoiler.js");
const standings_js_1 = require("./standings.js");
const logger = (0, pino_1.default)({ name: 'game-tracker' });
// Replay-link polling: how often to re-check the landing endpoint for a goal's
// highlight clip, and how many times to try before giving up.
const REPLAY_POLL_INTERVAL_MS = 60_000;
const REPLAY_POLL_MAX_ATTEMPTS = 20;
const trackers = new Map();
// Gold, same as goal cards with a celebration banner
const MILESTONE_COLOR = 0xFFD700;
// lastAnnouncedPeriod sentinel: the next poll records the current period without announcing it
const ADOPT_CURRENT_PERIOD = -1;
function startTracker(client, guildId) {
    if (trackers.has(guildId)) {
        logger.info({ guildId }, 'Tracker already running');
        return;
    }
    const config = (0, queries_js_1.getGuildConfig)(guildId);
    if (!config) {
        logger.warn({ guildId }, 'No guild config, cannot start tracker');
        return;
    }
    const ctx = {
        state: 'IDLE',
        currentGame: null,
        guildId,
        teamCode: config.primary_team,
        pollTimer: null,
        lastAnnouncedPeriod: 0,
        standingsBefore: null,
        careerCache: new Map(),
        gamesMilestones: null,
        seasonCache: new Map(),
        leadersBefore: null,
        replayPollTimers: new Set(),
        shootout: null,
        xgLastCheck: 0,
        xgCheckRunning: false,
    };
    trackers.set(guildId, ctx);
    logger.info({ guildId, teamCode: ctx.teamCode }, 'Starting game tracker');
    tick(client, ctx);
}
function stopTracker(guildId) {
    const ctx = trackers.get(guildId);
    if (ctx?.pollTimer) {
        clearTimeout(ctx.pollTimer);
    }
    if (ctx) {
        for (const timer of ctx.replayPollTimers) {
            clearTimeout(timer);
        }
        ctx.replayPollTimers.clear();
    }
    trackers.delete(guildId);
    logger.info({ guildId }, 'Stopped game tracker');
}
function stopAllTrackers() {
    for (const [guildId] of trackers) {
        stopTracker(guildId);
    }
}
function scheduleNext(client, ctx, delayMs) {
    if (ctx.pollTimer)
        clearTimeout(ctx.pollTimer);
    ctx.pollTimer = setTimeout(() => tick(client, ctx), delayMs);
}
async function tick(client, ctx) {
    try {
        switch (ctx.state) {
            case 'IDLE':
                await handleIdle(client, ctx);
                break;
            case 'PRE_GAME':
                await handlePreGame(client, ctx);
                break;
            case 'LIVE':
                await handleLive(client, ctx);
                break;
            case 'FINAL':
                await handleFinal(client, ctx);
                break;
        }
    }
    catch (error) {
        logger.error({ error, state: ctx.state, guildId: ctx.guildId }, 'Tracker tick error');
        // Retry after a delay on errors
        scheduleNext(client, ctx, 30_000);
    }
}
async function handleIdle(client, ctx) {
    const schedule = await nhlClient.getSchedule(ctx.teamCode);
    if (!schedule?.games?.length) {
        scheduleNext(client, ctx, 30 * 60_000); // Check again in 30 min
        return;
    }
    const now = Date.now();
    // Find a live game first
    const liveGame = schedule.games.find(g => g.gameState === 'LIVE' || g.gameState === 'CRIT');
    if (liveGame) {
        ctx.currentGame = liveGame;
        ctx.state = 'LIVE';
        ctx.careerCache.clear();
        ctx.gamesMilestones = null;
        // Joined mid-game (e.g. a restart): adopt the current period on the first poll instead of re-announcing it
        ctx.lastAnnouncedPeriod = ADOPT_CURRENT_PERIOD;
        ctx.standingsBefore = (0, standings_js_1.standingsForSeason)(await nhlClient.getStandings(true), ctx.currentGame.season);
        ctx.seasonCache.clear();
        ctx.leadersBefore = ctx.currentGame.gameType === 2 ? await (0, leaders_js_1.loadLeaderSnapshot)() : null;
        logger.info({ guildId: ctx.guildId, gameId: liveGame.id }, 'Found live game, switching to LIVE');
        scheduleNext(client, ctx, 0);
        return;
    }
    // Find next upcoming game
    const upcoming = schedule.games
        .filter(g => g.gameState === 'FUT' || g.gameState === 'PRE')
        .sort((a, b) => new Date(a.startTimeUTC).getTime() - new Date(b.startTimeUTC).getTime());
    const nextGame = upcoming[0];
    if (!nextGame) {
        scheduleNext(client, ctx, 30 * 60_000);
        return;
    }
    const gameStart = new Date(nextGame.startTimeUTC).getTime();
    const timeUntilGame = gameStart - now;
    if (timeUntilGame <= 24 * 60 * 60_000) {
        ctx.currentGame = nextGame;
        ctx.state = 'PRE_GAME';
        logger.info({ guildId: ctx.guildId, gameId: nextGame.id, timeUntilGame }, 'Game within 24h, switching to PRE_GAME');
        scheduleNext(client, ctx, 0);
    }
    else {
        scheduleNext(client, ctx, 30 * 60_000); // Check again in 30 min
    }
}
async function handlePreGame(client, ctx) {
    if (!ctx.currentGame) {
        ctx.state = 'IDLE';
        scheduleNext(client, ctx, 0);
        return;
    }
    // Re-check game state from the API
    const pbp = await nhlClient.getPlayByPlay(ctx.currentGame.id);
    if (pbp?.gameState === 'LIVE' || pbp?.gameState === 'CRIT') {
        ctx.state = 'LIVE';
        ctx.careerCache.clear();
        ctx.gamesMilestones = null;
        ctx.standingsBefore = (0, standings_js_1.standingsForSeason)(await nhlClient.getStandings(true), ctx.currentGame.season);
        ctx.seasonCache.clear();
        ctx.leadersBefore = ctx.currentGame.gameType === 2 ? await (0, leaders_js_1.loadLeaderSnapshot)() : null;
        logger.info({ guildId: ctx.guildId, gameId: ctx.currentGame.id }, 'Game is now LIVE');
        // Post game start notification if not already posted
        const startPosted = await postGameStartNotification(client, ctx, pbp.homeTeam, pbp.awayTeam);
        if (startPosted)
            await postGamesMilestones(client, ctx, pbp);
        scheduleNext(client, ctx, 0);
        return;
    }
    if (pbp?.gameState === 'FINAL' || pbp?.gameState === 'OFF') {
        ctx.state = 'FINAL';
        scheduleNext(client, ctx, 0);
        return;
    }
    const gameStart = new Date(ctx.currentGame.startTimeUTC).getTime();
    const timeUntilGame = gameStart - Date.now();
    // Check-in opens in the Mammoth app at the listed start time, usually before puck drop
    if ((ctx.currentGame.gameScheduleState ?? 'OK') === 'OK') {
        await (0, rewardsReminder_js_1.maybeSendRewardsReminder)(client, ctx.guildId, ctx.currentGame.id, gameStart);
    }
    if (timeUntilGame <= 30 * 60_000) {
        // Within 30 min of puck drop, poll every 60s
        scheduleNext(client, ctx, 60_000);
    }
    else {
        // More than 30 min out, poll every 5 min
        scheduleNext(client, ctx, 5 * 60_000);
    }
}
async function handleLive(client, ctx) {
    if (!ctx.currentGame) {
        ctx.state = 'IDLE';
        scheduleNext(client, ctx, 0);
        return;
    }
    const pbp = await nhlClient.getPlayByPlay(ctx.currentGame.id);
    if (!pbp) {
        logger.warn({ guildId: ctx.guildId, gameId: ctx.currentGame.id }, 'Failed to fetch play-by-play');
        scheduleNext(client, ctx, 10_000);
        return;
    }
    // Before the FINAL check: the deciding attempt and game end land in the same poll
    queueShootoutUpdate(client, ctx, pbp);
    maybeCheckXgVictim(client, ctx, pbp);
    // Check if game ended
    if (pbp.gameState === 'FINAL' || pbp.gameState === 'OFF') {
        ctx.state = 'FINAL';
        logger.info({ guildId: ctx.guildId, gameId: ctx.currentGame.id }, 'Game is FINAL');
        scheduleNext(client, ctx, 0);
        return;
    }
    // Rewards check-in ping at each 45-min mark (from the listed start time) until FINAL
    await (0, rewardsReminder_js_1.maybeSendRewardsReminder)(client, ctx.guildId, ctx.currentGame.id, new Date(ctx.currentGame.startTimeUTC).getTime());
    // Check for period changes and post period start notification (no ping, no delay)
    // Skip period 1 since "Game is starting!" already covers that
    const currentPeriod = pbp.period;
    if (ctx.lastAnnouncedPeriod === ADOPT_CURRENT_PERIOD) {
        ctx.lastAnnouncedPeriod = currentPeriod; // later periods still get announced
    }
    else if (currentPeriod > ctx.lastAnnouncedPeriod && currentPeriod > 1 && !pbp.clock.inIntermission) {
        ctx.lastAnnouncedPeriod = currentPeriod;
        await postPeriodStartNotification(client, ctx, currentPeriod, pbp.plays);
    }
    else if (currentPeriod > ctx.lastAnnouncedPeriod) {
        ctx.lastAnnouncedPeriod = currentPeriod; // Still track period 1, just don't announce it
    }
    // Detect new goals
    const goals = pbp.plays.filter(p => p.typeDescKey === 'goal');
    const config = (0, queries_js_1.getGuildConfig)(ctx.guildId);
    if (!config?.gameday_channel_id) {
        scheduleNext(client, ctx, 10_000);
        return;
    }
    const spoilerMode = (config.spoiler_mode ?? 'off');
    const delayMs = (config.spoiler_delay_seconds ?? 30) * 1000;
    for (const goal of goals) {
        // Shootout goals go on the shootout card instead (see queueShootoutUpdate)
        if (goal.periodDescriptor?.periodType === 'SO')
            continue;
        if ((0, queries_js_1.hasGoalBeenPosted)(ctx.guildId, ctx.currentGame.id, goal.eventId)) {
            continue;
        }
        // Claim this goal immediately
        (0, queries_js_1.markGoalPosted)(ctx.guildId, ctx.currentGame.id, goal.eventId);
        logger.info({
            guildId: ctx.guildId,
            gameId: ctx.currentGame.id,
            eventId: goal.eventId,
            delay: delayMs,
        }, 'Goal detected, scheduling delayed post');
        // Determine scoring team
        const scoringTeamId = goal.details?.eventOwnerTeamId;
        const isHome = scoringTeamId === pbp.homeTeam.id;
        const scoringTeamAbbrev = isHome ? pbp.homeTeam.abbrev : pbp.awayTeam.abbrev;
        const scoringTeamLogo = isHome ? pbp.homeTeam.logo : pbp.awayTeam.logo;
        const isPrimaryTeam = scoringTeamAbbrev === ctx.teamCode;
        // Capture gameId, eventId, and gameType for the closure (ctx.currentGame may change by post time)
        const gameId = ctx.currentGame.id;
        const eventId = goal.eventId;
        const gameType = ctx.currentGame.gameType;
        const gameSeason = ctx.currentGame.season;
        const periodType = goal.periodDescriptor?.periodType ?? 'REG';
        // Schedule delayed post - fetch landing data at post time for rich info
        setTimeout(async () => {
            try {
                const channel = await client.channels.fetch(config.gameday_channel_id);
                if (!channel || !channel.isTextBased()) {
                    logger.error({ channelId: config.gameday_channel_id }, 'Game day channel not found');
                    return;
                }
                // Fetch landing for rich goal data (player names, assists, headshots), and
                // build goalsSoFar (all goals up to and including this one, tagged with periodType)
                let landingGoal;
                let goalsSoFar = [];
                const flattened = [];
                try {
                    // Bypass the cache: a landing fetched moment ago (e.g. by the replay poller) won't have this goal yet
                    const landing = await nhlClient.getLanding(gameId, true);
                    if (landing?.summary?.scoring) {
                        for (const period of landing.summary.scoring) {
                            for (const g of period.goals) {
                                flattened.push({ ...g, periodType: period.periodDescriptor?.periodType });
                            }
                        }
                        const idx = flattened.findIndex(g => g.eventId === eventId);
                        if (idx !== -1) {
                            landingGoal = flattened[idx];
                            goalsSoFar = flattened.slice(0, idx + 1);
                        }
                    }
                }
                catch (err) {
                    logger.warn({ err, gameId, eventId }, 'Failed to fetch landing for goal details');
                }
                // Landing lags the play-by-play; fall back to it so the card never says "Unknown"
                if (!landingGoal) {
                    const latestPbp = (await nhlClient.getPlayByPlay(gameId)) ?? pbp;
                    const fromPbp = (0, pbpGoal_js_1.goalsSoFarFromPlays)(latestPbp, eventId, flattened);
                    if (fromPbp) {
                        goalsSoFar = fromPbp;
                        landingGoal = fromPbp[fromPbp.length - 1];
                        logger.info({ gameId, eventId }, 'Goal not in landing yet, built card from play-by-play');
                    }
                    else {
                        logger.warn({ gameId, eventId }, 'Goal missing from both landing and play-by-play roster');
                    }
                }
                // Career totals for the scorer and assisters (regular season, primary team only), cached per game
                let careerBefore;
                const assistersCareerBefore = new Map();
                if (landingGoal && isPrimaryTeam && gameType === 2) {
                    careerBefore = await getCareerBefore(ctx, landingGoal.playerId, gameSeason);
                    for (const a of landingGoal.assists) {
                        const career = await getCareerBefore(ctx, a.playerId, gameSeason);
                        if (career)
                            assistersCareerBefore.set(a.playerId, career);
                    }
                }
                const milestones = landingGoal
                    ? (0, milestones_js_1.detectMilestones)({
                        goal: landingGoal,
                        goalsSoFar,
                        periodType,
                        gameType,
                        isPrimaryTeam,
                        careerBefore,
                        assistersCareerBefore,
                    })
                    : undefined;
                // The xG victim actually scored: debt payment banner (gold, like other celebrations)
                if (landingGoal && isPrimaryTeam && landingGoal.playerId === xgVictim_js_1.XG_VICTIM.playerId && (0, xgVictimTracker_js_1.appliesTo)({ gameType, teamCode: ctx.teamCode })) {
                    const goalsTonight = goalsSoFar.filter(g => g.playerId === xgVictim_js_1.XG_VICTIM.playerId && g.periodType !== 'SO').length;
                    milestones?.push(await (0, xgVictimTracker_js_1.debtPaymentMilestone)({ gameId, gameType, season: gameSeason }, goalsTonight));
                }
                // Scorer or assister playing their debut / 100th game tonight: note it on the card
                if (landingGoal && milestones && isPrimaryTeam && gameType === 2) {
                    const tonight = (await loadGamesMilestones(ctx, pbp))?.players;
                    for (const id of [landingGoal.playerId, ...landingGoal.assists.map(a => a.playerId)]) {
                        const m = tonight?.get(id);
                        if (m)
                            milestones.push({ kind: 'games_played', label: `${m.lastName}'s ${m.label}`, celebrate: true });
                    }
                }
                // NHL top-3 moves (regular season, primary team, snapshot taken at puck drop)
                const leaderAlerts = landingGoal && isPrimaryTeam && gameType === 2 && ctx.leadersBefore
                    ? (0, leaders_js_1.leaderAlertsForGoal)({
                        goal: landingGoal,
                        goalsSoFar,
                        teamCode: ctx.teamCode,
                        snapshot: ctx.leadersBefore,
                        seasonBefore: ctx.seasonCache,
                    })
                    : undefined;
                const guild = client.guilds.cache.get(ctx.guildId);
                const replayUrl = landingGoal?.highlightClipSharingUrl;
                const cardData = {
                    landingGoal,
                    play: goal,
                    homeTeam: pbp.homeTeam,
                    awayTeam: pbp.awayTeam,
                    scoringTeamAbbrev,
                    scoringTeamLogo,
                    guild,
                    primaryTeam: ctx.teamCode,
                    milestones,
                    replayUrl,
                    leaderAlerts,
                };
                const { content, embed } = (0, goalCard_js_1.buildGoalCard)(cardData, spoilerMode);
                const message = await channel.send({
                    content: content ?? undefined,
                    embeds: [embed],
                });
                logger.info({ guildId: ctx.guildId, eventId }, 'Goal card posted');
                // Milestones also get their own post, so they don't scroll by inside a goal card
                const milestoneLines = (0, milestones_js_1.milestonePostLines)(milestones ?? []);
                if (milestoneLines.length > 0) {
                    const embed = new discord_js_1.EmbedBuilder()
                        .setTitle('🎉 Milestone!')
                        .setDescription(`${milestoneLines.join('\n')}\n\n[Goal card](${message.url})`)
                        .setColor(MILESTONE_COLOR);
                    if (landingGoal?.headshot)
                        embed.setThumbnail(landingGoal.headshot);
                    await channel.send({ embeds: [embed] });
                    logger.info({ guildId: ctx.guildId, eventId, milestoneLines }, 'Milestone post sent');
                }
                // If the replay clip isn't ready yet, poll the landing endpoint for it
                // and edit the message in place once it shows up.
                if (!replayUrl) {
                    pollForReplay(ctx, gameId, eventId, cardData, spoilerMode, message, 1);
                }
                // DM anyone following the scorer or an assister (same moment as the card)
                if (landingGoal) {
                    await (0, follows_js_1.sendFollowDms)(client, gameId, {
                        goal: landingGoal,
                        teamCode: ctx.teamCode,
                        homeAbbrev: pbp.homeTeam.abbrev,
                        awayAbbrev: pbp.awayTeam.abbrev,
                        periodNumber: goal.periodDescriptor?.number ?? 1,
                        periodType,
                        cardUrl: message.url,
                        goalEmoji: (0, serverEmoji_js_1.serverEmoji)(guild, 'lamp', '🚨'),
                    });
                }
            }
            catch (error) {
                logger.error({ error, eventId }, 'Failed to post goal card');
            }
        }, delayMs);
    }
    scheduleNext(client, ctx, 10_000); // Poll every 10s during live game
}
// Regular-season career totals as of before this game, cached per game (the NHL API
// only updates totals after a game). The same lookup fills ctx.seasonCache with the
// player's pre-game season totals for the leader alerts. Undefined if unavailable.
async function getCareerBefore(ctx, playerId, season) {
    if (ctx.careerCache.has(playerId))
        return ctx.careerCache.get(playerId);
    try {
        const playerStats = await nhlClient.getPlayerStats(playerId);
        const featured = playerStats?.featuredStats;
        // Before his first game of the season the NHL still reports last season → zeros
        ctx.seasonCache.set(playerId, (0, leaders_js_1.seasonTotalsFrom)(featured?.season === season ? featured.regularSeason?.subSeason : undefined));
        const career = playerStats?.careerTotals?.regularSeason;
        if (career && typeof career.goals === 'number' && typeof career.points === 'number') {
            const totals = { goals: career.goals, points: career.points, assists: career.assists, gamesPlayed: career.gamesPlayed };
            ctx.careerCache.set(playerId, totals);
            return totals;
        }
        logger.warn({ playerId }, 'Career totals missing from player stats response, skipping career milestones');
    }
    catch (err) {
        logger.warn({ err, playerId }, 'Failed to fetch player stats for career milestones');
    }
    return undefined;
}
// Poll the landing endpoint for a goal's highlight clip and edit the already-posted
// card in place once it appears. Stops on success, after REPLAY_POLL_MAX_ATTEMPTS
// attempts, or if the tracker is stopped (its timer gets cleared out from under it).
function pollForReplay(ctx, gameId, eventId, cardData, spoilerMode, message, attempt) {
    const timer = setTimeout(async () => {
        ctx.replayPollTimers.delete(timer);
        // getLanding never rejects — on a network/HTTP failure (404/5xx/429/parse
        // error/fetch exception, after its own internal retries) it resolves to
        // null. That's the real "network/API failure" case, so it's logged here
        // rather than relying on a catch that a plain fetch failure never reaches.
        const landing = await nhlClient.getLanding(gameId);
        if (!landing) {
            logger.warn({ gameId, eventId, attempt }, 'Landing endpoint unavailable while polling for goal replay, will retry');
        }
        else {
            const replayUrl = (0, goalCard_js_1.findReplayUrl)(landing, eventId);
            if (replayUrl) {
                try {
                    const { content, embed } = (0, goalCard_js_1.buildGoalCard)({ ...cardData, replayUrl }, spoilerMode);
                    await message.edit({ content: content ?? undefined, embeds: [embed] });
                    logger.info({ guildId: ctx.guildId, eventId, attempt }, 'Replay link attached to goal card');
                    return;
                }
                catch (err) {
                    if (err instanceof discord_js_1.DiscordAPIError && err.code === 10008) {
                        logger.info({ gameId, eventId, attempt }, 'Goal card message was deleted, stopping replay poll');
                        return;
                    }
                    logger.warn({ err, gameId, eventId, attempt }, 'Failed to edit goal card with replay link, will retry');
                }
            }
        }
        if (attempt < REPLAY_POLL_MAX_ATTEMPTS) {
            pollForReplay(ctx, gameId, eventId, cardData, spoilerMode, message, attempt + 1);
        }
        else {
            logger.info({ guildId: ctx.guildId, eventId }, 'Gave up polling for replay link');
        }
    }, REPLAY_POLL_INTERVAL_MS);
    ctx.replayPollTimers.add(timer);
}
const XG_CHECK_INTERVAL_MS = 60_000;
// Runs in the background so a slow MoneyPuck response never delays goal detection.
function maybeCheckXgVictim(client, ctx, pbp) {
    const game = ctx.currentGame;
    const channelId = (0, queries_js_1.getGuildConfig)(ctx.guildId)?.gameday_channel_id;
    if (!game || !channelId || ctx.xgCheckRunning || Date.now() - ctx.xgLastCheck < XG_CHECK_INTERVAL_MS)
        return;
    const xgGame = { guildId: ctx.guildId, gameId: game.id, gameType: game.gameType, season: game.season, teamCode: ctx.teamCode, channelId };
    if (!(0, xgVictimTracker_js_1.appliesTo)(xgGame))
        return;
    ctx.xgLastCheck = Date.now();
    ctx.xgCheckRunning = true;
    (0, xgVictimTracker_js_1.checkVictimShots)(client, xgGame, pbp)
        .catch(err => logger.error({ err, gameId: game.id }, 'xG-victim check failed'))
        .finally(() => { ctx.xgCheckRunning = false; });
}
// Posts a new shootout card after every attempt — an edited card would be buried by chat —
// on the same spoiler delay as goal cards. The card for the deciding attempt shows the winner.
// Goal posts are deduped in the DB, but these aren't: a restart mid-shootout re-posts the current state once.
function queueShootoutUpdate(client, ctx, pbp) {
    const game = ctx.currentGame;
    const config = (0, queries_js_1.getGuildConfig)(ctx.guildId);
    if (!game || !config?.gameday_channel_id)
        return;
    const state = (0, shootoutCard_js_1.shootoutState)(pbp);
    if (!state || state.attempts.length === 0)
        return;
    if (ctx.shootout?.gameId !== game.id) {
        ctx.shootout = { gameId: game.id, lastQueued: 0, chain: Promise.resolve() };
    }
    const tracking = ctx.shootout;
    if (state.attempts.length <= tracking.lastQueued)
        return;
    tracking.lastQueued = state.attempts.length;
    const spoilerMode = (config.spoiler_mode ?? 'off');
    const delayMs = (config.spoiler_delay_seconds ?? 30) * 1000;
    const channelId = config.gameday_channel_id;
    const timer = setTimeout(() => {
        ctx.replayPollTimers.delete(timer);
        tracking.chain = tracking.chain.then(async () => {
            try {
                const guild = client.guilds.cache.get(ctx.guildId);
                const embed = (0, shootoutCard_js_1.buildShootoutCard)(state, spoilerMode, ctx.teamCode, guild);
                const channel = await client.channels.fetch(channelId);
                if (!channel || !channel.isTextBased())
                    return;
                await channel.send({ embeds: [embed] });
                logger.info({ guildId: ctx.guildId, gameId: game.id, attempts: state.attempts.length, complete: state.complete }, 'Shootout card posted');
            }
            catch (err) {
                logger.error({ err, gameId: game.id }, 'Failed to post shootout card');
            }
        });
    }, delayMs);
    ctx.replayPollTimers.add(timer);
}
async function handleFinal(client, ctx) {
    if (!ctx.currentGame) {
        ctx.state = 'IDLE';
        scheduleNext(client, ctx, 0);
        return;
    }
    const gameId = ctx.currentGame.id;
    if ((0, queries_js_1.hasFinalBeenPosted)(ctx.guildId, gameId)) {
        logger.info({ guildId: ctx.guildId, gameId }, 'Final already posted, returning to IDLE');
        ctx.currentGame = null;
        ctx.state = 'IDLE';
        scheduleNext(client, ctx, 60_000);
        return;
    }
    const config = (0, queries_js_1.getGuildConfig)(ctx.guildId);
    if (!config?.gameday_channel_id) {
        ctx.currentGame = null;
        ctx.state = 'IDLE';
        scheduleNext(client, ctx, 60_000);
        return;
    }
    // Claim the final post
    (0, queries_js_1.markFinalPosted)(ctx.guildId, gameId);
    const spoilerMode = (config.spoiler_mode ?? 'off');
    const delayMs = (config.spoiler_delay_seconds ?? 30) * 1000;
    // Captured now: ctx is reset for the next game before the delayed post runs.
    const { teamCode, standingsBefore } = ctx;
    const gameType = ctx.currentGame.gameType;
    ctx.standingsBefore = null;
    ctx.leadersBefore = null;
    logger.info({ guildId: ctx.guildId, gameId, delay: delayMs }, 'Scheduling final summary post');
    setTimeout(async () => {
        try {
            // Use getLanding instead of getBoxscore - it has more complete data including three stars
            const landing = await nhlClient.getLanding(gameId);
            if (!landing) {
                logger.error({ gameId }, 'Failed to fetch landing for final summary');
                return;
            }
            // Convert landing to boxscore format for buildFinalCard.
            // The last scoring period tells us whether the game was decided in OT/SO.
            const scoringPeriods = landing.summary?.scoring;
            const lastPeriod = scoringPeriods && scoringPeriods.length > 0 ? scoringPeriods[scoringPeriods.length - 1] : undefined;
            const boxscore = {
                id: landing.id,
                gameState: landing.gameState,
                homeTeam: landing.homeTeam,
                awayTeam: landing.awayTeam,
                summary: landing.summary,
                periodDescriptor: lastPeriod?.periodDescriptor,
            };
            const channel = await client.channels.fetch(config.gameday_channel_id);
            if (!channel || !channel.isTextBased()) {
                logger.error({ channelId: config.gameday_channel_id }, 'Game day channel not found');
                return;
            }
            const guild = client.guilds.cache.get(ctx.guildId);
            const { content, embed } = (0, finalCard_js_1.buildFinalCard)(boxscore, spoilerMode, guild, ctx.teamCode);
            const finalMessage = await channel.send({
                content: content ?? undefined,
                embeds: [embed],
            });
            logger.info({ guildId: ctx.guildId, gameId }, 'Final summary posted');
            // Standings reveal the result, so only when the final card shows scores; regular season only.
            (0, postGame_js_1.startPostGameFollowUp)({
                client,
                guildId: ctx.guildId,
                channelId: config.gameday_channel_id,
                gameId,
                teamCode,
                awayAbbrev: landing.awayTeam.abbrev,
                homeAbbrev: landing.homeTeam.abbrev,
                finalMessage,
                standingsBefore,
                trackStandings: gameType === 2 && (0, spoiler_js_1.shouldIncludeScoresInEmbed)(spoilerMode),
                gameType,
            });
        }
        catch (error) {
            logger.error({ error, gameId }, 'Failed to post final summary');
        }
    }, delayMs);
    ctx.currentGame = null;
    ctx.state = 'IDLE';
    ctx.lastAnnouncedPeriod = 0;
    scheduleNext(client, ctx, 60_000); // Back to idle, check again in 1 min
}
async function postGameStartNotification(client, ctx, homeTeam, awayTeam) {
    if (!ctx.currentGame)
        return false;
    const gameId = ctx.currentGame.id;
    // Check if already posted
    if ((0, queries_js_1.hasGameStartBeenPosted)(ctx.guildId, gameId)) {
        logger.info({ guildId: ctx.guildId, gameId }, 'Game start already posted, skipping');
        return false;
    }
    const config = (0, queries_js_1.getGuildConfig)(ctx.guildId);
    if (!config?.gameday_channel_id) {
        logger.warn({ guildId: ctx.guildId }, 'No gameday channel configured for game start notification');
        return false;
    }
    // Mark as posted immediately to prevent duplicates
    (0, queries_js_1.markGameStartPosted)(ctx.guildId, gameId);
    try {
        const channel = await client.channels.fetch(config.gameday_channel_id);
        if (!channel || !channel.isTextBased()) {
            logger.error({ channelId: config.gameday_channel_id }, 'Gameday channel not found');
            return false;
        }
        const guild = client.guilds.cache.get(ctx.guildId);
        // Build the ping content
        let pingContent = '';
        if (config.gameday_role_id && guild) {
            const role = guild.roles.cache.get(config.gameday_role_id);
            if (role) {
                pingContent = `<@&${config.gameday_role_id}> `;
            }
        }
        // Get team emojis
        const { getTeamEmoji } = await import('./goalCard.js');
        const homeEmoji = getTeamEmoji(homeTeam.abbrev, guild);
        const awayEmoji = getTeamEmoji(awayTeam.abbrev, guild);
        // Fetch standings for team records
        // Only this season's standings — during preseason the NHL still serves last season's
        const standings = (0, standings_js_1.standingsForSeason)(await nhlClient.getStandings(), ctx.currentGame.season);
        const homeStanding = standings?.find(s => s.teamAbbrev.default === homeTeam.abbrev);
        const awayStanding = standings?.find(s => s.teamAbbrev.default === awayTeam.abbrev);
        // Format streak (W2, L1, OT, etc.)
        const formatStreak = (standing) => {
            if (!standing)
                return '';
            const code = standing.streakCode;
            const count = standing.streakCount;
            if (code === 'OT')
                return 'OT';
            return `${code}${count}`;
        };
        // Build description with matchup and records
        let description = `${awayEmoji} **${awayTeam.abbrev}** @ **${homeTeam.abbrev}** ${homeEmoji}\n\n`;
        if (awayStanding) {
            description += `**${awayTeam.abbrev}**: GP:${awayStanding.gamesPlayed} W:${awayStanding.wins} L:${awayStanding.losses} OT:${awayStanding.otLosses} PTS:${awayStanding.points} S:${formatStreak(awayStanding)}\n`;
        }
        if (homeStanding) {
            description += `**${homeTeam.abbrev}**: GP:${homeStanding.gamesPlayed} W:${homeStanding.wins} L:${homeStanding.losses} OT:${homeStanding.otLosses} PTS:${homeStanding.points} S:${formatStreak(homeStanding)}`;
        }
        const { EmbedBuilder } = await import('discord.js');
        const embed = new EmbedBuilder()
            .setTitle('Game is starting!')
            .setDescription(description)
            .setColor(0x006847);
        await channel.send({
            content: (0, serverEmoji_js_1.gameStartContent)(pingContent, guild),
            embeds: [embed],
        });
        logger.info({ guildId: ctx.guildId, gameId }, 'Game start notification posted');
        return true;
    }
    catch (error) {
        logger.error({ error, gameId: ctx.currentGame.id }, 'Failed to post game start notification');
        return false;
    }
}
/**
 * Primary-team players in tonight's dressed roster who are making their NHL debut or playing
 * a hundredth game (regular season only). Loaded once per game; it also warms careerCache
 * for the goal cards. Null until the roster is out (the play-by-play fills it at puck drop).
 */
async function loadGamesMilestones(ctx, pbp) {
    const game = ctx.currentGame;
    if (!game || game.gameType !== 2)
        return null;
    if (ctx.gamesMilestones?.gameId === game.id)
        return ctx.gamesMilestones;
    const teamId = pbp.homeTeam.abbrev === ctx.teamCode ? pbp.homeTeam.id : pbp.awayTeam.id;
    const dressed = (pbp.rosterSpots ?? []).filter(s => s.teamId === teamId);
    if (dressed.length === 0)
        return null;
    const players = new Map();
    for (const spot of dressed) {
        let gamesBefore = (await getCareerBefore(ctx, spot.playerId, game.season))?.gamesPlayed;
        // No regular-season career totals at all: a debut (same rule as the morning milestone
        // watch). A profile that fails to load is skipped rather than called a debut.
        if (gamesBefore === undefined) {
            const profile = await nhlClient.getPlayerStats(spot.playerId).catch(() => null);
            if (profile && !profile.careerTotals?.regularSeason)
                gamesBefore = 0;
        }
        const label = gamesBefore === undefined ? null : (0, milestones_js_1.gamesPlayedMilestone)(gamesBefore);
        if (label) {
            players.set(spot.playerId, {
                name: `${spot.firstName.default} ${spot.lastName.default}`,
                lastName: spot.lastName.default,
                label,
            });
        }
    }
    ctx.gamesMilestones = { gameId: game.id, players };
    return ctx.gamesMilestones;
}
/** At puck drop: "🎉 Milestone night: Josh Doan: 100th NHL game". Nothing if nobody has one. */
async function postGamesMilestones(client, ctx, pbp) {
    try {
        const tonight = await loadGamesMilestones(ctx, pbp);
        if (!tonight || tonight.players.size === 0)
            return;
        const channelId = (0, queries_js_1.getGuildConfig)(ctx.guildId)?.gameday_channel_id;
        if (!channelId)
            return;
        const channel = await client.channels.fetch(channelId);
        if (!channel?.isTextBased())
            return;
        const lines = [...tonight.players.values()].map(p => `**${p.name}**: ${p.label}`);
        const embed = new discord_js_1.EmbedBuilder()
            .setTitle('🎉 Milestone night')
            .setDescription(lines.join('\n'))
            .setColor(MILESTONE_COLOR);
        await channel.send({ embeds: [embed] });
        logger.info({ guildId: ctx.guildId, gameId: tonight.gameId, lines }, 'Games-played milestones posted');
    }
    catch (error) {
        logger.error({ error, guildId: ctx.guildId }, 'Failed to post games-played milestones');
    }
}
async function postPeriodStartNotification(client, ctx, period, plays) {
    const config = (0, queries_js_1.getGuildConfig)(ctx.guildId);
    if (!config?.gameday_channel_id)
        return;
    try {
        const channel = await client.channels.fetch(config.gameday_channel_id);
        if (!channel || !channel.isTextBased())
            return;
        // Determine period name
        // Check if this is overtime by looking at plays for OT period type
        const periodPlay = plays.find(p => p.periodDescriptor?.number === period);
        const isOT = periodPlay?.periodDescriptor?.periodType === 'OT';
        const isSO = periodPlay?.periodDescriptor?.periodType === 'SO';
        let periodName;
        if (isSO) {
            periodName = 'Shootout';
        }
        else if (isOT) {
            periodName = period === 4 ? 'Overtime' : `Overtime ${period - 3}`;
        }
        else {
            periodName = `Period ${period}`;
        }
        const { EmbedBuilder } = await import('discord.js');
        const embed = new EmbedBuilder()
            .setTitle((0, serverEmoji_js_1.periodStartTitle)(periodName, client.guilds.cache.get(ctx.guildId)))
            .setColor(0x006847);
        // No ping for period notifications
        await channel.send({ embeds: [embed] });
        logger.info({ guildId: ctx.guildId, period, periodName }, 'Period start notification posted');
    }
    catch (error) {
        logger.error({ error, period }, 'Failed to post period start notification');
    }
}
//# sourceMappingURL=gameTracker.js.map
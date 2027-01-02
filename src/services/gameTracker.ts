import { Client, DiscordAPIError, EmbedBuilder, Message, TextChannel } from 'discord.js';
import pino from 'pino';
import * as nhlClient from '../nhl/client.js';
import { getGuildConfig, hasGoalBeenPosted, markGoalPosted, hasFinalBeenPosted, markFinalPosted, hasGameStartBeenPosted, markGameStartPosted } from '../db/queries.js';
import { buildGoalCard, findReplayUrl } from './goalCard.js';
import type { GoalCardData } from './goalCard.js';
import { buildFinalCard } from './finalCard.js';
import { detectMilestones, gamesPlayedMilestone, milestonePostLines } from './milestones.js';
import { goalsSoFarFromPlays } from './pbpGoal.js';
import { buildShootoutCard, shootoutState } from './shootoutCard.js';
import { XG_VICTIM } from './xgVictim.js';
import { appliesTo as appliesToXgVictim, checkVictimShots, debtPaymentMilestone } from './xgVictimTracker.js';
import type { CareerTotals } from './milestones.js';
import { loadLeaderSnapshot, leaderAlertsForGoal, seasonTotalsFrom } from './leaders.js';
import type { LeaderSnapshot, LeaderCategory } from './leaders.js';
import { maybeSendRewardsReminder } from './rewardsReminder.js';
import { startPostGameFollowUp } from './postGame.js';
import { sendFollowDms } from './follows.js';
import { gameStartContent, periodStartTitle, serverEmoji } from './serverEmoji.js';
import { shouldIncludeScoresInEmbed } from './spoiler.js';
import { standingsForSeason } from './standings.js';
import type { SpoilerMode } from './spoiler.js';
import type { ScheduleGame, Play, PbpTeam, LandingGoal, TeamStanding, PlayByPlayResponse } from '../nhl/types.js';

const logger = pino({ name: 'game-tracker' });

// Replay-link polling: how often to re-check the landing endpoint for a goal's
// highlight clip, and how many times to try before giving up.
const REPLAY_POLL_INTERVAL_MS = 60_000;
const REPLAY_POLL_MAX_ATTEMPTS = 20;

type TrackerState = 'IDLE' | 'PRE_GAME' | 'LIVE' | 'FINAL';

interface TrackerContext {
  state: TrackerState;
  currentGame: ScheduleGame | null;
  guildId: string;
  teamCode: string;
  pollTimer: ReturnType<typeof setTimeout> | null;
  lastAnnouncedPeriod: number;
  // Standings snapshot taken when the game went LIVE, for the final card's standings change.
  standingsBefore: TeamStanding[] | null;
  // Regular-season career totals (goals/points) as of before the current game, keyed by playerId.
  // Cleared on every transition into LIVE since the NHL API only updates career totals after a game.
  careerCache: Map<number, CareerTotals>;
  // Pre-game season totals per leader category, filled by the same player lookup as careerCache.
  seasonCache: Map<number, Record<LeaderCategory, number>>;
  // League top-100 per leader category, taken when the game went LIVE (regular season only).
  leadersBefore: LeaderSnapshot | null;
  // Active goal-replay poll timers, so they can all be cancelled on stopTracker.
  replayPollTimers: Set<ReturnType<typeof setTimeout>>;
  // Shootout card posting for the current game (a new card after every attempt).
  shootout: ShootoutTracking | null;
  // xG-victim (Hayton) shot checks: MoneyPuck is polled at most once a minute, one check at a time.
  xgLastCheck: number;
  xgCheckRunning: boolean;
  // Primary-team players reaching a games-played milestone tonight (debut, 100th game), loaded
  // once per game from the dressed roster. Null until loaded.
  gamesMilestones: GamesMilestones | null;
}

interface GamesMilestones {
  gameId: number;
  players: Map<number, { name: string; lastName: string; label: string }>;
}

interface ShootoutTracking {
  gameId: number;
  lastQueued: number; // attempts shown on the last scheduled card
  chain: Promise<void>; // posts run in order so a slow send can't be overtaken by the next card
}

const trackers = new Map<string, TrackerContext>();

// Gold, same as goal cards with a celebration banner
const MILESTONE_COLOR = 0xFFD700;

// lastAnnouncedPeriod sentinel: the next poll records the current period without announcing it
const ADOPT_CURRENT_PERIOD = -1;

export function startTracker(client: Client, guildId: string): void {
  if (trackers.has(guildId)) {
    logger.info({ guildId }, 'Tracker already running');
    return;
  }

  const config = getGuildConfig(guildId);
  if (!config) {
    logger.warn({ guildId }, 'No guild config, cannot start tracker');
    return;
  }

  const ctx: TrackerContext = {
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

export function stopTracker(guildId: string): void {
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

export function stopAllTrackers(): void {
  for (const [guildId] of trackers) {
    stopTracker(guildId);
  }
}

function scheduleNext(client: Client, ctx: TrackerContext, delayMs: number): void {
  if (ctx.pollTimer) clearTimeout(ctx.pollTimer);
  ctx.pollTimer = setTimeout(() => tick(client, ctx), delayMs);
}

async function tick(client: Client, ctx: TrackerContext): Promise<void> {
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
  } catch (error) {
    logger.error({ error, state: ctx.state, guildId: ctx.guildId }, 'Tracker tick error');
    // Retry after a delay on errors
    scheduleNext(client, ctx, 30_000);
  }
}

async function handleIdle(client: Client, ctx: TrackerContext): Promise<void> {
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
    ctx.standingsBefore = standingsForSeason(await nhlClient.getStandings(true), ctx.currentGame.season);
    ctx.seasonCache.clear();
    ctx.leadersBefore = ctx.currentGame.gameType === 2 ? await loadLeaderSnapshot() : null;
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
  } else {
    scheduleNext(client, ctx, 30 * 60_000); // Check again in 30 min
  }
}

async function handlePreGame(client: Client, ctx: TrackerContext): Promise<void> {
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
    ctx.standingsBefore = standingsForSeason(await nhlClient.getStandings(true), ctx.currentGame.season);
    ctx.seasonCache.clear();
    ctx.leadersBefore = ctx.currentGame.gameType === 2 ? await loadLeaderSnapshot() : null;
    logger.info({ guildId: ctx.guildId, gameId: ctx.currentGame.id }, 'Game is now LIVE');

    // Post game start notification if not already posted
    const startPosted = await postGameStartNotification(client, ctx, pbp.homeTeam, pbp.awayTeam);
    if (startPosted) await postGamesMilestones(client, ctx, pbp);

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
    await maybeSendRewardsReminder(client, ctx.guildId, ctx.currentGame.id, gameStart);
  }

  if (timeUntilGame <= 30 * 60_000) {
    // Within 30 min of puck drop, poll every 60s
    scheduleNext(client, ctx, 60_000);
  } else {
    // More than 30 min out, poll every 5 min
    scheduleNext(client, ctx, 5 * 60_000);
  }
}

async function handleLive(client: Client, ctx: TrackerContext): Promise<void> {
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
  await maybeSendRewardsReminder(client, ctx.guildId, ctx.currentGame.id, new Date(ctx.currentGame.startTimeUTC).getTime());

  // Check for period changes and post period start notification (no ping, no delay)
  // Skip period 1 since "Game is starting!" already covers that
  const currentPeriod = pbp.period;
  if (ctx.lastAnnouncedPeriod === ADOPT_CURRENT_PERIOD) {
    ctx.lastAnnouncedPeriod = currentPeriod; // later periods still get announced
  } else if (currentPeriod > ctx.lastAnnouncedPeriod && currentPeriod > 1 && !pbp.clock.inIntermission) {
    ctx.lastAnnouncedPeriod = currentPeriod;
    await postPeriodStartNotification(client, ctx, currentPeriod, pbp.plays);
  } else if (currentPeriod > ctx.lastAnnouncedPeriod) {
    ctx.lastAnnouncedPeriod = currentPeriod; // Still track period 1, just don't announce it
  }

  // Detect new goals
  const goals = pbp.plays.filter(p => p.typeDescKey === 'goal');
  const config = getGuildConfig(ctx.guildId);
  if (!config?.gameday_channel_id) {
    scheduleNext(client, ctx, 10_000);
    return;
  }

  const spoilerMode = (config.spoiler_mode ?? 'off') as SpoilerMode;
  const delayMs = (config.spoiler_delay_seconds ?? 30) * 1000;

  for (const goal of goals) {
    // Shootout goals go on the shootout card instead (see queueShootoutUpdate)
    if (goal.periodDescriptor?.periodType === 'SO') continue;

    if (hasGoalBeenPosted(ctx.guildId, ctx.currentGame.id, goal.eventId)) {
      continue;
    }

    // Claim this goal immediately
    markGoalPosted(ctx.guildId, ctx.currentGame.id, goal.eventId);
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
        const channel = await client.channels.fetch(config.gameday_channel_id!);
        if (!channel || !channel.isTextBased()) {
          logger.error({ channelId: config.gameday_channel_id }, 'Game day channel not found');
          return;
        }

        // Fetch landing for rich goal data (player names, assists, headshots), and
        // build goalsSoFar (all goals up to and including this one, tagged with periodType)
        let landingGoal: LandingGoal | undefined;
        let goalsSoFar: LandingGoal[] = [];
        const flattened: LandingGoal[] = [];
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
        } catch (err) {
          logger.warn({ err, gameId, eventId }, 'Failed to fetch landing for goal details');
        }

        // Landing lags the play-by-play; fall back to it so the card never says "Unknown"
        if (!landingGoal) {
          const latestPbp = (await nhlClient.getPlayByPlay(gameId)) ?? pbp;
          const fromPbp = goalsSoFarFromPlays(latestPbp, eventId, flattened);
          if (fromPbp) {
            goalsSoFar = fromPbp;
            landingGoal = fromPbp[fromPbp.length - 1];
            logger.info({ gameId, eventId }, 'Goal not in landing yet, built card from play-by-play');
          } else {
            logger.warn({ gameId, eventId }, 'Goal missing from both landing and play-by-play roster');
          }
        }

        // Career totals for the scorer and assisters (regular season, primary team only), cached per game
        let careerBefore: CareerTotals | undefined;
        const assistersCareerBefore = new Map<number, CareerTotals>();
        if (landingGoal && isPrimaryTeam && gameType === 2) {
          careerBefore = await getCareerBefore(ctx, landingGoal.playerId, gameSeason);
          for (const a of landingGoal.assists) {
            const career = await getCareerBefore(ctx, a.playerId, gameSeason);
            if (career) assistersCareerBefore.set(a.playerId, career);
          }
        }

        const milestones = landingGoal
          ? detectMilestones({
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
        if (landingGoal && isPrimaryTeam && landingGoal.playerId === XG_VICTIM.playerId && appliesToXgVictim({ gameType, teamCode: ctx.teamCode })) {
          const goalsTonight = goalsSoFar.filter(g => g.playerId === XG_VICTIM.playerId && g.periodType !== 'SO').length;
          milestones?.push(await debtPaymentMilestone({ gameId, gameType, season: gameSeason }, goalsTonight));
        }

        // Scorer or assister playing their debut / 100th game tonight: note it on the card
        if (landingGoal && milestones && isPrimaryTeam && gameType === 2) {
          const tonight = (await loadGamesMilestones(ctx, pbp))?.players;
          for (const id of [landingGoal.playerId, ...landingGoal.assists.map(a => a.playerId)]) {
            const m = tonight?.get(id);
            if (m) milestones.push({ kind: 'games_played', label: `${m.lastName}'s ${m.label}`, celebrate: true });
          }
        }

        // NHL top-3 moves (regular season, primary team, snapshot taken at puck drop)
        const leaderAlerts = landingGoal && isPrimaryTeam && gameType === 2 && ctx.leadersBefore
          ? leaderAlertsForGoal({
              goal: landingGoal,
              goalsSoFar,
              teamCode: ctx.teamCode,
              snapshot: ctx.leadersBefore,
              seasonBefore: ctx.seasonCache,
            })
          : undefined;

        const guild = client.guilds.cache.get(ctx.guildId);
        const replayUrl = landingGoal?.highlightClipSharingUrl;
        const cardData: GoalCardData = {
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

        const { content, embed } = buildGoalCard(cardData, spoilerMode);
        const message = await (channel as TextChannel).send({
          content: content ?? undefined,
          embeds: [embed],
        });
        logger.info({ guildId: ctx.guildId, eventId }, 'Goal card posted');

        // Milestones also get their own post, so they don't scroll by inside a goal card
        const milestoneLines = milestonePostLines(milestones ?? []);
        if (milestoneLines.length > 0) {
          const embed = new EmbedBuilder()
            .setTitle('🎉 Milestone!')
            .setDescription(`${milestoneLines.join('\n')}\n\n[Goal card](${message.url})`)
            .setColor(MILESTONE_COLOR);
          if (landingGoal?.headshot) embed.setThumbnail(landingGoal.headshot);
          await (channel as TextChannel).send({ embeds: [embed] });
          logger.info({ guildId: ctx.guildId, eventId, milestoneLines }, 'Milestone post sent');
        }

        // If the replay clip isn't ready yet, poll the landing endpoint for it
        // and edit the message in place once it shows up.
        if (!replayUrl) {
          pollForReplay(ctx, gameId, eventId, cardData, spoilerMode, message, 1);
        }

        // DM anyone following the scorer or an assister (same moment as the card)
        if (landingGoal) {
          await sendFollowDms(client, gameId, {
            goal: landingGoal,
            teamCode: ctx.teamCode,
            homeAbbrev: pbp.homeTeam.abbrev,
            awayAbbrev: pbp.awayTeam.abbrev,
            periodNumber: goal.periodDescriptor?.number ?? 1,
            periodType,
            cardUrl: message.url,
            goalEmoji: serverEmoji(guild, 'lamp', '🚨'),
          });
        }
      } catch (error) {
        logger.error({ error, eventId }, 'Failed to post goal card');
      }
    }, delayMs);
  }

  scheduleNext(client, ctx, 10_000); // Poll every 10s during live game
}

// Regular-season career totals as of before this game, cached per game (the NHL API
// only updates totals after a game). The same lookup fills ctx.seasonCache with the
// player's pre-game season totals for the leader alerts. Undefined if unavailable.
async function getCareerBefore(ctx: TrackerContext, playerId: number, season: number): Promise<CareerTotals | undefined> {
  if (ctx.careerCache.has(playerId)) return ctx.careerCache.get(playerId);
  try {
    const playerStats = await nhlClient.getPlayerStats(playerId);
    const featured = playerStats?.featuredStats;
    // Before his first game of the season the NHL still reports last season → zeros
    ctx.seasonCache.set(playerId, seasonTotalsFrom(featured?.season === season ? featured.regularSeason?.subSeason : undefined));
    const career = playerStats?.careerTotals?.regularSeason;
    if (career && typeof career.goals === 'number' && typeof career.points === 'number') {
      const totals = { goals: career.goals, points: career.points, assists: career.assists, gamesPlayed: career.gamesPlayed };
      ctx.careerCache.set(playerId, totals);
      return totals;
    }
    logger.warn({ playerId }, 'Career totals missing from player stats response, skipping career milestones');
  } catch (err) {
    logger.warn({ err, playerId }, 'Failed to fetch player stats for career milestones');
  }
  return undefined;
}

// Poll the landing endpoint for a goal's highlight clip and edit the already-posted
// card in place once it appears. Stops on success, after REPLAY_POLL_MAX_ATTEMPTS
// attempts, or if the tracker is stopped (its timer gets cleared out from under it).
function pollForReplay(
  ctx: TrackerContext,
  gameId: number,
  eventId: number,
  cardData: GoalCardData,
  spoilerMode: SpoilerMode,
  message: Message,
  attempt: number,
): void {
  const timer = setTimeout(async () => {
    ctx.replayPollTimers.delete(timer);

    // getLanding never rejects — on a network/HTTP failure (404/5xx/429/parse
    // error/fetch exception, after its own internal retries) it resolves to
    // null. That's the real "network/API failure" case, so it's logged here
    // rather than relying on a catch that a plain fetch failure never reaches.
    const landing = await nhlClient.getLanding(gameId);
    if (!landing) {
      logger.warn({ gameId, eventId, attempt }, 'Landing endpoint unavailable while polling for goal replay, will retry');
    } else {
      const replayUrl = findReplayUrl(landing, eventId);
      if (replayUrl) {
        try {
          const { content, embed } = buildGoalCard({ ...cardData, replayUrl }, spoilerMode);
          await message.edit({ content: content ?? undefined, embeds: [embed] });
          logger.info({ guildId: ctx.guildId, eventId, attempt }, 'Replay link attached to goal card');
          return;
        } catch (err) {
          if (err instanceof DiscordAPIError && err.code === 10008) {
            logger.info({ gameId, eventId, attempt }, 'Goal card message was deleted, stopping replay poll');
            return;
          }
          logger.warn({ err, gameId, eventId, attempt }, 'Failed to edit goal card with replay link, will retry');
        }
      }
    }

    if (attempt < REPLAY_POLL_MAX_ATTEMPTS) {
      pollForReplay(ctx, gameId, eventId, cardData, spoilerMode, message, attempt + 1);
    } else {
      logger.info({ guildId: ctx.guildId, eventId }, 'Gave up polling for replay link');
    }
  }, REPLAY_POLL_INTERVAL_MS);
  ctx.replayPollTimers.add(timer);
}

const XG_CHECK_INTERVAL_MS = 60_000;

// Runs in the background so a slow MoneyPuck response never delays goal detection.
function maybeCheckXgVictim(client: Client, ctx: TrackerContext, pbp: PlayByPlayResponse): void {
  const game = ctx.currentGame;
  const channelId = getGuildConfig(ctx.guildId)?.gameday_channel_id;
  if (!game || !channelId || ctx.xgCheckRunning || Date.now() - ctx.xgLastCheck < XG_CHECK_INTERVAL_MS) return;
  const xgGame = { guildId: ctx.guildId, gameId: game.id, gameType: game.gameType, season: game.season, teamCode: ctx.teamCode, channelId };
  if (!appliesToXgVictim(xgGame)) return;

  ctx.xgLastCheck = Date.now();
  ctx.xgCheckRunning = true;
  checkVictimShots(client, xgGame, pbp)
    .catch(err => logger.error({ err, gameId: game.id }, 'xG-victim check failed'))
    .finally(() => { ctx.xgCheckRunning = false; });
}

// Posts a new shootout card after every attempt — an edited card would be buried by chat —
// on the same spoiler delay as goal cards. The card for the deciding attempt shows the winner.
// Goal posts are deduped in the DB, but these aren't: a restart mid-shootout re-posts the current state once.
function queueShootoutUpdate(client: Client, ctx: TrackerContext, pbp: PlayByPlayResponse): void {
  const game = ctx.currentGame;
  const config = getGuildConfig(ctx.guildId);
  if (!game || !config?.gameday_channel_id) return;

  const state = shootoutState(pbp);
  if (!state || state.attempts.length === 0) return;

  if (ctx.shootout?.gameId !== game.id) {
    ctx.shootout = { gameId: game.id, lastQueued: 0, chain: Promise.resolve() };
  }
  const tracking = ctx.shootout;
  if (state.attempts.length <= tracking.lastQueued) return;
  tracking.lastQueued = state.attempts.length;

  const spoilerMode = (config.spoiler_mode ?? 'off') as SpoilerMode;
  const delayMs = (config.spoiler_delay_seconds ?? 30) * 1000;
  const channelId = config.gameday_channel_id;

  const timer = setTimeout(() => {
    ctx.replayPollTimers.delete(timer);
    tracking.chain = tracking.chain.then(async () => {
      try {
        const guild = client.guilds.cache.get(ctx.guildId);
        const embed = buildShootoutCard(state, spoilerMode, ctx.teamCode, guild);
        const channel = await client.channels.fetch(channelId);
        if (!channel || !channel.isTextBased()) return;
        await (channel as TextChannel).send({ embeds: [embed] });
        logger.info({ guildId: ctx.guildId, gameId: game.id, attempts: state.attempts.length, complete: state.complete }, 'Shootout card posted');
      } catch (err) {
        logger.error({ err, gameId: game.id }, 'Failed to post shootout card');
      }
    });
  }, delayMs);
  ctx.replayPollTimers.add(timer);
}

async function handleFinal(client: Client, ctx: TrackerContext): Promise<void> {
  if (!ctx.currentGame) {
    ctx.state = 'IDLE';
    scheduleNext(client, ctx, 0);
    return;
  }

  const gameId = ctx.currentGame.id;

  if (hasFinalBeenPosted(ctx.guildId, gameId)) {
    logger.info({ guildId: ctx.guildId, gameId }, 'Final already posted, returning to IDLE');
    ctx.currentGame = null;
    ctx.state = 'IDLE';
    scheduleNext(client, ctx, 60_000);
    return;
  }

  const config = getGuildConfig(ctx.guildId);
  if (!config?.gameday_channel_id) {
    ctx.currentGame = null;
    ctx.state = 'IDLE';
    scheduleNext(client, ctx, 60_000);
    return;
  }

  // Claim the final post
  markFinalPosted(ctx.guildId, gameId);

  const spoilerMode = (config.spoiler_mode ?? 'off') as SpoilerMode;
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

      const channel = await client.channels.fetch(config.gameday_channel_id!);
      if (!channel || !channel.isTextBased()) {
        logger.error({ channelId: config.gameday_channel_id }, 'Game day channel not found');
        return;
      }

      const guild = client.guilds.cache.get(ctx.guildId);
      const { content, embed } = buildFinalCard(boxscore, spoilerMode, guild, ctx.teamCode);
      const finalMessage = await (channel as TextChannel).send({
        content: content ?? undefined,
        embeds: [embed],
      });
      logger.info({ guildId: ctx.guildId, gameId }, 'Final summary posted');

      // Standings reveal the result, so only when the final card shows scores; regular season only.
      startPostGameFollowUp({
        client,
        guildId: ctx.guildId,
        channelId: config.gameday_channel_id!,
        gameId,
        teamCode,
        awayAbbrev: landing.awayTeam.abbrev,
        homeAbbrev: landing.homeTeam.abbrev,
        finalMessage,
        standingsBefore,
        trackStandings: gameType === 2 && shouldIncludeScoresInEmbed(spoilerMode),
        gameType,
      });
    } catch (error) {
      logger.error({ error, gameId }, 'Failed to post final summary');
    }
  }, delayMs);

  ctx.currentGame = null;
  ctx.state = 'IDLE';
  ctx.lastAnnouncedPeriod = 0;
  scheduleNext(client, ctx, 60_000); // Back to idle, check again in 1 min
}

async function postGameStartNotification(
  client: Client,
  ctx: TrackerContext,
  homeTeam: { abbrev: string },
  awayTeam: { abbrev: string }
): Promise<boolean> {
  if (!ctx.currentGame) return false;

  const gameId = ctx.currentGame.id;

  // Check if already posted
  if (hasGameStartBeenPosted(ctx.guildId, gameId)) {
    logger.info({ guildId: ctx.guildId, gameId }, 'Game start already posted, skipping');
    return false;
  }

  const config = getGuildConfig(ctx.guildId);
  if (!config?.gameday_channel_id) {
    logger.warn({ guildId: ctx.guildId }, 'No gameday channel configured for game start notification');
    return false;
  }

  // Mark as posted immediately to prevent duplicates
  markGameStartPosted(ctx.guildId, gameId);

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
    const standings = standingsForSeason(await nhlClient.getStandings(), ctx.currentGame.season);
    const homeStanding = standings?.find(s => s.teamAbbrev.default === homeTeam.abbrev);
    const awayStanding = standings?.find(s => s.teamAbbrev.default === awayTeam.abbrev);

    // Format streak (W2, L1, OT, etc.)
    const formatStreak = (standing: typeof homeStanding) => {
      if (!standing) return '';
      const code = standing.streakCode;
      const count = standing.streakCount;
      if (code === 'OT') return 'OT';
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

    await (channel as TextChannel).send({
      content: gameStartContent(pingContent, guild),
      embeds: [embed],
    });

    logger.info({ guildId: ctx.guildId, gameId }, 'Game start notification posted');
    return true;
  } catch (error) {
    logger.error({ error, gameId: ctx.currentGame.id }, 'Failed to post game start notification');
    return false;
  }
}

/**
 * Primary-team players in tonight's dressed roster who are making their NHL debut or playing
 * a hundredth game (regular season only). Loaded once per game; it also warms careerCache
 * for the goal cards. Null until the roster is out (the play-by-play fills it at puck drop).
 */
async function loadGamesMilestones(ctx: TrackerContext, pbp: PlayByPlayResponse): Promise<GamesMilestones | null> {
  const game = ctx.currentGame;
  if (!game || game.gameType !== 2) return null;
  if (ctx.gamesMilestones?.gameId === game.id) return ctx.gamesMilestones;

  const teamId = pbp.homeTeam.abbrev === ctx.teamCode ? pbp.homeTeam.id : pbp.awayTeam.id;
  const dressed = (pbp.rosterSpots ?? []).filter(s => s.teamId === teamId);
  if (dressed.length === 0) return null;

  const players: GamesMilestones['players'] = new Map();
  for (const spot of dressed) {
    let gamesBefore = (await getCareerBefore(ctx, spot.playerId, game.season))?.gamesPlayed;
    // No regular-season career totals at all: a debut (same rule as the morning milestone
    // watch). A profile that fails to load is skipped rather than called a debut.
    if (gamesBefore === undefined) {
      const profile = await nhlClient.getPlayerStats(spot.playerId).catch(() => null);
      if (profile && !profile.careerTotals?.regularSeason) gamesBefore = 0;
    }
    const label = gamesBefore === undefined ? null : gamesPlayedMilestone(gamesBefore);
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
async function postGamesMilestones(client: Client, ctx: TrackerContext, pbp: PlayByPlayResponse): Promise<void> {
  try {
    const tonight = await loadGamesMilestones(ctx, pbp);
    if (!tonight || tonight.players.size === 0) return;
    const channelId = getGuildConfig(ctx.guildId)?.gameday_channel_id;
    if (!channelId) return;
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased()) return;

    const lines = [...tonight.players.values()].map(p => `**${p.name}**: ${p.label}`);
    const embed = new EmbedBuilder()
      .setTitle('🎉 Milestone night')
      .setDescription(lines.join('\n'))
      .setColor(MILESTONE_COLOR);
    await (channel as TextChannel).send({ embeds: [embed] });
    logger.info({ guildId: ctx.guildId, gameId: tonight.gameId, lines }, 'Games-played milestones posted');
  } catch (error) {
    logger.error({ error, guildId: ctx.guildId }, 'Failed to post games-played milestones');
  }
}

async function postPeriodStartNotification(
  client: Client,
  ctx: TrackerContext,
  period: number,
  plays: Play[]
): Promise<void> {
  const config = getGuildConfig(ctx.guildId);
  if (!config?.gameday_channel_id) return;

  try {
    const channel = await client.channels.fetch(config.gameday_channel_id);
    if (!channel || !channel.isTextBased()) return;

    // Determine period name
    // Check if this is overtime by looking at plays for OT period type
    const periodPlay = plays.find(p => p.periodDescriptor?.number === period);
    const isOT = periodPlay?.periodDescriptor?.periodType === 'OT';
    const isSO = periodPlay?.periodDescriptor?.periodType === 'SO';

    let periodName: string;
    if (isSO) {
      periodName = 'Shootout';
    } else if (isOT) {
      periodName = period === 4 ? 'Overtime' : `Overtime ${period - 3}`;
    } else {
      periodName = `Period ${period}`;
    }

    const { EmbedBuilder } = await import('discord.js');
    const embed = new EmbedBuilder()
      .setTitle(periodStartTitle(periodName, client.guilds.cache.get(ctx.guildId)))
      .setColor(0x006847);

    // No ping for period notifications
    await (channel as TextChannel).send({ embeds: [embed] });

    logger.info({ guildId: ctx.guildId, period, periodName }, 'Period start notification posted');
  } catch (error) {
    logger.error({ error, period }, 'Failed to post period start notification');
  }
}

import { Client, EmbedBuilder, Guild, TextChannel } from 'discord.js';
import { DateTime } from 'luxon';
import pino from 'pino';
import * as nhlClient from '../nhl/client.js';
import { getGuildConfig, hasDailyCardBeenPosted, markDailyCardPosted } from '../db/queries.js';
import { getTeamEmoji } from './goalCard.js';
import { serverEmoji } from './serverEmoji.js';
import { excludeInjured, findUpcomingMilestones, loadWatchPlayers } from './milestoneWatch.js';
import { formatInjuryLines, loadTeamInjuries } from './injuries.js';
import type { InjuryEntry } from './injuries.js';
import { standingsForSeason } from './standings.js';
import type { ScheduleGame, TeamStanding } from '../nhl/types.js';

const logger = pino({ name: 'daily-card-service' });
const POLL_INTERVAL_MS = 60_000;
const DEFAULT_ZONE = 'America/Denver';
export const DEFAULT_SEASON_START = '2026-09-29';
export const DEFAULT_SEASON_END = '2027-04-10';
const CARD_COLOR = 0x006847;

let timer: ReturnType<typeof setInterval> | null = null;

export function startDailyCardService(client: Client): void {
  if (timer) return;
  logger.info('Starting daily card service');
  timer = setInterval(() => tick(client), POLL_INTERVAL_MS);
  tick(client);
}

export function stopDailyCardService(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
    logger.info('Stopped daily card service');
  }
}

async function tick(client: Client): Promise<void> {
  logger.debug('Daily card scheduler tick');
  for (const [guildId] of client.guilds.cache) {
    try {
      await processGuild(client, guildId);
    } catch (err) {
      logger.error({ err, guildId }, 'Error processing daily card for guild');
    }
  }
}

async function processGuild(client: Client, guildId: string): Promise<void> {
  const config = getGuildConfig(guildId);
  if (!config?.gameday_channel_id || !config.daily_card_enabled) return;

  const zone = config.timezone || DEFAULT_ZONE;
  const now = DateTime.now().setZone(zone);
  const todayISO = now.toISODate();
  if (!todayISO) return;

  if (now.hour < config.daily_card_hour) return;
  if (hasDailyCardBeenPosted(guildId, todayISO)) return;

  const scheduleResponse = await nhlClient.getSchedule(config.primary_team);
  if (!scheduleResponse) {
    // Transient NHL API failure (fetchJson already retried 3x). Don't claim the day —
    // a genuinely empty/off-season schedule is handled below, but this isn't that; we
    // want to retry next tick instead of silently suppressing today's card.
    logger.warn({ guildId }, 'Schedule unavailable, will retry next tick');
    return;
  }

  const games = scheduleResponse.games ?? [];
  const window = {
    start: config.season_start || DEFAULT_SEASON_START,
    end: config.season_end || DEFAULT_SEASON_END,
  };
  const selection = selectDailyCard(games, todayISO, zone, window);
  if (selection.kind === 'none') {
    // Nothing to post (off-season), but claim the day so we don't refetch the schedule
    // on every tick until a real game shows up.
    markDailyCardPosted(guildId, todayISO);
    return;
  }

  // Skip a stale pre-game card if the bot was down past puck drop — the game is already
  // live/final by the time we notice it. Still claim the day so we don't retry every tick.
  if (selection.kind === 'game' && selection.game.gameState !== 'FUT' && selection.game.gameState !== 'PRE') {
    markDailyCardPosted(guildId, todayISO);
    logger.info({ guildId, gameState: selection.game.gameState }, 'Skipping stale pre-game card; game already underway');
    return;
  }

  // Claim before posting so a slow post (or a second overlapping tick) can't double-post.
  if (!markDailyCardPosted(guildId, todayISO)) return;

  try {
    const channel = await client.channels.fetch(config.gameday_channel_id);
    if (!channel || !channel.isTextBased()) {
      logger.error({ guildId, channelId: config.gameday_channel_id }, 'Gameday channel not found for daily card');
      return;
    }

    const guild = client.guilds.cache.get(guildId);

    let embed: EmbedBuilder;
    if (selection.kind === 'game') {
      const standingsResponse = await nhlClient.getStandings();
      const teamName = standingsResponse?.standings.find(s => s.teamAbbrev.default === config.primary_team)?.teamName.default;
      const injuries = teamName ? await loadTeamInjuries(teamName) : null;
      if (!injuries) logger.warn({ teamName }, 'No injury report: card has no injury section and milestone watch may include injured players');
      const milestoneLines = await loadMilestoneLines(selection.game, config.primary_team, injuries);
      const injuryLines = injuries ? formatInjuryLines(injuries, todayISO) : [];
      // Only this season's standings — during preseason the NHL still serves last season's
      const standings = standingsForSeason(standingsResponse, selection.game.season);
      embed = buildPreGameCard(selection.game, games, config.primary_team, standings, guild, milestoneLines, injuryLines);
    } else {
      const phrase = pickOffDayPhrase(todayISO);
      embed = buildOffDayCard(phrase, selection.nextGame, config.primary_team);
    }

    await (channel as TextChannel).send({ embeds: [embed] });
    logger.info({ guildId, kind: selection.kind }, 'Daily card posted');
  } catch (err) {
    logger.error({ err, guildId }, 'Failed to post daily card');
  }
}

// Regular season only: the watched stats are regular-season totals. Never blocks the card.
// Injured players (IR / out) are left off; day-to-day ones are flagged.
async function loadMilestoneLines(game: ScheduleGame, primaryTeam: string, injuries: Map<string, InjuryEntry> | null): Promise<string[]> {
  if (game.gameType !== 2) return [];
  try {
    const players = await loadWatchPlayers(primaryTeam, game.season);
    if (!players) return [];
    return findUpcomingMilestones(excludeInjured(players, injuries));
  } catch (err) {
    logger.warn({ err }, 'Milestone watch failed, posting card without it');
    return [];
  }
}

// --- Pure decision logic ---

export type DailyCardSelection =
  | { kind: 'game'; game: ScheduleGame }
  | { kind: 'offday'; nextGame?: ScheduleGame }
  | { kind: 'none' };

export interface SeasonWindow {
  start: string; // ISO YYYY-MM-DD
  end: string; // ISO YYYY-MM-DD
}

export function selectDailyCard(
  games: ScheduleGame[],
  todayISO: string,
  zone: string,
  window: SeasonWindow
): DailyCardSelection {
  const gameToday = games.find(
    g => DateTime.fromISO(g.startTimeUTC, { zone: 'utc' }).setZone(zone).toISODate() === todayISO
  );
  if (gameToday) {
    return { kind: 'game', game: gameToday };
  }

  const inConfiguredWindow = window.start <= todayISO && todayISO <= window.end;
  const hasFuturePlayoffGame = games.some(g => g.gameType === 3 && g.gameDate >= todayISO);

  if (!inConfiguredWindow && !hasFuturePlayoffGame) {
    return { kind: 'none' };
  }

  const upcoming = games
    .filter(g => g.gameDate > todayISO)
    .sort((a, b) => (a.gameDate < b.gameDate ? -1 : a.gameDate > b.gameDate ? 1 : 0));

  return { kind: 'offday', nextGame: upcoming[0] };
}

export const OFF_DAY_PHRASES: string[] = [
  'No game today. Touch grass.',
  'Off day. Go outside.',
  'No hockey tonight. Get a hobby.',
  'Rest day. Hydrate.',
  'Nothing on the schedule. Call your mom.',
  'No game today. Read a book or something.',
  'Day off. Stretch. Nap. Repeat.',
  'No puck drop tonight. Go for a walk.',
  "Off night. Do the dishes you've been avoiding.",
  "No game. Take a break. We'll be here tomorrow.",
  'No game today. Go stare at a frozen pond and think about what could be.',
  'Off day. Your blood pressure thanks you.',
  'No hockey tonight. Try talking to the people you live with.',
  'Nothing scheduled. Rewatch the goals, nobody will judge you.',
  'Day off. The power play is resting too. Thankfully.',
  'No game tonight. Go make a sandwich worthy of a playoff run.',
  'Off night. Refresh the standings like it will change anything.',
  'No puck drop. Do some laundry before your jersey becomes a biohazard.',
  'Rest day. Even the Zammoth is taking it easy.',
  'No game. Text a friend who isn\'t in this server.',
  'Off day. Go outside, the sun misses you.',
  'Nothing on tonight. Practice your celly in the mirror.',
  'No game today. Fall asleep at a reasonable hour for once.',
  'Off night. Argue about line combos responsibly.',
  'No hockey. Somewhere, Hayton is working on finishing.',
];

/** Holiday messages that replace the rotating phrase on their date (MM-DD, in the server's time zone). */
export const HOLIDAY_PHRASES: Record<string, string> = {
  '12-25': '🎄 Merry Christmas from Tusky! No hockey today, so enjoy the day with your people. 🦣',
};

export function pickOffDayPhrase(todayISO: string): string {
  const holiday = HOLIDAY_PHRASES[todayISO.slice(5, 10)];
  if (holiday) return holiday;
  const dayOfYear = DateTime.fromISO(todayISO).ordinal;
  return OFF_DAY_PHRASES[dayOfYear % OFF_DAY_PHRASES.length];
}

export interface SeasonSeriesRecord {
  wins: number;
  losses: number;
  otLosses: number;
}

/** Season series (regular season only) for `primaryTeam` against `opponent`, from completed games. */
export function calculateSeasonSeries(
  games: ScheduleGame[],
  primaryTeam: string,
  opponent: string
): SeasonSeriesRecord {
  const record: SeasonSeriesRecord = { wins: 0, losses: 0, otLosses: 0 };

  for (const g of games) {
    if (g.gameType !== 2) continue;
    if (g.gameState !== 'FINAL' && g.gameState !== 'OFF') continue;

    const isHome = g.homeTeam.abbrev === primaryTeam;
    const isAway = g.awayTeam.abbrev === primaryTeam;
    if (!isHome && !isAway) continue;

    const opponentAbbrev = isHome ? g.awayTeam.abbrev : g.homeTeam.abbrev;
    if (opponentAbbrev !== opponent) continue;

    const primaryScore = isHome ? g.homeTeam.score : g.awayTeam.score;
    const opponentScore = isHome ? g.awayTeam.score : g.homeTeam.score;
    if (primaryScore == null || opponentScore == null) continue;

    if (primaryScore > opponentScore) {
      record.wins++;
    } else {
      const lastPeriodType = g.gameOutcome?.lastPeriodType;
      if (lastPeriodType === 'OT' || lastPeriodType === 'SO') {
        record.otLosses++;
      } else {
        record.losses++;
      }
    }
  }

  return record;
}

function formatSeasonSeries(record: SeasonSeriesRecord): string {
  return `${record.wins}-${record.losses}-${record.otLosses}`;
}

// --- Embed builders ---

function formatStreak(standing: TeamStanding | undefined): string {
  if (!standing) return '';
  if (standing.streakCode === 'OT') return 'OT';
  return `${standing.streakCode}${standing.streakCount}`;
}

function formatRecordLine(abbrev: string, standing: TeamStanding | undefined): string | null {
  if (!standing) return null;
  return `**${abbrev}**: GP:${standing.gamesPlayed} W:${standing.wins} L:${standing.losses} OT:${standing.otLosses} PTS:${standing.points} S:${formatStreak(standing)}`;
}

export function buildPreGameCard(
  game: ScheduleGame,
  seasonGames: ScheduleGame[],
  primaryTeam: string,
  standings: TeamStanding[] | null,
  guild?: Guild,
  milestoneLines: string[] = [],
  injuryLines: string[] = []
): EmbedBuilder {
  const homeEmoji = getTeamEmoji(game.homeTeam.abbrev, guild);
  const awayEmoji = getTeamEmoji(game.awayTeam.abbrev, guild);

  const lines: string[] = [`${awayEmoji} **${game.awayTeam.abbrev}** @ **${game.homeTeam.abbrev}** ${homeEmoji}`, ''];

  const homeStanding = standings?.find(s => s.teamAbbrev.default === game.homeTeam.abbrev);
  const awayStanding = standings?.find(s => s.teamAbbrev.default === game.awayTeam.abbrev);
  const awayRecordLine = formatRecordLine(game.awayTeam.abbrev, awayStanding);
  const homeRecordLine = formatRecordLine(game.homeTeam.abbrev, homeStanding);
  if (awayRecordLine) lines.push(awayRecordLine);
  if (homeRecordLine) lines.push(homeRecordLine);
  lines.push('');

  const unixSeconds = Math.floor(new Date(game.startTimeUTC).getTime() / 1000);
  lines.push(`**Puck drop:** <t:${unixSeconds}:t>`);
  lines.push(`**Venue:** ${game.venue.default}`);

  if (game.tvBroadcasts && game.tvBroadcasts.length > 0) {
    const networks = game.tvBroadcasts.map(tv => tv.network).join(', ');
    lines.push(`**TV:** ${networks}`);
  }

  const isHome = game.homeTeam.abbrev === primaryTeam;
  const isAway = game.awayTeam.abbrev === primaryTeam;
  if (isHome || isAway) {
    const opponent = isHome ? game.awayTeam.abbrev : game.homeTeam.abbrev;
    const series = calculateSeasonSeries(seasonGames, primaryTeam, opponent);
    const gamesPlayed = series.wins + series.losses + series.otLosses;
    if (gamesPlayed > 0) {
      lines.push(`**Season series:** ${formatSeasonSeries(series)}`);
    }
  }

  if (injuryLines.length > 0) {
    lines.push('', '🩹 **Injury report**', ...injuryLines);
  }

  if (milestoneLines.length > 0) {
    lines.push('', '🎯 **Milestone watch**', ...milestoneLines);
  }

  const embed = new EmbedBuilder()
    .setTitle(`${serverEmoji(guild, 'mammoth')} Game day!`.trim())
    .setDescription(lines.join('\n'))
    .setColor(CARD_COLOR);

  const thumbnail = isHome ? game.homeTeam.logo : isAway ? game.awayTeam.logo : undefined;
  if (thumbnail) embed.setThumbnail(thumbnail);

  return embed;
}

export function buildOffDayCard(
  phrase: string,
  nextGame: ScheduleGame | undefined,
  primaryTeam: string
): EmbedBuilder {
  const lines: string[] = [phrase];

  if (nextGame) {
    const unixSeconds = Math.floor(new Date(nextGame.startTimeUTC).getTime() / 1000);
    lines.push('');
    lines.push(`**Next game:** ${nextGame.awayTeam.abbrev} @ ${nextGame.homeTeam.abbrev} — <t:${unixSeconds}:F>`);
  }

  const embed = new EmbedBuilder()
    .setTitle('No game today')
    .setDescription(lines.join('\n'))
    .setColor(CARD_COLOR);

  if (nextGame) {
    const isHome = nextGame.homeTeam.abbrev === primaryTeam;
    const isAway = nextGame.awayTeam.abbrev === primaryTeam;
    const thumbnail = isHome ? nextGame.homeTeam.logo : isAway ? nextGame.awayTeam.logo : undefined;
    if (thumbnail) embed.setThumbnail(thumbnail);
  }

  return embed;
}

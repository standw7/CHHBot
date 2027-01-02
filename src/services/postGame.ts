import { Client, EmbedBuilder, Guild, Message, TextChannel } from 'discord.js';
import pino from 'pino';
import * as nhlClient from '../nhl/client.js';
import { getTeamEmoji } from './goalCard.js';
import { playerEmoji } from './serverEmoji.js';
import { sendFirstStarDms } from './follows.js';
import { getGuildConfig } from '../db/queries.js';
import { loadToiChart, postToChannels, toiMessage, linesMessage } from './toiPost.js';
import { loadDeserveToWin, meterMessage } from './deserveToWin.js';
import type { TeamStanding, ThreeStar } from '../nhl/types.js';

const logger = pino({ name: 'post-game' });

// After the final card, re-check the NHL every minute for up to an hour for
// updated standings and the published three stars.
const FOLLOW_UP_INTERVAL_MS = 60_000;
const FOLLOW_UP_MAX_ATTEMPTS = 60;
const CARD_COLOR = 0x006847;

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

function findTeam(standings: TeamStanding[], team: string): TeamStanding | undefined {
  return standings.find(s => s.teamAbbrev.default === team);
}

/**
 * e.g. "**3rd in Central** (↑ from 4th) · 94 pts · holding a division playoff spot".
 * `before` is the pre-game snapshot (null → no arrow). Returns null if the team is missing.
 */
export function formatStandingsLine(before: TeamStanding[] | null, after: TeamStanding[], team: string): string | null {
  const us = findTeam(after, team);
  if (!us) return null;

  let place = `**${ordinal(us.divisionSequence)} in ${us.divisionName}**`;
  const prev = before ? findTeam(before, team) : undefined;
  if (prev && prev.divisionSequence !== us.divisionSequence) {
    const arrow = us.divisionSequence < prev.divisionSequence ? '↑' : '↓';
    place += ` (${arrow} from ${ordinal(prev.divisionSequence)})`;
  }

  const parts = [place, `${us.points} pts`];
  if (us.divisionSequence <= 3) {
    parts.push('holding a division playoff spot');
  } else if (us.wildcardSequence === 1 || us.wildcardSequence === 2) {
    parts.push(`${ordinal(us.wildcardSequence)} wild card`);
  } else {
    const wc2 = after.find(s => s.conferenceAbbrev === us.conferenceAbbrev && s.wildcardSequence === 2);
    if (wc2) {
      const gap = wc2.points - us.points;
      parts.push(gap > 0 ? `${gap} pt${gap === 1 ? '' : 's'} out of a wild card spot` : 'tied on points with the 2nd wild card');
    }
  }
  return parts.join(' · ');
}

/** e.g. "2G 1A" for skaters, ".957 SV%, 1.01 GAA" for goalies. */
export function formatStarStats(star: ThreeStar): string {
  if (star.position === 'G') {
    const sv = star.savePctg !== undefined ? `${star.savePctg.toFixed(3).replace(/^0/, '')} SV%` : '';
    const gaa = star.goalsAgainstAverage !== undefined ? `${star.goalsAgainstAverage.toFixed(2)} GAA` : '';
    return [sv, gaa].filter(Boolean).join(', ');
  }
  return `${star.goals ?? 0}G ${star.assists ?? 0}A`;
}

function starName(star: ThreeStar): string {
  return star.name?.default ?? `${star.firstName?.default ?? ''} ${star.lastName?.default ?? ''}`.trim();
}

/** e.g. "⭐ C. Keller (UTA): 2G 1A" or "⭐⭐⭐ K. Vejmelka (UTA): .957 SV%, 1.01 GAA". */
export function formatStarLine(star: ThreeStar, guild?: Guild): string {
  const team = star.teamAbbrev ? ` (${star.teamAbbrev})` : '';
  const stats = formatStarStats(star);
  const emoji = playerEmoji(guild, starName(star));
  return `${'⭐'.repeat(star.star)} ${emoji ? `${emoji} ` : ''}${starName(star)}${team}${stats ? `: ${stats}` : ''}`;
}

/** All three stars are out (the NHL publishes them one at a time, 3rd star first). */
export function threeStarsComplete(stars: ThreeStar[]): boolean {
  return [1, 2, 3].every(n => stars.some(s => s.star === n));
}

export function buildThreeStarsCard(stars: ThreeStar[], awayAbbrev: string, homeAbbrev: string, guild?: Guild): EmbedBuilder {
  const sorted = [...stars].sort((a, b) => a.star - b.star);
  const away = guild ? `${getTeamEmoji(awayAbbrev, guild)} ${awayAbbrev}` : awayAbbrev;
  const home = guild ? `${homeAbbrev} ${getTeamEmoji(homeAbbrev, guild)}` : homeAbbrev;
  const embed = new EmbedBuilder()
    .setTitle(`⭐ Three Stars · ${away} @ ${home}`)
    .setDescription(sorted.map(s => formatStarLine(s, guild)).join('\n'))
    .setColor(CARD_COLOR);
  if (sorted[0]?.headshot) embed.setThumbnail(sorted[0].headshot);
  return embed;
}

export interface PostGameFollowUp {
  client: Client;
  guildId: string;
  channelId: string;
  gameId: number;
  teamCode: string;
  awayAbbrev: string;
  homeAbbrev: string;
  finalMessage: Message | null;
  // Set to track standings (regular season, scores shown): pre-game standings snapshot.
  standingsBefore: TeamStanding[] | null;
  trackStandings: boolean;
  gameType: number;
}

/** TOI chart after regular-season and playoff games, in guilds with game charts on. */
export function shouldPostToiChart(gameType: number, hscChartsEnabled: number | undefined): boolean {
  return (gameType === 2 || gameType === 3) && hscChartsEnabled === 1;
}

/**
 * Polls once a minute (up to an hour): edits the standings line into the final card
 * once the team's games played increments, and posts the three stars card once the
 * NHL publishes the first one, editing it as the other two arrive. Not persisted — a restart drops a pending follow-up.
 */
export function startPostGameFollowUp(f: PostGameFollowUp): void {
  const beforeUs = f.standingsBefore ? findTeam(f.standingsBefore, f.teamCode) : undefined;
  let standingsDone = !f.trackStandings || !f.finalMessage || !beforeUs;
  let starsDone = false;
  let starsCard: Message | null = null;
  let starsShown = 0;
  let firstStarDmsSent = false;
  const chartsWanted = shouldPostToiChart(f.gameType, getGuildConfig(f.guildId)?.hsc_charts_enabled);
  let toiDone = !chartsWanted;
  let meterDone = !chartsWanted;
  let attempt = 0;

  const tick = async () => {
    attempt++;
    try {
      if (!starsDone) {
        // The NHL publishes the stars one at a time (3rd, then 2nd, then 1st), so post the card
        // as soon as one shows up and edit it as the rest arrive.
        const landing = await nhlClient.getLanding(f.gameId);
        const stars = landing?.summary?.threeStars ?? [];
        if (stars.length > starsShown) {
          const guild = f.client.guilds.cache.get(f.guildId);
          const embed = buildThreeStarsCard(stars, f.awayAbbrev, f.homeAbbrev, guild);
          if (starsCard) {
            await starsCard.edit({ embeds: [embed] });
            logger.info({ guildId: f.guildId, gameId: f.gameId, stars: stars.length }, 'Three stars card updated');
          } else {
            const channel = await f.client.channels.fetch(f.channelId);
            if (channel?.isTextBased()) {
              starsCard = await (channel as TextChannel).send({ embeds: [embed] });
              logger.info({ guildId: f.guildId, gameId: f.gameId, stars: stars.length }, 'Three stars card posted');
            }
          }
          starsShown = stars.length;
        }

        const first = stars.find(s => s.star === 1);
        if (first?.playerId && starsCard && !firstStarDmsSent) {
          firstStarDmsSent = true;
          const lastName = first.lastName?.default ?? starName(first).replace(/^\S+\.\s+/, '');
          await sendFirstStarDms(f.client, f.gameId, first.playerId, lastName, formatStarStats(first), f.awayAbbrev, f.homeAbbrev, starsCard.url);
        }
        starsDone = threeStarsComplete(stars) && firstStarDmsSent;
      }

      if (!standingsDone && beforeUs && f.finalMessage) {
        const standings = (await nhlClient.getStandings(true))?.standings;
        const nowUs = standings ? findTeam(standings, f.teamCode) : undefined;
        if (standings && nowUs && nowUs.gamesPlayed > beforeUs.gamesPlayed) {
          standingsDone = true;
          const line = formatStandingsLine(f.standingsBefore, standings, f.teamCode);
          const original = f.finalMessage.embeds[0];
          if (line && original) {
            const embed = EmbedBuilder.from(original).addFields({ name: '📊 Standings', value: line, inline: false });
            await f.finalMessage.edit({ embeds: [embed] });
            logger.info({ guildId: f.guildId, gameId: f.gameId }, 'Standings added to final card');
          }
        }
      }
    } catch (error) {
      logger.error({ error, guildId: f.guildId, gameId: f.gameId, attempt }, 'Post-game follow-up error');
    }

    // TOI chart: waits until the NHL's shift data is complete
    if (!toiDone) {
      try {
        const chart = await loadToiChart(f.gameId, f.teamCode);
        if (chart && chart !== 'incomplete') {
          toiDone = true;
          await postToChannels(f.client, f.guildId, toiMessage(chart, f.gameId));
          await postToChannels(f.client, f.guildId, linesMessage(chart, f.gameId), 'news');
          logger.info({ guildId: f.guildId, gameId: f.gameId }, 'TOI chart posted');
        }
      } catch (error) {
        logger.error({ error, guildId: f.guildId, gameId: f.gameId, attempt }, 'TOI chart error');
      }
    }

    // Deserve To Win O'Meter: waits until MoneyPuck has the whole game
    if (!meterDone) {
      try {
        const meter = await loadDeserveToWin(f.gameId, f.teamCode);
        if (meter === null) {
          meterDone = true;
        } else if (meter !== 'incomplete') {
          meterDone = true;
          await postToChannels(f.client, f.guildId, meterMessage(meter, f.gameId, f.teamCode));
          logger.info({ guildId: f.guildId, gameId: f.gameId }, 'Deserve to win meter posted');
        }
      } catch (error) {
        logger.error({ error, guildId: f.guildId, gameId: f.gameId, attempt }, 'Deserve to win meter error');
      }
    }

    const pending = !starsDone || !standingsDone || !toiDone || !meterDone;
    if (pending && attempt < FOLLOW_UP_MAX_ATTEMPTS) {
      setTimeout(tick, FOLLOW_UP_INTERVAL_MS);
    } else if (pending) {
      logger.warn({ guildId: f.guildId, gameId: f.gameId, starsDone, standingsDone, toiDone, meterDone }, 'Post-game follow-up gave up');
    }
  };

  setTimeout(tick, FOLLOW_UP_INTERVAL_MS);
}

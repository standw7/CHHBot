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
exports.formatStandingsLine = formatStandingsLine;
exports.formatStarStats = formatStarStats;
exports.formatStarLine = formatStarLine;
exports.threeStarsComplete = threeStarsComplete;
exports.buildThreeStarsCard = buildThreeStarsCard;
exports.shouldPostToiChart = shouldPostToiChart;
exports.startPostGameFollowUp = startPostGameFollowUp;
const discord_js_1 = require("discord.js");
const pino_1 = __importDefault(require("pino"));
const nhlClient = __importStar(require("../nhl/client.js"));
const goalCard_js_1 = require("./goalCard.js");
const serverEmoji_js_1 = require("./serverEmoji.js");
const follows_js_1 = require("./follows.js");
const queries_js_1 = require("../db/queries.js");
const toiPost_js_1 = require("./toiPost.js");
const deserveToWin_js_1 = require("./deserveToWin.js");
const logger = (0, pino_1.default)({ name: 'post-game' });
// After the final card, re-check the NHL every minute for up to an hour for
// updated standings and the published three stars.
const FOLLOW_UP_INTERVAL_MS = 60_000;
const FOLLOW_UP_MAX_ATTEMPTS = 60;
const CARD_COLOR = 0x006847;
function ordinal(n) {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13)
        return `${n}th`;
    return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}
function findTeam(standings, team) {
    return standings.find(s => s.teamAbbrev.default === team);
}
/**
 * e.g. "**3rd in Central** (↑ from 4th) · 94 pts · holding a division playoff spot".
 * `before` is the pre-game snapshot (null → no arrow). Returns null if the team is missing.
 */
function formatStandingsLine(before, after, team) {
    const us = findTeam(after, team);
    if (!us)
        return null;
    let place = `**${ordinal(us.divisionSequence)} in ${us.divisionName}**`;
    const prev = before ? findTeam(before, team) : undefined;
    if (prev && prev.divisionSequence !== us.divisionSequence) {
        const arrow = us.divisionSequence < prev.divisionSequence ? '↑' : '↓';
        place += ` (${arrow} from ${ordinal(prev.divisionSequence)})`;
    }
    const parts = [place, `${us.points} pts`];
    if (us.divisionSequence <= 3) {
        parts.push('holding a division playoff spot');
    }
    else if (us.wildcardSequence === 1 || us.wildcardSequence === 2) {
        parts.push(`${ordinal(us.wildcardSequence)} wild card`);
    }
    else {
        const wc2 = after.find(s => s.conferenceAbbrev === us.conferenceAbbrev && s.wildcardSequence === 2);
        if (wc2) {
            const gap = wc2.points - us.points;
            parts.push(gap > 0 ? `${gap} pt${gap === 1 ? '' : 's'} out of a wild card spot` : 'tied on points with the 2nd wild card');
        }
    }
    return parts.join(' · ');
}
/** e.g. "2G 1A" for skaters, ".957 SV%, 1.01 GAA" for goalies. */
function formatStarStats(star) {
    if (star.position === 'G') {
        const sv = star.savePctg !== undefined ? `${star.savePctg.toFixed(3).replace(/^0/, '')} SV%` : '';
        const gaa = star.goalsAgainstAverage !== undefined ? `${star.goalsAgainstAverage.toFixed(2)} GAA` : '';
        return [sv, gaa].filter(Boolean).join(', ');
    }
    return `${star.goals ?? 0}G ${star.assists ?? 0}A`;
}
function starName(star) {
    return star.name?.default ?? `${star.firstName?.default ?? ''} ${star.lastName?.default ?? ''}`.trim();
}
/** e.g. "⭐ C. Keller (UTA): 2G 1A" or "⭐⭐⭐ K. Vejmelka (UTA): .957 SV%, 1.01 GAA". */
function formatStarLine(star, guild) {
    const team = star.teamAbbrev ? ` (${star.teamAbbrev})` : '';
    const stats = formatStarStats(star);
    const emoji = (0, serverEmoji_js_1.playerEmoji)(guild, starName(star));
    return `${'⭐'.repeat(star.star)} ${emoji ? `${emoji} ` : ''}${starName(star)}${team}${stats ? `: ${stats}` : ''}`;
}
/** All three stars are out (the NHL publishes them one at a time, 3rd star first). */
function threeStarsComplete(stars) {
    return [1, 2, 3].every(n => stars.some(s => s.star === n));
}
function buildThreeStarsCard(stars, awayAbbrev, homeAbbrev, guild) {
    const sorted = [...stars].sort((a, b) => a.star - b.star);
    const away = guild ? `${(0, goalCard_js_1.getTeamEmoji)(awayAbbrev, guild)} ${awayAbbrev}` : awayAbbrev;
    const home = guild ? `${homeAbbrev} ${(0, goalCard_js_1.getTeamEmoji)(homeAbbrev, guild)}` : homeAbbrev;
    const embed = new discord_js_1.EmbedBuilder()
        .setTitle(`⭐ Three Stars · ${away} @ ${home}`)
        .setDescription(sorted.map(s => formatStarLine(s, guild)).join('\n'))
        .setColor(CARD_COLOR);
    if (sorted[0]?.headshot)
        embed.setThumbnail(sorted[0].headshot);
    return embed;
}
/** TOI chart after regular-season and playoff games, in guilds with game charts on. */
function shouldPostToiChart(gameType, hscChartsEnabled) {
    return (gameType === 2 || gameType === 3) && hscChartsEnabled === 1;
}
/**
 * Polls once a minute (up to an hour): edits the standings line into the final card
 * once the team's games played increments, and posts the three stars card once the
 * NHL publishes the first one, editing it as the other two arrive. Not persisted — a restart drops a pending follow-up.
 */
function startPostGameFollowUp(f) {
    const beforeUs = f.standingsBefore ? findTeam(f.standingsBefore, f.teamCode) : undefined;
    let standingsDone = !f.trackStandings || !f.finalMessage || !beforeUs;
    let starsDone = false;
    let starsCard = null;
    let starsShown = 0;
    let firstStarDmsSent = false;
    const chartsWanted = shouldPostToiChart(f.gameType, (0, queries_js_1.getGuildConfig)(f.guildId)?.hsc_charts_enabled);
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
                    }
                    else {
                        const channel = await f.client.channels.fetch(f.channelId);
                        if (channel?.isTextBased()) {
                            starsCard = await channel.send({ embeds: [embed] });
                            logger.info({ guildId: f.guildId, gameId: f.gameId, stars: stars.length }, 'Three stars card posted');
                        }
                    }
                    starsShown = stars.length;
                }
                const first = stars.find(s => s.star === 1);
                if (first?.playerId && starsCard && !firstStarDmsSent) {
                    firstStarDmsSent = true;
                    const lastName = first.lastName?.default ?? starName(first).replace(/^\S+\.\s+/, '');
                    await (0, follows_js_1.sendFirstStarDms)(f.client, f.gameId, first.playerId, lastName, formatStarStats(first), f.awayAbbrev, f.homeAbbrev, starsCard.url);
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
                        const embed = discord_js_1.EmbedBuilder.from(original).addFields({ name: '📊 Standings', value: line, inline: false });
                        await f.finalMessage.edit({ embeds: [embed] });
                        logger.info({ guildId: f.guildId, gameId: f.gameId }, 'Standings added to final card');
                    }
                }
            }
        }
        catch (error) {
            logger.error({ error, guildId: f.guildId, gameId: f.gameId, attempt }, 'Post-game follow-up error');
        }
        // TOI chart: waits until the NHL's shift data is complete
        if (!toiDone) {
            try {
                const chart = await (0, toiPost_js_1.loadToiChart)(f.gameId, f.teamCode);
                if (chart && chart !== 'incomplete') {
                    toiDone = true;
                    await (0, toiPost_js_1.postToChannels)(f.client, f.guildId, (0, toiPost_js_1.toiMessage)(chart, f.gameId));
                    await (0, toiPost_js_1.postToChannels)(f.client, f.guildId, (0, toiPost_js_1.linesMessage)(chart, f.gameId), 'news');
                    logger.info({ guildId: f.guildId, gameId: f.gameId }, 'TOI chart posted');
                }
            }
            catch (error) {
                logger.error({ error, guildId: f.guildId, gameId: f.gameId, attempt }, 'TOI chart error');
            }
        }
        // Deserve To Win O'Meter: waits until MoneyPuck has the whole game
        if (!meterDone) {
            try {
                const meter = await (0, deserveToWin_js_1.loadDeserveToWin)(f.gameId, f.teamCode);
                if (meter === null) {
                    meterDone = true;
                }
                else if (meter !== 'incomplete') {
                    meterDone = true;
                    await (0, toiPost_js_1.postToChannels)(f.client, f.guildId, (0, deserveToWin_js_1.meterMessage)(meter, f.gameId, f.teamCode));
                    logger.info({ guildId: f.guildId, gameId: f.gameId }, 'Deserve to win meter posted');
                }
            }
            catch (error) {
                logger.error({ error, guildId: f.guildId, gameId: f.gameId, attempt }, 'Deserve to win meter error');
            }
        }
        const pending = !starsDone || !standingsDone || !toiDone || !meterDone;
        if (pending && attempt < FOLLOW_UP_MAX_ATTEMPTS) {
            setTimeout(tick, FOLLOW_UP_INTERVAL_MS);
        }
        else if (pending) {
            logger.warn({ guildId: f.guildId, gameId: f.gameId, starsDone, standingsDone, toiDone, meterDone }, 'Post-game follow-up gave up');
        }
    };
    setTimeout(tick, FOLLOW_UP_INTERVAL_MS);
}
//# sourceMappingURL=postGame.js.map
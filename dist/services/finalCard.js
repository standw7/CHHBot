"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildFinalCard = buildFinalCard;
const discord_js_1 = require("discord.js");
const spoiler_js_1 = require("./spoiler.js");
const goalCard_js_1 = require("./goalCard.js");
const serverEmoji_js_1 = require("./serverEmoji.js");
function buildFinalCard(boxscore, spoilerMode, guild, primaryTeam) {
    const { homeTeam, awayTeam } = boxscore;
    const embed = new discord_js_1.EmbedBuilder()
        .setTitle(`${(0, goalCard_js_1.getTeamEmoji)(awayTeam.abbrev, guild)} ${awayTeam.abbrev} @ ${homeTeam.abbrev} ${(0, goalCard_js_1.getTeamEmoji)(homeTeam.abbrev, guild)} - Final`)
        .setColor(0x006847);
    // Note how the game was decided (never reveals the score itself)
    const periodType = boxscore.periodDescriptor?.periodType;
    if (periodType === 'SO') {
        embed.setDescription('🥅 Won in a shootout');
    }
    else if (periodType === 'OT') {
        embed.setDescription('⏱️ Won in overtime');
    }
    if ((0, spoiler_js_1.shouldIncludeScoresInEmbed)(spoilerMode)) {
        embed.addFields({ name: `${(0, goalCard_js_1.getTeamEmoji)(homeTeam.abbrev, guild)} ${homeTeam.abbrev}`, value: `Goals: ${homeTeam.score} | Shots: ${homeTeam.sog}`, inline: true }, { name: `${(0, goalCard_js_1.getTeamEmoji)(awayTeam.abbrev, guild)} ${awayTeam.abbrev}`, value: `Goals: ${awayTeam.score} | Shots: ${awayTeam.sog}`, inline: true });
    }
    // Corner image: "Tusks Up" when we won (only when scores are shown anyway, since it gives the
    // result away), otherwise the home team logo
    const us = [homeTeam, awayTeam].find(t => t.abbrev === primaryTeam);
    const them = us === homeTeam ? awayTeam : homeTeam;
    const won = !!us && us.score > them.score && (0, spoiler_js_1.shouldIncludeScoresInEmbed)(spoilerMode);
    const thumbnail = (won && (0, serverEmoji_js_1.serverEmojiUrl)(guild, 'tusks')) || homeTeam.logo;
    if (thumbnail)
        embed.setThumbnail(thumbnail);
    // Spoiler-wrapped score line
    let content;
    const scoreLine = (0, spoiler_js_1.formatScoreLine)(awayTeam.abbrev, awayTeam.score, homeTeam.abbrev, homeTeam.score, awayTeam.sog, homeTeam.sog, spoilerMode);
    if (scoreLine) {
        content = scoreLine;
    }
    return { content, embed };
}
//# sourceMappingURL=finalCard.js.map
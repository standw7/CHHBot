"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serverEmoji = serverEmoji;
exports.serverEmojiUrl = serverEmojiUrl;
exports.playerEmoji = playerEmoji;
exports.gameStartContent = gameStartContent;
exports.periodStartTitle = periodStartTitle;
// Clean Hits custom emojis used in Tusky's posts. Each has a still (`lamp`) and an animated
// version (`lamp2`). Bots can use animated emojis without Nitro and everyone sees them move,
// so the animated one is preferred. Looked up by name, so renaming one on the server means
// updating it here; until then posts use the fallback.
function findEmoji(guild, name) {
    const find = (n) => guild?.emojis.cache.find(x => x.name?.toLowerCase() === n && x.available !== false);
    // The test server's copies are named `test_…`: sharing a name with the main server's emojis
    // makes Discord show them as `tusks~1` to anyone in both servers
    return find(`${name}2`) ?? find(name) ?? find(`test_${name}2`) ?? find(`test_${name}`);
}
/** The server's custom emoji `name` (animated version first) as message text, or `fallback`. */
function serverEmoji(guild, name, fallback = '') {
    const e = findEmoji(guild, name);
    return e ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : fallback;
}
/** Image URL of the custom emoji, for an embed's thumbnail. Undefined if the server lacks it. */
function serverEmojiUrl(guild, name) {
    const e = findEmoji(guild, name);
    return e && `https://cdn.discordapp.com/emojis/${e.id}.webp?size=128${e.animated ? '&animated=true' : ''}`;
}
// Players with their own emoji, by NHL last name + first initial
const PLAYER_EMOJIS = [
    { first: 'D', last: 'Guenther', emoji: 'shades' },
    { first: 'L', last: "O'Brien", emoji: 'chiclets' }, // "Spicy Tuna"
    { first: 'K', last: 'Vejmelka', emoji: 'veggie' },
];
/** A player's own emoji, from "Dylan Guenther" or "D. Guenther"; '' if they have none. */
function playerEmoji(guild, fullName) {
    const name = fullName.replace(/[’‘`]/g, "'").trim();
    const p = PLAYER_EMOJIS.find(x => name.startsWith(x.first) && name.endsWith(` ${x.last}`));
    return p ? serverEmoji(guild, p.emoji) : '';
}
/** Text above the "Game is starting!" card: the role ping (if any) and the puck drop emoji. */
function gameStartContent(ping, guild) {
    return `${ping}${serverEmoji(guild, 'puckdrop')}`.trim() || undefined;
}
function periodStartTitle(periodName, guild) {
    const emoji = periodName === 'Shootout' ? '🥅' : serverEmoji(guild, 'puckdrop', '🏒');
    return `${emoji} ${periodName} is starting!`;
}
//# sourceMappingURL=serverEmoji.js.map
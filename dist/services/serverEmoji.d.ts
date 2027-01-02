import type { Guild } from 'discord.js';
/** The server's custom emoji `name` (animated version first) as message text, or `fallback`. */
export declare function serverEmoji(guild: Guild | undefined, name: string, fallback?: string): string;
/** Image URL of the custom emoji, for an embed's thumbnail. Undefined if the server lacks it. */
export declare function serverEmojiUrl(guild: Guild | undefined, name: string): string | undefined;
/** A player's own emoji, from "Dylan Guenther" or "D. Guenther"; '' if they have none. */
export declare function playerEmoji(guild: Guild | undefined, fullName: string): string;
/** Text above the "Game is starting!" card: the role ping (if any) and the puck drop emoji. */
export declare function gameStartContent(ping: string, guild?: Guild): string | undefined;
export declare function periodStartTitle(periodName: string, guild?: Guild): string;
//# sourceMappingURL=serverEmoji.d.ts.map
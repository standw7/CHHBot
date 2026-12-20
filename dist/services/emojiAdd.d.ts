/**
 * `!emoji add <key>`: add a server emoji named `<key>` (e.g. `:bluefire:` → `bluefire`).
 * The key is only the new name. The image must be supplied explicitly, in order: an image
 * attached to the command, the replied-to message (its first image, else its first custom
 * emoji), or the emoji itself if the key was picked from Discord's emoji picker
 * (`<:bluefire:123>`). Tusky never looks an emoji up by name (that could copy, and reveal,
 * emoji from unrelated servers it's in); with no image it shows usage.
 *
 * Images: a still PNG, JPEG or GIF already within 256 KB goes to Discord unchanged; anything
 * else (bigger, WebP, AVIF) is converted by `emojiImage.ts` in a capped worker process.
 *
 * Discord-free so the whole flow is testable: `messageCreate.ts` `handlePrefixEmoji` checks
 * permissions and adapts the message and guild to `EmojiAddRequest` / `EmojiGuild`.
 */
import { MAX_EMOJI_BYTES, sniffImageType, type ConversionResult } from './emojiImage.js';
export { MAX_EMOJI_BYTES, sniffImageType };
/**
 * Who may add emoji (members, and Tusky itself): Create Expressions, the permission Discord's
 * Create Guild Emoji endpoint requires. Manage Expressions only edits/deletes existing emoji, so
 * it isn't enough, and Tusky shouldn't let a member add what Discord wouldn't let them add.
 * Also the slash command's default_member_permissions: Discord shows a command only to members
 * holding *every* bit in that set (Administrators always see it), so it's one bit, not an OR.
 */
export declare const EMOJI_ADD_PERMISSION: bigint;
/** `has()` counts Administrator as every permission (discord.js PermissionsBitField). */
export declare function canAddEmoji(permissions: {
    has(permission: bigint): boolean;
} | null | undefined): boolean;
export type EmojiKey = {
    kind: 'custom';
    name: string;
    id: string;
    animated: boolean;
} | {
    kind: 'name';
    name: string;
};
/**
 * `<:bluefire:123>` / `<a:bluefire:123>` (what Discord sends when a custom emoji is picked)
 * → custom; anything else → name, with one pair of surrounding colons dropped (`:bluefire:`).
 * The name isn't checked here; see `validateEmojiName`.
 */
export declare function parseEmojiKey(raw: string): EmojiKey;
/** First custom emoji in a message's text. */
export declare function firstCustomEmoji(content: string): Extract<EmojiKey, {
    kind: 'custom';
}> | null;
/** Null if Discord would accept the name (2–32 letters, numbers, underscores), else a reason. */
export declare function validateEmojiName(name: string): string | null;
export declare function emojiCdnUrl(id: string, animated: boolean): string;
/** Emoji slots per kind (static and animated are counted separately). */
export declare function emojiSlotLimit(premiumTier: number, features?: readonly string[]): number;
/** Null if there's room for one more emoji of this kind, otherwise a user-facing reason. */
export declare function checkEmojiSlots(existing: Array<{
    animated: boolean | null;
}>, animated: boolean, limit: number): string | null;
export declare function isAllowedImageUrl(url: string): boolean;
export declare class EmojiError extends Error {
}
/**
 * Content-Length, checked: 'malformed' unless absent or one plain whole number. `encoded` is true
 * when the body is compressed (Content-Encoding other than identity): the number then counts
 * encoded bytes, so it's still checked against the cap but never compared with the decoded size.
 * A number over the cap is returned as-is for the caller to refuse; nothing is allocated here.
 */
export declare function declaredLength(headers: Headers): {
    value: number | null;
    encoded: boolean;
} | 'malformed';
/**
 * Downloads a source image from Discord, reading at most `maxBytes` (the body is streamed and
 * the download stops as soon as it goes over). Throws EmojiError with a user-facing message.
 */
export declare function downloadSourceImage(url: string, fetchImpl?: typeof fetch, maxBytes?: number): Promise<Buffer>;
/** User-facing reply for a failed emoji create, by Discord API error code; null = unexpected. */
export declare function describeEmojiCreateError(code: unknown): string | null;
export declare const EMOJI_USAGE: string;
export interface ImageAttachment {
    url: string;
    size: number;
    contentType: string | null;
}
export interface EmojiAddRequest {
    /** Words after `!emoji`, e.g. `['add', ':bluefire:']`. */
    args: string[];
    /** Files attached to the command message. */
    attachments: ImageAttachment[];
    /** The replied-to message, or null when the command isn't a reply (or it was deleted). */
    fetchReferenced: () => Promise<{
        content: string;
        attachments: ImageAttachment[];
    } | null>;
}
export interface ExistingEmoji {
    id: string;
    name: string | null;
    animated: boolean | null;
    toString(): string;
}
export interface EmojiGuild {
    premiumTier: number;
    features: readonly string[];
    /** This server's emoji, read fresh (Tusky gets no emoji update events). */
    fetchEmojis: () => Promise<ExistingEmoji[]>;
    createEmoji: (image: Buffer, name: string) => Promise<{
        id: string;
        toString(): string;
    }>;
}
export type EmojiAddResult = {
    ok: true;
    reply: string;
    emojiId: string;
    name: string;
} | {
    ok: false;
    reply: string;
};
/**
 * Runs `!emoji add <key>` against a guild. Returns the reply to post. Unexpected errors from
 * `createEmoji` (no known Discord error code) are rethrown for the command's generic handler.
 */
export declare function addEmojiFromRequest(req: EmojiAddRequest, guild: EmojiGuild, fetchImpl?: typeof fetch, convert?: (data: Buffer) => Promise<ConversionResult>): Promise<EmojiAddResult>;
//# sourceMappingURL=emojiAdd.d.ts.map
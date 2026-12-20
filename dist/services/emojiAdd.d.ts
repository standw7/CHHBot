/**
 * `!emoji add <key>`: add a server emoji named `<key>` (e.g. `:bluefire:` → `bluefire`).
 * The key is only the new name. The image must be supplied explicitly, in order: an image
 * attached to the command, the replied-to message (its first image, else its first custom
 * emoji), or the emoji itself if the key was picked from Discord's emoji picker
 * (`<:bluefire:123>`). Tusky never looks an emoji up by name (that could copy, and reveal,
 * emoji from unrelated servers it's in); with no image it shows usage.
 *
 * Discord-free so the whole flow is testable: `messageCreate.ts` `handlePrefixEmoji` checks
 * permissions and adapts the message and guild to `EmojiAddRequest` / `EmojiGuild`.
 */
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
/** Discord's emoji upload limit (256 KiB). */
export declare const MAX_EMOJI_BYTES: number;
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
export type ImageType = 'png' | 'jpeg' | 'gif' | 'webp';
/** Image type from the file's first bytes (Discord accepts PNG, JPEG, GIF and WebP emoji). */
export declare function sniffImageType(data: Uint8Array): ImageType | null;
/** Null if the bytes can be an emoji, otherwise a user-facing reason. */
export declare function validateEmojiImage(data: Uint8Array): string | null;
export declare class EmojiError extends Error {
}
/** Downloads an emoji image. Throws EmojiError with a user-facing message. */
export declare function downloadEmojiImage(url: string, fetchImpl?: typeof fetch): Promise<Buffer>;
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
export declare function addEmojiFromRequest(req: EmojiAddRequest, guild: EmojiGuild, fetchImpl?: typeof fetch): Promise<EmojiAddResult>;
//# sourceMappingURL=emojiAdd.d.ts.map
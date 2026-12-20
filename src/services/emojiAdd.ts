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

import { PermissionFlagsBits } from 'discord.js';

/**
 * Who may add emoji (members, and Tusky itself): Create Expressions, the permission Discord's
 * Create Guild Emoji endpoint requires. Manage Expressions only edits/deletes existing emoji, so
 * it isn't enough, and Tusky shouldn't let a member add what Discord wouldn't let them add.
 * Also the slash command's default_member_permissions: Discord shows a command only to members
 * holding *every* bit in that set (Administrators always see it), so it's one bit, not an OR.
 */
export const EMOJI_ADD_PERMISSION = PermissionFlagsBits.CreateGuildExpressions;

/** `has()` counts Administrator as every permission (discord.js PermissionsBitField). */
export function canAddEmoji(permissions: { has(permission: bigint): boolean } | null | undefined): boolean {
  return !!permissions && permissions.has(EMOJI_ADD_PERMISSION);
}

/** Discord's emoji upload limit (256 KiB). */
export const MAX_EMOJI_BYTES = 256 * 1024;

export type EmojiKey =
  | { kind: 'custom'; name: string; id: string; animated: boolean }
  | { kind: 'name'; name: string };

/**
 * `<:bluefire:123>` / `<a:bluefire:123>` (what Discord sends when a custom emoji is picked)
 * → custom; anything else → name, with one pair of surrounding colons dropped (`:bluefire:`).
 * The name isn't checked here; see `validateEmojiName`.
 */
export function parseEmojiKey(raw: string): EmojiKey {
  const s = raw.trim();
  const custom = s.match(/^<(a?):(\w{1,32}):(\d{17,20})>$/);
  if (custom) return { kind: 'custom', animated: custom[1] === 'a', name: custom[2], id: custom[3] };
  return { kind: 'name', name: s.replace(/^:/, '').replace(/:$/, '') };
}

/** First custom emoji in a message's text. */
export function firstCustomEmoji(content: string): Extract<EmojiKey, { kind: 'custom' }> | null {
  const m = content.match(/<(a?):(\w{1,32}):(\d{17,20})>/);
  return m ? { kind: 'custom', animated: m[1] === 'a', name: m[2], id: m[3] } : null;
}

/** Null if Discord would accept the name (2–32 letters, numbers, underscores), else a reason. */
export function validateEmojiName(name: string): string | null {
  if (!/^\w+$/.test(name)) {
    return `\`${name.slice(0, 40)}\` can't be an emoji name: use only letters, numbers and underscores (e.g. \`:bluefire:\`).`;
  }
  if (name.length < 2 || name.length > 32) return `Emoji names must be 2–32 characters (\`${name.slice(0, 40)}\` is ${name.length}).`;
  return null;
}

export function emojiCdnUrl(id: string, animated: boolean): string {
  return `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'png'}`;
}

/** Emoji slots per kind (static and animated are counted separately). */
export function emojiSlotLimit(premiumTier: number, features: readonly string[] = []): number {
  const byTier = [50, 100, 150, 250][Math.max(0, Math.min(3, premiumTier))];
  return features.includes('MORE_EMOJI') ? Math.max(byTier, 200) : byTier;
}

/** Null if there's room for one more emoji of this kind, otherwise a user-facing reason. */
export function checkEmojiSlots(existing: Array<{ animated: boolean | null }>, animated: boolean, limit: number): string | null {
  const used = existing.filter(e => Boolean(e.animated) === animated).length;
  if (used < limit) return null;
  return `This server is out of ${animated ? 'animated' : 'static'} emoji slots (${used}/${limit}). Remove one first.`;
}

export type ImageType = 'png' | 'jpeg' | 'gif' | 'webp';

/** Image type from the file's first bytes (Discord accepts PNG, JPEG, GIF and WebP emoji). */
export function sniffImageType(data: Uint8Array): ImageType | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...data.subarray(from, to));
  if (data.length >= 8 && data[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'gif';
  if (data.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  return null;
}

const kib = (n: number) => `${Math.ceil(n / 1024)} KB`;
const tooBig = (n: number) => `That image is too big for an emoji (${kib(n)}; Discord's limit is 256 KB).`;

/** Null if the bytes can be an emoji, otherwise a user-facing reason. */
export function validateEmojiImage(data: Uint8Array): string | null {
  if (!sniffImageType(data)) return "That isn't a PNG, JPEG, GIF or WebP image.";
  if (data.length > MAX_EMOJI_BYTES) return tooBig(data.length);
  return null;
}

export class EmojiError extends Error {}

/** Downloads an emoji image. Throws EmojiError with a user-facing message. */
export async function downloadEmojiImage(url: string, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { 'User-Agent': 'Tusky-Discord-Bot/1.0' }, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new EmojiError("Couldn't download that image (timed out or unreachable). Try again in a bit.");
  }
  if (!res.ok) {
    throw new EmojiError(res.status === 404
      ? "That image doesn't exist anymore (the message or emoji may have been deleted)."
      : `Couldn't download that image (HTTP ${res.status}).`);
  }
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_EMOJI_BYTES) throw new EmojiError(tooBig(declared));
  const data = Buffer.from(await res.arrayBuffer());
  const problem = validateEmojiImage(data);
  if (problem) throw new EmojiError(problem);
  return data;
}

/** User-facing reply for a failed emoji create, by Discord API error code; null = unexpected. */
export function describeEmojiCreateError(code: unknown): string | null {
  switch (code) {
    case 30008: return 'This server is out of emoji slots. Remove one first.';
    case 30018: return 'This server is out of animated emoji slots. Remove one first.';
    case 50013: return "I don't have permission to add emoji here. Ask an admin to give me Create Expressions.";
    case 50045:
    case 50138: return "That image is too big for an emoji (Discord's limit is 256 KB).";
    case 50035: return 'Discord rejected that emoji (bad name or image). Names are 2–32 letters, numbers or underscores.';
    default: return null;
  }
}

export const EMOJI_USAGE = [
  '**Usage:** `!emoji add :name:` with an image. The key you type becomes the emoji\'s name.',
  '• Attach a PNG/JPEG/GIF/WebP (up to 256 KB): `!emoji add :bluefire:` + image',
  '• Or reply to a message with an image (or a custom emoji): `!emoji add :bluefire:`',
  '• Or pick the emoji itself from the emoji picker (Nitro: from any server) to copy it under that name.',
  'Names: 2–32 letters, numbers or underscores.',
].join('\n');

// --- The whole flow ---

export interface ImageAttachment { url: string; size: number; contentType: string | null }

export interface EmojiAddRequest {
  /** Words after `!emoji`, e.g. `['add', ':bluefire:']`. */
  args: string[];
  /** Files attached to the command message. */
  attachments: ImageAttachment[];
  /** The replied-to message, or null when the command isn't a reply (or it was deleted). */
  fetchReferenced: () => Promise<{ content: string; attachments: ImageAttachment[] } | null>;
}

export interface ExistingEmoji { id: string; name: string | null; animated: boolean | null; toString(): string }

export interface EmojiGuild {
  premiumTier: number;
  features: readonly string[];
  /** This server's emoji, read fresh (Tusky gets no emoji update events). */
  fetchEmojis: () => Promise<ExistingEmoji[]>;
  createEmoji: (image: Buffer, name: string) => Promise<{ id: string; toString(): string }>;
}

interface ImageSource {
  url: string;
  /** Known for emoji sources: the slot pool to check. Unknown for uploaded images. */
  animated?: boolean;
  size?: number;
}

const isImage = (a: ImageAttachment) => !a.contentType || a.contentType.startsWith('image/');
const emojiSource = (e: { id: string; animated: boolean }): ImageSource =>
  ({ url: emojiCdnUrl(e.id, e.animated), animated: e.animated });

export type EmojiAddResult = { ok: true; reply: string; emojiId: string; name: string } | { ok: false; reply: string };

/**
 * Runs `!emoji add <key>` against a guild. Returns the reply to post. Unexpected errors from
 * `createEmoji` (no known Discord error code) are rethrown for the command's generic handler.
 */
export async function addEmojiFromRequest(req: EmojiAddRequest, guild: EmojiGuild, fetchImpl: typeof fetch = fetch): Promise<EmojiAddResult> {
  const fail = (reply: string): EmojiAddResult => ({ ok: false, reply });

  if (req.args[0]?.toLowerCase() !== 'add' || req.args.length !== 2) return fail(EMOJI_USAGE);
  const key = parseEmojiKey(req.args[1]);
  const name = key.name;
  const nameProblem = validateEmojiName(name);
  if (nameProblem) return fail(nameProblem);

  // The image, explicitly supplied: attachment → replied-to message → the picked emoji itself.
  // Never a lookup by name: the key is only the new name.
  let source: ImageSource | null = null;
  let emptyReply = false;
  const attached = req.attachments[0];
  if (attached) {
    if (!isImage(attached)) return fail("That attachment isn't an image. Attach a PNG, JPEG, GIF or WebP.");
    source = { url: attached.url, size: attached.size };
  } else {
    const ref = await req.fetchReferenced();
    const refImage = ref?.attachments.find(isImage);
    const refEmoji = ref ? firstCustomEmoji(ref.content) : null;
    if (refImage) source = { url: refImage.url, size: refImage.size };
    else if (refEmoji) source = emojiSource(refEmoji);
    else emptyReply = ref !== null;
  }
  if (!source && key.kind === 'custom') source = emojiSource(key);
  if (!source) return fail(emptyReply ? `The message you replied to has no image or custom emoji in it.\n${EMOJI_USAGE}` : EMOJI_USAGE);

  const existing = await guild.fetchEmojis();
  const clash = existing.find(e => e.name?.toLowerCase() === name.toLowerCase());
  if (clash) return fail(`There's already an emoji named \`:${clash.name}:\` here (${clash}). Use a different key, e.g. \`!emoji add :${name}2:\`.`);

  if (source.animated !== undefined) {
    const slots = checkEmojiSlots(existing, source.animated, emojiSlotLimit(guild.premiumTier, guild.features));
    if (slots) return fail(slots);
  }
  if (source.size !== undefined && source.size > MAX_EMOJI_BYTES) return fail(tooBig(source.size));

  let image: Buffer;
  try {
    image = await downloadEmojiImage(source.url, fetchImpl);
  } catch (error) {
    if (error instanceof EmojiError) return fail(error.message);
    throw error;
  }

  let created: { id: string; toString(): string };
  try {
    created = await guild.createEmoji(image, name);
  } catch (error) {
    const reason = describeEmojiCreateError((error as { code?: unknown })?.code);
    if (reason) return fail(reason);
    throw error;
  }
  return { ok: true, emojiId: created.id, name, reply: `Added ${created} as \`:${name}:\`.` };
}

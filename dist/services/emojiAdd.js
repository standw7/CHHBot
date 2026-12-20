"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.EMOJI_USAGE = exports.EmojiError = exports.EMOJI_ADD_PERMISSION = exports.sniffImageType = exports.MAX_EMOJI_BYTES = void 0;
exports.canAddEmoji = canAddEmoji;
exports.parseEmojiKey = parseEmojiKey;
exports.firstCustomEmoji = firstCustomEmoji;
exports.validateEmojiName = validateEmojiName;
exports.emojiCdnUrl = emojiCdnUrl;
exports.emojiSlotLimit = emojiSlotLimit;
exports.checkEmojiSlots = checkEmojiSlots;
exports.isAllowedImageUrl = isAllowedImageUrl;
exports.declaredLength = declaredLength;
exports.downloadSourceImage = downloadSourceImage;
exports.describeEmojiCreateError = describeEmojiCreateError;
exports.addEmojiFromRequest = addEmojiFromRequest;
const discord_js_1 = require("discord.js");
const emojiImage_js_1 = require("./emojiImage.js");
Object.defineProperty(exports, "MAX_EMOJI_BYTES", { enumerable: true, get: function () { return emojiImage_js_1.MAX_EMOJI_BYTES; } });
Object.defineProperty(exports, "sniffImageType", { enumerable: true, get: function () { return emojiImage_js_1.sniffImageType; } });
/**
 * Who may add emoji (members, and Tusky itself): Create Expressions, the permission Discord's
 * Create Guild Emoji endpoint requires. Manage Expressions only edits/deletes existing emoji, so
 * it isn't enough, and Tusky shouldn't let a member add what Discord wouldn't let them add.
 * Also the slash command's default_member_permissions: Discord shows a command only to members
 * holding *every* bit in that set (Administrators always see it), so it's one bit, not an OR.
 */
exports.EMOJI_ADD_PERMISSION = discord_js_1.PermissionFlagsBits.CreateGuildExpressions;
/** `has()` counts Administrator as every permission (discord.js PermissionsBitField). */
function canAddEmoji(permissions) {
    return !!permissions && permissions.has(exports.EMOJI_ADD_PERMISSION);
}
/**
 * `<:bluefire:123>` / `<a:bluefire:123>` (what Discord sends when a custom emoji is picked)
 * → custom; anything else → name, with one pair of surrounding colons dropped (`:bluefire:`).
 * The name isn't checked here; see `validateEmojiName`.
 */
function parseEmojiKey(raw) {
    const s = raw.trim();
    const custom = s.match(/^<(a?):(\w{1,32}):(\d{17,20})>$/);
    if (custom)
        return { kind: 'custom', animated: custom[1] === 'a', name: custom[2], id: custom[3] };
    return { kind: 'name', name: s.replace(/^:/, '').replace(/:$/, '') };
}
/** First custom emoji in a message's text. */
function firstCustomEmoji(content) {
    const m = content.match(/<(a?):(\w{1,32}):(\d{17,20})>/);
    return m ? { kind: 'custom', animated: m[1] === 'a', name: m[2], id: m[3] } : null;
}
/** Null if Discord would accept the name (2–32 letters, numbers, underscores), else a reason. */
function validateEmojiName(name) {
    if (!/^\w+$/.test(name)) {
        return `\`${name.slice(0, 40)}\` can't be an emoji name: use only letters, numbers and underscores (e.g. \`:bluefire:\`).`;
    }
    if (name.length < 2 || name.length > 32)
        return `Emoji names must be 2–32 characters (\`${name.slice(0, 40)}\` is ${name.length}).`;
    return null;
}
function emojiCdnUrl(id, animated) {
    return `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'png'}`;
}
/** Emoji slots per kind (static and animated are counted separately). */
function emojiSlotLimit(premiumTier, features = []) {
    const byTier = [50, 100, 150, 250][Math.max(0, Math.min(3, premiumTier))];
    return features.includes('MORE_EMOJI') ? Math.max(byTier, 200) : byTier;
}
/** Null if there's room for one more emoji of this kind, otherwise a user-facing reason. */
function checkEmojiSlots(existing, animated, limit) {
    const used = existing.filter(e => Boolean(e.animated) === animated).length;
    if (used < limit)
        return null;
    return `This server is out of ${animated ? 'animated' : 'static'} emoji slots (${used}/${limit}). Remove one first.`;
}
const kib = (n) => `${Math.ceil(n / 1024)} KB`;
const MB = 1024 * 1024;
const tooBigToShrink = (n) => `That image is too big to use (${(n / MB).toFixed(1)} MB; I can shrink images up to ${emojiImage_js_1.LIMITS.maxInputBytes / MB} MB).`;
/** Tusky only downloads from Discord's own file hosts (attachments and emoji). */
const IMAGE_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
function isAllowedImageUrl(url) {
    try {
        const u = new URL(url);
        return u.protocol === 'https:' && IMAGE_HOSTS.has(u.hostname);
    }
    catch {
        return false;
    }
}
class EmojiError extends Error {
}
exports.EmojiError = EmojiError;
/**
 * Content-Length, checked: 'malformed' unless absent or one plain whole number. `encoded` is true
 * when the body is compressed (Content-Encoding other than identity): the number then counts
 * encoded bytes, so it's still checked against the cap but never compared with the decoded size.
 * A number over the cap is returned as-is for the caller to refuse; nothing is allocated here.
 */
function declaredLength(headers) {
    const encoding = headers.get('content-encoding');
    const encoded = !!encoding && encoding.trim().toLowerCase() !== 'identity';
    const raw = headers.get('content-length');
    if (raw === null)
        return { value: null, encoded };
    if (!/^\d{1,15}$/.test(raw.trim()))
        return 'malformed';
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) ? { value: n, encoded } : 'malformed';
}
/**
 * Downloads a source image from Discord, reading at most `maxBytes` (the body is streamed and
 * the download stops as soon as it goes over). Throws EmojiError with a user-facing message.
 */
async function downloadSourceImage(url, fetchImpl = fetch, maxBytes = emojiImage_js_1.LIMITS.maxInputBytes) {
    if (!isAllowedImageUrl(url))
        throw new EmojiError('I can only use images uploaded to Discord.');
    let res;
    try {
        res = await fetchImpl(url, { headers: { 'User-Agent': 'Tusky-Discord-Bot/1.0' }, signal: AbortSignal.timeout(20_000) });
    }
    catch {
        throw new EmojiError("Couldn't download that image (timed out or unreachable). Try again in a bit.");
    }
    if (res.url && !isAllowedImageUrl(res.url)) {
        await res.body?.cancel().catch(() => undefined);
        throw new EmojiError('I can only use images uploaded to Discord.');
    }
    if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new EmojiError(res.status === 404
            ? "That image doesn't exist anymore (the message or emoji may have been deleted)."
            : `Couldn't download that image (HTTP ${res.status}).`);
    }
    // The length Discord declares, checked before anything is allocated: malformed or over the cap
    // → refused (compressed or not). An exact plain length sizes the buffer and must match; no
    // length, or a compressed body, gets one fixed buffer of the cap. Never more than maxBytes of
    // (decoded) data is read or held.
    const declared = declaredLength(res.headers);
    if (declared === 'malformed') {
        await res.body?.cancel().catch(() => undefined);
        throw new EmojiError("Couldn't download that image (Discord sent a bad file size). Try again in a bit.");
    }
    if (declared.value !== null && declared.value > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        throw new EmojiError(tooBigToShrink(declared.value));
    }
    const length = declared.encoded ? null : declared.value;
    const capacity = length ?? maxBytes;
    const buffer = Buffer.allocUnsafe(capacity);
    let total = 0;
    if (res.body) {
        const reader = res.body.getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                if (total + value.length > capacity) {
                    await reader.cancel().catch(() => undefined);
                    throw new EmojiError(length === null ? tooBigToShrink(total + value.length) : "Couldn't download that image (it was bigger than Discord said). Try again in a bit.");
                }
                buffer.set(value, total);
                total += value.length;
            }
        }
        catch (error) {
            if (error instanceof EmojiError)
                throw error;
            throw new EmojiError("Couldn't download that image (the connection dropped). Try again in a bit.");
        }
    }
    if (length !== null && total !== length)
        throw new EmojiError("Couldn't download that image (it arrived incomplete). Try again in a bit.");
    const data = buffer.subarray(0, total);
    if (!(0, emojiImage_js_1.sniffImageType)(data))
        throw new EmojiError("That isn't a PNG, JPEG, GIF, WebP or AVIF image.");
    return data;
}
/** User-facing reply for a failed emoji create, by Discord API error code; null = unexpected. */
function describeEmojiCreateError(code) {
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
exports.EMOJI_USAGE = [
    '**Usage:** `!emoji add :name:` with an image. The key you type becomes the emoji\'s name.',
    '• Attach a PNG/JPEG/GIF/WebP/AVIF: `!emoji add :bluefire:` + image (bigger than 256 KB? I shrink it to 128 px)',
    '• Or reply to a message with an image (or a custom emoji): `!emoji add :bluefire:`',
    '• Or pick the emoji itself from the emoji picker (Nitro: from any server) to copy it under that name.',
    'Names: 2–32 letters, numbers or underscores.',
].join('\n');
const isImage = (a) => !a.contentType || a.contentType.startsWith('image/');
const emojiSource = (e) => ({ url: emojiCdnUrl(e.id, e.animated), animated: e.animated });
/**
 * Runs `!emoji add <key>` against a guild. Returns the reply to post. Unexpected errors from
 * `createEmoji` (no known Discord error code) are rethrown for the command's generic handler.
 */
async function addEmojiFromRequest(req, guild, fetchImpl = fetch, convert = data => (0, emojiImage_js_1.convertForEmoji)(data)) {
    const fail = (reply) => ({ ok: false, reply });
    if (req.args[0]?.toLowerCase() !== 'add' || req.args.length !== 2)
        return fail(exports.EMOJI_USAGE);
    const key = parseEmojiKey(req.args[1]);
    const name = key.name;
    const nameProblem = validateEmojiName(name);
    if (nameProblem)
        return fail(nameProblem);
    // The image, explicitly supplied: attachment → replied-to message → the picked emoji itself.
    // Never a lookup by name: the key is only the new name.
    let source = null;
    let emptyReply = false;
    const attached = req.attachments[0];
    if (attached) {
        if (!isImage(attached))
            return fail("That attachment isn't an image. Attach a PNG, JPEG, GIF, WebP or AVIF.");
        source = { url: attached.url, size: attached.size };
    }
    else {
        const ref = await req.fetchReferenced();
        const refImage = ref?.attachments.find(isImage);
        const refEmoji = ref ? firstCustomEmoji(ref.content) : null;
        if (refImage)
            source = { url: refImage.url, size: refImage.size };
        else if (refEmoji)
            source = emojiSource(refEmoji);
        else
            emptyReply = ref !== null;
    }
    if (!source && key.kind === 'custom')
        source = emojiSource(key);
    if (!source)
        return fail(emptyReply ? `The message you replied to has no image or custom emoji in it.\n${exports.EMOJI_USAGE}` : exports.EMOJI_USAGE);
    const existing = await guild.fetchEmojis();
    const clash = existing.find(e => e.name?.toLowerCase() === name.toLowerCase());
    if (clash)
        return fail(`There's already an emoji named \`:${clash.name}:\` here (${clash}). Use a different key, e.g. \`!emoji add :${name}2:\`.`);
    if (source.animated !== undefined) {
        const slots = checkEmojiSlots(existing, source.animated, emojiSlotLimit(guild.premiumTier, guild.features));
        if (slots)
            return fail(slots);
    }
    if (source.size !== undefined && source.size > emojiImage_js_1.LIMITS.maxInputBytes)
        return fail(tooBigToShrink(source.size));
    // One image at a time, end to end: the slot is held from before the download until the
    // conversion worker has exited, on every path (see LIMITS.maxImageSlots)
    const release = (0, emojiImage_js_1.tryAcquireImageSlot)();
    if (!release)
        return fail(emojiImage_js_1.BUSY_REPLY);
    let image;
    let note = '';
    try {
        const data = await downloadSourceImage(source.url, fetchImpl);
        const type = (0, emojiImage_js_1.sniffImageType)(data);
        if (type === 'png' && (0, emojiImage_js_1.isAnimatedPng)(data))
            return fail(emojiImage_js_1.ANIMATED_PNG_REPLY);
        if ((0, emojiImage_js_1.usableAsIs)(data, type)) {
            image = data;
        }
        else {
            const converted = await convert(data);
            if (!converted.ok)
                return fail(converted.reply);
            const c = converted.image;
            if (c.frames > 1) {
                const slots = checkEmojiSlots(existing, true, emojiSlotLimit(guild.premiumTier, guild.features));
                if (slots)
                    return fail(slots);
            }
            image = c.data;
            const extras = [
                `${c.width}×${c.height}`,
                ...(c.frames > 1 ? [c.sourceFrames ? `${c.frames} of ${c.sourceFrames} frames` : `${c.frames} frames`] : []),
                ...(c.colours ? [`${c.colours} colours`] : []),
            ];
            note = ` (shrunk from ${kib(data.length)} to ${kib(c.data.length)}: ${extras.join(', ')})`;
        }
    }
    catch (error) {
        if (error instanceof EmojiError)
            return fail(error.message);
        throw error;
    }
    finally {
        release();
    }
    let created;
    try {
        created = await guild.createEmoji(image, name);
    }
    catch (error) {
        const reason = describeEmojiCreateError(error?.code);
        if (reason)
            return fail(reason);
        throw error;
    }
    return { ok: true, emojiId: created.id, name, reply: `Added ${created} as \`:${name}:\`${note}.` };
}
//# sourceMappingURL=emojiAdd.js.map
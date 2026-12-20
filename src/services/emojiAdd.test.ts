import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import {
  EMOJI_ADD_PERMISSION,
  EMOJI_USAGE,
  MAX_EMOJI_BYTES,
  addEmojiFromRequest,
  canAddEmoji,
  checkEmojiSlots,
  describeEmojiCreateError,
  emojiSlotLimit,
  parseEmojiKey,
  sniffImageType,
  declaredLength,
  downloadSourceImage,
  isAllowedImageUrl,
  validateEmojiName,
  type EmojiAddRequest,
  type EmojiGuild,
  type ExistingEmoji,
  type ImageAttachment,
} from './emojiAdd.js';
import { LIMITS, tryAcquireImageSlot, type ConversionResult } from './emojiImage.js';
import { prefixSlashCommands } from '../bot/commands/prefixCommands.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64, 2)]);
const ID = '123456789012345678';

// --- Permissions ---

describe('who may add emoji', () => {
  const perms = (...bits: bigint[]) => new PermissionsBitField(bits);

  test('Create Expressions (or Administrator) is required; Manage Expressions alone is not', () => {
    assert.equal(canAddEmoji(perms(PermissionFlagsBits.CreateGuildExpressions)), true);
    assert.equal(canAddEmoji(perms(PermissionFlagsBits.CreateGuildExpressions, PermissionFlagsBits.ManageGuildExpressions)), true);
    assert.equal(canAddEmoji(perms(PermissionFlagsBits.Administrator)), true);
    assert.equal(canAddEmoji(perms(PermissionFlagsBits.ManageGuildExpressions)), false);
    assert.equal(canAddEmoji(perms(PermissionFlagsBits.ManageGuild)), false);
    assert.equal(canAddEmoji(perms()), false);
    assert.equal(canAddEmoji(null), false);
  });

  // Discord shows a command when the member holds every bit of default_member_permissions
  // (Administrators always). Same rule here, against the real /emoji definition.
  const json = prefixSlashCommands.find(c => c.data.name === 'emoji')!.data.toJSON() as { default_member_permissions: string };
  const required = BigInt(json.default_member_permissions);
  const discordShows = (...bits: bigint[]) => {
    const member = bits.reduce((a, b) => a | b, 0n);
    return (member & PermissionFlagsBits.Administrator) !== 0n || (member & required) === required;
  };

  test('/emoji is gated on exactly the Create Expressions bit (one bit, so all-vs-any cannot matter)', () => {
    assert.equal(required, EMOJI_ADD_PERMISSION);
    assert.equal(required, PermissionFlagsBits.CreateGuildExpressions);
    assert.equal(required & (required - 1n), 0n, 'a single permission bit');
  });

  test('/emoji visibility matches the runtime check', () => {
    const cases: bigint[][] = [
      [PermissionFlagsBits.CreateGuildExpressions],
      [PermissionFlagsBits.ManageGuildExpressions],
      [PermissionFlagsBits.CreateGuildExpressions, PermissionFlagsBits.ManageGuildExpressions],
      [PermissionFlagsBits.Administrator],
      [PermissionFlagsBits.ManageGuild],
      [],
    ];
    for (const bits of cases) {
      assert.equal(discordShows(...bits), canAddEmoji(perms(...bits)), `bits ${bits.join('|') || 'none'}`);
    }
    assert.equal(discordShows(PermissionFlagsBits.CreateGuildExpressions), true, 'Create-only members see it');
  });
});

// --- Pure helpers ---

describe('parseEmojiKey', () => {
  test('colons are dropped; the rest is the name', () => {
    assert.deepEqual(parseEmojiKey(':bluefire:'), { kind: 'name', name: 'bluefire' });
    assert.deepEqual(parseEmojiKey('bluefire'), { kind: 'name', name: 'bluefire' });
    assert.deepEqual(parseEmojiKey(' :Blue_Fire2: '), { kind: 'name', name: 'Blue_Fire2' });
  });

  test('a picked custom emoji keeps its id', () => {
    assert.deepEqual(parseEmojiKey(`<:bluefire:${ID}>`), { kind: 'custom', name: 'bluefire', id: ID, animated: false });
    assert.deepEqual(parseEmojiKey(`<a:bluefire:${ID}>`), { kind: 'custom', name: 'bluefire', id: ID, animated: true });
  });
});

describe('validateEmojiName', () => {
  test("accepts Discord's 2–32 letters, numbers and underscores", () => {
    for (const ok of ['bluefire', 'ab', 'Blue_Fire_2', 'x'.repeat(32)]) assert.equal(validateEmojiName(ok), null, ok);
  });

  test('rejects too short, too long, and other characters', () => {
    for (const bad of ['', 'a', 'x'.repeat(33), 'blue-fire', 'blue fire', '🔥', 'blué']) {
      assert.ok(validateEmojiName(bad), `${bad} should be rejected`);
    }
  });
});

describe('images and slots', () => {
  test('sniffs PNG, JPEG, GIF, WebP; rejects other bytes', () => {
    assert.equal(sniffImageType(PNG), 'png');
    assert.equal(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpeg');
    assert.equal(sniffImageType(GIF), 'gif');
    assert.equal(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'webp');
    assert.equal(sniffImageType(Buffer.from('<html>nope</html>')), null);
  });


  test('slot limits by boost tier, static and animated counted apart', () => {
    assert.deepEqual([0, 1, 2, 3].map(t => emojiSlotLimit(t)), [50, 100, 150, 250]);
    assert.equal(emojiSlotLimit(0, ['MORE_EMOJI']), 200);
    const existing = [{ animated: false }, { animated: false }, { animated: true }];
    assert.match(checkEmojiSlots(existing, false, 2)!, /static emoji slots \(2\/2\)/);
    assert.equal(checkEmojiSlots(existing, true, 2), null);
  });

  test('Discord error codes become plain replies; unknown codes do not', () => {
    assert.match(describeEmojiCreateError(30008)!, /out of emoji slots/);
    assert.match(describeEmojiCreateError(50013)!, /Create Expressions/);
    assert.equal(describeEmojiCreateError(99999), null);
  });
});

// --- The whole flow, against a fake guild and fake downloads ---

interface Fixture {
  args?: string[];
  attachments?: ImageAttachment[];
  referenced?: { content: string; attachments: ImageAttachment[] } | null;
  existing?: ExistingEmoji[];
  premiumTier?: number;
  files?: Record<string, { status?: number; body?: Buffer; type?: string; headers?: Record<string, string> }>;
  createError?: unknown;
  /** Stand-in for the capped converter (emojiImage.test.ts runs the real one). */
  convert?: (data: Buffer) => Promise<ConversionResult>;
}

function run(f: Fixture) {
  const fetched: string[] = [];
  const created: Array<{ image: Buffer; name: string }> = [];
  const converted: Buffer[] = [];
  let emojiReads = 0;
  const fakeFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    fetched.push(u);
    const file = f.files?.[u];
    if (!file) return new Response('missing', { status: 404 });
    return new Response(file.body ?? PNG, { status: file.status ?? 200, headers: { 'content-type': file.type ?? 'image/png', ...file.headers } });
  }) as typeof fetch;
  const req: EmojiAddRequest = {
    args: f.args ?? ['add', ':bluefire:'],
    attachments: f.attachments ?? [],
    fetchReferenced: async () => f.referenced ?? null,
  };
  const guild: EmojiGuild = {
    premiumTier: f.premiumTier ?? 0,
    features: [],
    fetchEmojis: async () => { emojiReads++; return f.existing ?? []; },
    createEmoji: async (image, name) => {
      if (f.createError) throw f.createError;
      created.push({ image, name });
      return { id: '999', toString: () => `<:${name}:999>` };
    },
  };
  const convert = async (data: Buffer): Promise<ConversionResult> => {
    converted.push(data);
    if (f.convert) return f.convert(data);
    return { ok: false, reply: 'UNEXPECTED CONVERSION' };
  };
  return addEmojiFromRequest(req, guild, fakeFetch, convert).then(result => ({ result, fetched, created, converted, emojiReads: () => emojiReads }));
}

const upload = (url: string, size = PNG.length, contentType: string | null = 'image/png'): ImageAttachment => ({ url, size, contentType });
const emoji = (id: string, name: string, animated = false): ExistingEmoji => ({ id, name, animated, toString: () => `<:${name}:${id}>` });
const UP = 'https://cdn.discordapp.com/attachments/1/2/blue.png';
const REF = 'https://cdn.discordapp.com/attachments/1/3/other.png';

describe('!emoji add <key>: the key names the new emoji', () => {
  test('attached image → emoji named after the key (colons dropped), with those exact bytes', async () => {
    const { result, fetched, created } = await run({ attachments: [upload(UP)], files: { [UP]: { body: PNG } } });
    assert.deepEqual(fetched, [UP]);
    assert.equal(created.length, 1);
    assert.equal(created[0].name, 'bluefire');
    assert.ok(created[0].image.equals(PNG));
    assert.deepEqual(result, { ok: true, emojiId: '999', name: 'bluefire', reply: 'Added <:bluefire:999> as `:bluefire:`.' });
  });

  test('replied-to image → emoji named after the key', async () => {
    const { result, fetched, created } = await run({
      args: ['add', 'bluefire'],
      referenced: { content: 'look at this', attachments: [upload(REF, PNG.length, 'image/png')] },
      files: { [REF]: { body: GIF, type: 'image/gif' } },
    });
    assert.deepEqual(fetched, [REF]);
    assert.deepEqual(created.map(c => c.name), ['bluefire']);
    assert.ok(created[0].image.equals(GIF));
    assert.equal(result.ok, true);
  });

  test('replied-to custom emoji → copied under the key, not its own name', async () => {
    const cdn = `https://cdn.discordapp.com/emojis/${ID}.gif`;
    const { created, fetched } = await run({
      args: ['add', ':bluefire:'],
      referenced: { content: `so hot <a:flame_v2:${ID}>`, attachments: [] },
      files: { [cdn]: { body: GIF, type: 'image/gif' } },
    });
    assert.deepEqual(fetched, [cdn]);
    assert.deepEqual(created.map(c => c.name), ['bluefire']);
  });

  test('the attachment wins over the reply and over a picked emoji; the key still names it', async () => {
    const { created, fetched } = await run({
      args: ['add', `<:bluefire:${ID}>`],
      attachments: [upload(UP)],
      referenced: { content: '', attachments: [upload(REF)] },
      files: { [UP]: {} },
    });
    assert.deepEqual(fetched, [UP]);
    assert.deepEqual(created.map(c => c.name), ['bluefire']);
  });

  test('no attachment or reply: an explicitly picked custom emoji is copied under its name', async () => {
    const picked = `https://cdn.discordapp.com/emojis/${ID}.png`;
    const { result, fetched, created } = await run({ args: ['add', `<:bluefire:${ID}>`], files: { [picked]: {} } });
    assert.deepEqual(fetched, [picked]);
    assert.deepEqual(created.map(c => c.name), ['bluefire']);
    assert.equal(result.reply, 'Added <:bluefire:999> as `:bluefire:`.');
  });

  test('a plain key with no supplied image shows usage: no lookup, download, or create', async () => {
    for (const key of [':bluefire:', 'bluefire']) {
      // Even if an emoji with that name exists somewhere, a name alone is never a source
      const { result, fetched, created, emojiReads } = await run({ args: ['add', key], files: { [`https://cdn.discordapp.com/emojis/${ID}.png`]: {} } });
      assert.deepEqual(result, { ok: false, reply: EMOJI_USAGE }, key);
      assert.deepEqual(fetched, [], key);
      assert.deepEqual(created, [], key);
      assert.equal(emojiReads(), 0, key);
    }
  });

  test('invalid names are refused before anything is downloaded or created', async () => {
    for (const key of [':a:', ':blue-fire:', `:${'x'.repeat(33)}:`, '🔥']) {
      const { result, fetched, created } = await run({ args: ['add', key], attachments: [upload(UP)], files: { [UP]: {} } });
      assert.equal(result.ok, false, key);
      assert.deepEqual(fetched, [], key);
      assert.deepEqual(created, [], key);
    }
  });

  test('wrong shape shows usage', async () => {
    for (const args of [[], ['add'], ['remove', ':bluefire:'], ['add', 'blue', 'fire']]) {
      const { result, created } = await run({ args, attachments: [upload(UP)] });
      assert.deepEqual(result, { ok: false, reply: EMOJI_USAGE }, args.join(' '));
      assert.deepEqual(created, []);
    }
  });

  test('a name already used here (any case) is refused', async () => {
    const { result, created } = await run({ attachments: [upload(UP)], existing: [emoji('5', 'BlueFire')], files: { [UP]: {} } });
    assert.equal(result.ok, false);
    assert.match(result.reply, /already an emoji named `:BlueFire:`/);
    assert.deepEqual(created, []);
  });

  test('a reply with no image or custom emoji: says so, then usage', async () => {
    const { result, fetched, created } = await run({ referenced: { content: 'just text :bluefire:', attachments: [] } });
    assert.deepEqual(result, { ok: false, reply: `The message you replied to has no image or custom emoji in it.\n${EMOJI_USAGE}` });
    assert.deepEqual(fetched, []);
    assert.deepEqual(created, []);
  });

  test('a reply with nothing usable still takes an explicitly picked emoji key', async () => {
    const picked = `https://cdn.discordapp.com/emojis/${ID}.gif`;
    const { created, fetched } = await run({
      args: ['add', `<a:bluefire:${ID}>`],
      referenced: { content: 'just text', attachments: [] },
      files: { [picked]: { body: GIF, type: 'image/gif' } },
    });
    assert.deepEqual(fetched, [picked]);
    assert.deepEqual(created.map(c => c.name), ['bluefire']);
  });

  test('bad files: non-image attachment, oversized upload, non-image download, dead link', async () => {
    const notImage = await run({ attachments: [upload(UP, 10, 'application/pdf')] });
    assert.match(notImage.result.reply, /isn't an image/);
    assert.deepEqual(notImage.fetched, []);

    const huge = await run({ attachments: [upload(UP, LIMITS.maxInputBytes + 1)] });
    assert.match(huge.result.reply, /too big to use \(10\.0 MB; I can shrink images up to 10 MB\)/);
    assert.deepEqual(huge.fetched, []);

    const html = await run({ attachments: [upload(UP, 20, null)], files: { [UP]: { body: Buffer.from('<html></html>'), type: 'text/html' } } });
    assert.match(html.result.reply, /isn't a PNG, JPEG, GIF, WebP or AVIF/);
    assert.deepEqual(html.created, []);

    const gone = await run({ attachments: [upload(UP)] });
    assert.match(gone.result.reply, /doesn't exist anymore/);
  });

  test('full slots are refused for emoji copies before downloading', async () => {
    const existing = Array.from({ length: 50 }, (_, i) => emoji(String(i), `e${i}`, true));
    const cdn = `https://cdn.discordapp.com/emojis/${ID}.gif`;
    const { result, fetched } = await run({ args: ['add', `<a:bluefire:${ID}>`], existing, files: { [cdn]: {} } });
    assert.match(result.reply, /animated emoji slots \(50\/50\)/);
    assert.deepEqual(fetched, []);
  });

  test('Discord rejections become replies; unexpected errors propagate', async () => {
    const full = await run({ attachments: [upload(UP)], files: { [UP]: {} }, createError: Object.assign(new Error('Max'), { code: 30008 }) });
    assert.deepEqual(full.result, { ok: false, reply: 'This server is out of emoji slots. Remove one first.' });

    await assert.rejects(run({ attachments: [upload(UP)], files: { [UP]: {} }, createError: new Error('socket hang up') }), /socket hang up/);
  });
});

// --- Conversion hand-off, the one image slot, and the bounded download ---

const pngChunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
};
/** Structurally an animated PNG (acTL before IDAT); only ever sniffed, never decoded. */
const APNG = Buffer.concat([PNG.subarray(0, 8), pngChunk('IHDR', Buffer.alloc(13)), pngChunk('acTL', Buffer.alloc(8)), pngChunk('IDAT', Buffer.alloc(16)), pngChunk('IEND', Buffer.alloc(0))]);
const BIG_PNG = Buffer.concat([PNG, Buffer.alloc(300 * 1024, 7)]);
const SMALL_WEBP = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 '), Buffer.alloc(100)]);
const SHRUNK = Buffer.concat([PNG, Buffer.alloc(8000)]);
const shrunk = (over: Partial<{ frames: number; sourceFrames: number; colours: number; format: 'png' | 'gif' }> = {}): ConversionResult =>
  ({ ok: true, image: { data: SHRUNK, format: 'png', width: 128, height: 117, frames: 1, ...over } });

/** A promise you resolve later: holds a conversion (and so the slot) open. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

describe('!emoji add: images that need converting', () => {
  test('oversized: converted, the key still names it, and the reply says what changed', async () => {
    const { result, created, converted } = await run({ attachments: [upload(UP, BIG_PNG.length)], files: { [UP]: { body: BIG_PNG } }, convert: async () => shrunk() });
    assert.equal(converted.length, 1);
    assert.ok(converted[0].equals(BIG_PNG), 'the downloaded bytes go to the converter');
    assert.equal(created.length, 1);
    assert.equal(created[0].name, 'bluefire');
    assert.ok(created[0].image.equals(SHRUNK), 'the converted image is what Discord gets');
    assert.equal(result.reply, 'Added <:bluefire:999> as `:bluefire:` (shrunk from 301 KB to 8 KB: 128×117).');
  });

  test('a replied-to oversized image takes the same path', async () => {
    const { created, converted } = await run({ referenced: { content: '', attachments: [upload(REF, BIG_PNG.length)] }, files: { [REF]: { body: BIG_PNG } }, convert: async () => shrunk() });
    assert.equal(converted.length, 1);
    assert.deepEqual(created.map(c => c.name), ['bluefire']);
  });

  test('small still PNG/JPEG/GIF go to Discord unchanged; small WebP is converted anyway', async () => {
    for (const body of [PNG, GIF, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])]) {
      const r = await run({ attachments: [upload(UP)], files: { [UP]: { body } } });
      assert.equal(r.converted.length, 0);
      assert.ok(r.created[0].image.equals(body));
    }
    const webp = await run({ attachments: [upload(UP)], files: { [UP]: { body: SMALL_WEBP } }, convert: async () => shrunk() });
    assert.equal(webp.converted.length, 1);
    assert.ok(webp.created[0].image.equals(SHRUNK));
  });

  test('an animated PNG is refused at any size (its animation would be lost)', async () => {
    const { result, converted, created } = await run({ attachments: [upload(UP)], files: { [UP]: { body: APNG } } });
    assert.match(result.reply, /Animated PNGs can't be used/);
    assert.deepEqual(converted, []);
    assert.deepEqual(created, []);
  });

  test('animation kept, reduced only as reported; full animated slots refuse it', async () => {
    const anim = await run({ attachments: [upload(UP, BIG_PNG.length)], files: { [UP]: { body: BIG_PNG } }, convert: async () => shrunk({ format: 'gif', frames: 200, sourceFrames: 400, colours: 64 }) });
    assert.match(anim.result.reply, /shrunk from 301 KB to 8 KB: 128×117, 200 of 400 frames, 64 colours\)/);

    const existing = Array.from({ length: 50 }, (_, i) => emoji(String(i), `e${i}`, true));
    const full = await run({ attachments: [upload(UP, BIG_PNG.length)], existing, files: { [UP]: { body: BIG_PNG } }, convert: async () => shrunk({ format: 'gif', frames: 10 }) });
    assert.match(full.result.reply, /animated emoji slots \(50\/50\)/);
    assert.deepEqual(full.created, []);
  });

  test('conversion failures are the reply; nothing is uploaded', async () => {
    const { result, created } = await run({ attachments: [upload(UP, BIG_PNG.length)], files: { [UP]: { body: BIG_PNG } }, convert: async () => ({ ok: false, reply: 'nope' }) });
    assert.deepEqual(result, { ok: false, reply: 'nope' });
    assert.deepEqual(created, []);
  });
});

describe('!emoji add: one image at a time, end to end', () => {
  const big = () => ({ attachments: [upload(UP, BIG_PNG.length)], files: { [UP]: { body: BIG_PNG } } });

  test('a second request while one is converting is "busy", before downloading anything', async () => {
    const hold = deferred<ConversionResult>();
    const first = run({ ...big(), convert: () => hold.promise });
    await new Promise(r => setTimeout(r, 20));
    const second = await run({ ...big(), args: ['add', ':other:'] });
    assert.match(second.result.reply, /busy/);
    assert.deepEqual(second.fetched, [], 'no download while busy');
    hold.resolve(shrunk());
    assert.equal((await first).result.ok, true);
    const third = await run({ ...big(), args: ['add', ':third:'], convert: async () => shrunk() });
    assert.equal(third.result.ok, true, 'slot free again afterwards');
  });

  test('the slot is released on every failure path', async () => {
    const slotIsFree = () => { const r = tryAcquireImageSlot(); r?.(); return r !== null; };
    const cases: Fixture[] = [
      { attachments: [upload(UP)] }, // 404
      { attachments: [upload(UP, 20, null)], files: { [UP]: { body: Buffer.from('<html>') } } }, // not an image
      { attachments: [upload(UP)], files: { [UP]: { body: APNG } } }, // refused format
      { ...big(), convert: async () => ({ ok: false, reply: 'no' }) }, // conversion refused
      { ...big(), convert: async () => shrunk(), createError: Object.assign(new Error('Max'), { code: 30008 }) }, // Discord refuses
      { attachments: [upload(UP)], files: { [UP]: { body: BIG_PNG, headers: { 'content-length': 'abc' } } } }, // malformed length
      { attachments: [upload(UP)], files: { [UP]: { body: BIG_PNG, headers: { 'content-length': String(BIG_PNG.length + 10) } } } }, // truncated
      { attachments: [upload(UP)], files: { [UP]: { body: BIG_PNG, headers: { 'content-length': '100' } } } }, // longer than declared
      { attachments: [upload(UP)], files: { [UP]: { body: BIG_PNG, headers: { 'content-length': String(LIMITS.maxInputBytes + 1) } } } }, // over the cap
    ];
    for (const c of cases) {
      await run(c);
      assert.ok(slotIsFree(), JSON.stringify(c.attachments));
    }
    await assert.rejects(run({ ...big(), convert: async () => { throw new Error('boom'); } }), /boom/);
    assert.ok(slotIsFree(), 'after a thrown error');
  });
});

describe('downloadSourceImage', () => {
  const url = 'https://cdn.discordapp.com/attachments/1/2/x.png';

  test('only Discord file hosts over https', async () => {
    assert.equal(isAllowedImageUrl(url), true);
    assert.equal(isAllowedImageUrl('https://media.discordapp.net/attachments/1/2/x.png'), true);
    for (const bad of ['http://cdn.discordapp.com/x.png', 'https://example.com/x.png', 'https://cdn.discordapp.com.evil.io/x.png', 'file:///etc/passwd', 'nonsense']) {
      assert.equal(isAllowedImageUrl(bad), false, bad);
    }
    let calls = 0;
    await assert.rejects(downloadSourceImage('https://example.com/x.png', (async () => { calls++; return new Response(PNG); }) as typeof fetch), /only use images uploaded to Discord/);
    assert.equal(calls, 0, 'never fetched');
  });

  test('a redirect away from Discord is refused', async () => {
    const res = new Response(PNG);
    Object.defineProperty(res, 'url', { value: 'https://example.com/x.png' });
    await assert.rejects(downloadSourceImage(url, (async () => res) as typeof fetch), /only use images uploaded to Discord/);
  });

  const h = (o: Record<string, string>) => new Headers(o);
  const respond = (body: BodyInit | null, headers: Record<string, string> = {}) => (async () => new Response(body, { headers })) as typeof fetch;

  test('declaredLength: one plain whole number, else absent or malformed', () => {
    assert.deepEqual(declaredLength(h({})), { value: null, encoded: false });
    assert.deepEqual(declaredLength(h({ 'content-length': '1234' })), { value: 1234, encoded: false });
    assert.deepEqual(declaredLength(h({ 'content-length': ' 1234 ' })), { value: 1234, encoded: false });
    assert.deepEqual(declaredLength(h({ 'content-length': '0' })), { value: 0, encoded: false });
    for (const bad of ['abc', '-5', '1.5', '1e6', '10, 10', '', '0x10', '9'.repeat(16)]) {
      assert.equal(declaredLength(h({ 'content-length': bad })), 'malformed', JSON.stringify(bad));
      assert.equal(declaredLength(h({ 'content-length': bad, 'content-encoding': 'gzip' })), 'malformed', `gzip ${JSON.stringify(bad)}`);
    }
    assert.deepEqual(declaredLength(h({ 'content-length': '10', 'content-encoding': 'gzip' })), { value: 10, encoded: true });
    assert.deepEqual(declaredLength(h({ 'content-encoding': 'br' })), { value: null, encoded: true });
    assert.deepEqual(declaredLength(h({ 'content-length': '10', 'content-encoding': 'identity' })), { value: 10, encoded: false });
  });

  test('compressed body: its length is still checked (syntax, cap), the decoded bytes have their own cap', async () => {
    await assert.rejects(downloadSourceImage(url, respond(BIG_PNG, { 'content-length': 'abc', 'content-encoding': 'gzip' })), /bad file size/);
    await assert.rejects(downloadSourceImage(url, respond(BIG_PNG, { 'content-length': String(11 * 1024 * 1024), 'content-encoding': 'gzip' })), /too big to use/);
    // A small encoded length with a bigger decoded body is fine (not compared)…
    const ok = await downloadSourceImage(url, respond(BIG_PNG, { 'content-length': '10', 'content-encoding': 'gzip' }));
    assert.ok(ok.equals(BIG_PNG));
    // …but decoded bytes past the cap are refused, whatever the encoded length said
    const chunk = 64 * 1024;
    let pulled = 0;
    const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(chunk)); } });
    await assert.rejects(downloadSourceImage(url, respond(endless, { 'content-length': '10', 'content-encoding': 'gzip' }), 1024 * 1024), /too big to use/);
    assert.ok(pulled * chunk <= 1024 * 1024 + 3 * chunk, `read ${pulled * chunk} decoded bytes for a 1 MB cap`);
  });

  test('a declared size over the cap is refused without reading the body', async () => {
    let pulled = 0;
    const body = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); } });
    await assert.rejects(downloadSourceImage(url, respond(body, { 'content-length': String(11 * 1024 * 1024) })), /too big to use/);
    assert.ok(pulled <= 1, `pulled ${pulled} chunks`);
  });

  test('a malformed declared size is refused without reading the body', async () => {
    for (const bad of ['abc', '-1', '1.5', '10, 10']) {
      let pulled = 0;
      const body = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); } });
      await assert.rejects(downloadSourceImage(url, respond(body, { 'content-length': bad })), /bad file size/, bad);
      assert.ok(pulled <= 1, `${bad}: pulled ${pulled}`);
    }
  });

  test('dishonest sizes: a longer body stops at the declared size, a shorter one is refused', async () => {
    let pulled = 0;
    const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(64 * 1024)); } });
    await assert.rejects(downloadSourceImage(url, respond(endless, { 'content-length': String(100 * 1024) })), /bigger than Discord said/);
    assert.ok(pulled <= 4, `pulled ${pulled} chunks for a 100 KB declared size`);

    await assert.rejects(downloadSourceImage(url, respond(BIG_PNG, { 'content-length': String(BIG_PNG.length + 1) })), /arrived incomplete/);
  });

  test('no declared size: an endless stream is cut off just past the cap', async () => {
    const chunk = 64 * 1024;
    let pulled = 0;
    const body = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(chunk)); } }); // endless
    await assert.rejects(downloadSourceImage(url, respond(body), 1024 * 1024), /too big to use/);
    assert.ok(pulled * chunk <= 1024 * 1024 + 3 * chunk, `read ${pulled * chunk} bytes for a 1 MB cap`);
  });

  test('a body within the cap comes back whole (with and without a declared size)', async () => {
    const declared = await downloadSourceImage(url, respond(BIG_PNG, { 'content-length': String(BIG_PNG.length) }));
    assert.ok(declared.equals(BIG_PNG));
    const unknown = await downloadSourceImage(url, respond(BIG_PNG));
    assert.ok(unknown.equals(BIG_PNG), 'no declared size: fixed capped buffer');

    const data = await downloadSourceImage(url, (async () => new Response(BIG_PNG)) as typeof fetch);
    assert.ok(data.equals(BIG_PNG));
  });
});

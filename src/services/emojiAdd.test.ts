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
  validateEmojiImage,
  validateEmojiName,
  type EmojiAddRequest,
  type EmojiGuild,
  type ExistingEmoji,
  type ImageAttachment,
} from './emojiAdd.js';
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

  test('256 KB cap', () => {
    assert.equal(validateEmojiImage(PNG), null);
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_EMOJI_BYTES)]);
    assert.match(validateEmojiImage(big)!, /too big/);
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
  files?: Record<string, { status?: number; body?: Buffer; type?: string }>;
  createError?: unknown;
}

function run(f: Fixture) {
  const fetched: string[] = [];
  const created: Array<{ image: Buffer; name: string }> = [];
  let emojiReads = 0;
  const fakeFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    fetched.push(u);
    const file = f.files?.[u];
    if (!file) return new Response('missing', { status: 404 });
    return new Response(file.body ?? PNG, { status: file.status ?? 200, headers: { 'content-type': file.type ?? 'image/png' } });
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
  return addEmojiFromRequest(req, guild, fakeFetch).then(result => ({ result, fetched, created, emojiReads: () => emojiReads }));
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

    const huge = await run({ attachments: [upload(UP, MAX_EMOJI_BYTES + 1)] });
    assert.match(huge.result.reply, /too big/);
    assert.deepEqual(huge.fetched, []);

    const html = await run({ attachments: [upload(UP, 20, null)], files: { [UP]: { body: Buffer.from('<html></html>'), type: 'text/html' } } });
    assert.match(html.result.reply, /isn't a PNG, JPEG, GIF or WebP/);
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

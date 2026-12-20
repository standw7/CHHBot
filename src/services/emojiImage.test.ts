/**
 * Runs the real conversion worker (under prlimit, launched exactly as in production except that
 * it loads TypeScript through tsx). Inputs are generated here with sharp.
 *
 * FUNCTIONAL_LIMITS loosens the memory cap so node can start: node ≥ 21 reserves several GB of
 * writable address space up front (more under tsx), which RLIMIT_DATA counts. These tests say
 * nothing about whether the production cap fits the VM — that takes a matching Node 20 / glibc
 * 2.35 environment (docs/plans/2026-12-20-emoji-image-conversion.md). The "fails closed" tests
 * use deliberately tiny caps, which fail on any node version.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import {
  ANIMATED_PNG_REPLY, LIMITS, MAX_EMOJI_BYTES, availableMemoryBytes, convertForEmoji, convertForEmojiWithLimits, isAnimatedPng,
  limitsMalformed, looserThanProduction, sniffImageType, usableAsIs, workerCommand, workerEnv, type Converted, type Limits,
} from './emojiImage.js';
import { limitsProblem } from './emojiWorker.js';

const GB = 1024 * 1024 * 1024;
const FUNCTIONAL_LIMITS = { ...LIMITS, workerMemoryBytes: 8 * GB, minAvailableBytes: 64 * 1024 * 1024 };
const linux = workerCommand() !== null;

// --- Inputs ---

/** Deterministic noise (doesn't compress, so files are big). */
function noise(n: number, seed = 1): Buffer {
  const b = Buffer.alloc(n);
  let x = seed >>> 0 || 1; // xorshift32: stays in 32-bit integer maths
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; b[i] = x & 255; }
  return b;
}

/** RGBA noise inside an ellipse; fully transparent outside it (corners). */
function ellipseRgba(w: number, h: number, seed = 1): Buffer {
  const px = noise(w * h * 4, seed);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = ((x - w / 2) / (w / 2)) ** 2 + ((y - h / 2) / (h / 2)) ** 2 <= 0.9;
      px[(y * w + x) * 4 + 3] = inside ? 255 : 0;
    }
  }
  return px;
}

const raw = (w: number, h: number, pages = 1) => ({ raw: { width: w, height: h * pages, channels: 4 as const, ...(pages > 1 ? { pageHeight: h } : {}) } });
/** Frame i's marker colour: 32-step levels, so palette rounding can't turn one into another. */
const markerColour = (i: number) => [16 + 32 * (i % 8), 16 + 32 * (Math.floor(i / 8) % 8), 16 + 32 * Math.floor(i / 64)];

/** Noisy transparent-cornered frames, each with a solid centre square in its own marker colour. */
function frames(w: number, h: number, n: number): Buffer {
  return Buffer.concat(Array.from({ length: n }, (_, i) => {
    const px = ellipseRgba(w, h, i + 1);
    const [r, g, b] = markerColour(i);
    for (let y = Math.floor(h * 0.3); y < Math.ceil(h * 0.7); y++) {
      for (let x = Math.floor(w * 0.3); x < Math.ceil(w * 0.7); x++) px.set([r, g, b, 255], (y * w + x) * 4);
    }
    return px;
  }));
}

/**
 * Decodes a converted animation and checks every frame against its source: in order, exactly
 * every `step`-th source frame (by marker colour), corners transparent, each kept frame's delay
 * the sum of the source delays it stands for (so the total is unchanged).
 */
async function assertFramesKept(gif: Buffer, sourceDelays: number[]): Promise<number> {
  const meta = await sharp(gif, { animated: true }).metadata();
  const pages = meta.pages ?? 1;
  const step = Math.ceil(sourceDelays.length / pages);
  assert.equal(pages, Math.ceil(sourceDelays.length / step), 'kept frame count matches a whole step');
  const { data, info } = await sharp(gif, { animated: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height / pages;
  const at = (page: number, x: number, y: number) => Array.from(data.subarray(((page * h + y) * w + x) * 4, ((page * h + y) * w + x) * 4 + 4));
  for (let p = 0; p < pages; p++) {
    const [r, g, b] = at(p, Math.floor(w / 2), Math.floor(h / 2));
    const want = markerColour(p * step);
    assert.ok(Math.max(Math.abs(r - want[0]), Math.abs(g - want[1]), Math.abs(b - want[2])) < 16,
      `frame ${p} shows [${r},${g},${b}], expected source frame ${p * step} [${want}]`);
    assert.equal(at(p, 0, 0)[3], 0, `frame ${p}: corner transparent`);
    assert.equal(at(p, Math.floor(w / 2), Math.floor(h / 2))[3], 255, `frame ${p}: centre opaque`);
  }
  const expectDelays = Array.from({ length: pages }, (_, p) => sourceDelays.slice(p * step, (p + 1) * step).reduce((a, b) => a + b, 0));
  assert.deepEqual(meta.delay, expectDelays, 'per-frame timing (dropped frames merged into the one before)');
  return step;
}

/** Alpha at the corner and centre of a decoded image. */
async function alphaCornerCentre(img: Buffer): Promise<[number, number]> {
  const { data, info } = await sharp(img).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => data[(y * info.width + x) * 4 + 3];
  return [at(0, 0), at(Math.floor(info.width / 2), Math.floor(info.height / 2))];
}

const convertTest = (input: Buffer, limits: Limits = FUNCTIONAL_LIMITS, launcher?: typeof workerCommand) =>
  convertForEmojiWithLimits(input, limits, { allowLooser: true, launcher });

async function convertOk(input: Buffer): Promise<Converted> {
  const r = await convertTest(input);
  assert.ok(r.ok, r.ok ? '' : r.reply);
  const img = r.image;
  assert.ok(img.data.length <= MAX_EMOJI_BYTES, `${img.data.length} bytes`);
  assert.equal(sniffImageType(img.data), img.format, 'output is a format Discord takes (PNG/GIF)');
  assert.ok(Math.max(img.width, img.height) <= 128);
  return img;
}

async function convertFail(input: Buffer, limits: Limits = FUNCTIONAL_LIMITS, launcher?: typeof workerCommand): Promise<string> {
  const r = await convertTest(input, limits, launcher);
  assert.equal(r.ok, false);
  return r.ok ? '' : r.reply;
}

// --- Pure checks ---

describe('what goes to Discord unchanged', () => {
  const small = (b: Buffer) => b.subarray(0, 1000);
  test('only still PNG, JPEG and GIF within 256 KB', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#0000' } }).png().toBuffer();
    const webp = await sharp(png).webp().toBuffer();
    const avif = await sharp(png).avif().toBuffer();
    assert.equal(usableAsIs(png, 'png'), true);
    assert.equal(usableAsIs(Buffer.concat([png, Buffer.alloc(MAX_EMOJI_BYTES)]), 'png'), false, 'over 256 KB');
    assert.equal(usableAsIs(webp, 'webp'), false, 'WebP is always converted');
    assert.equal(sniffImageType(avif), 'avif');
    assert.equal(usableAsIs(avif, 'avif'), false, 'AVIF is always converted');
    assert.equal(sniffImageType(small(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))), null, 'SVG is never even sniffed as an image');
  });
});

describe('limitsProblem (the worker refuses to run without its caps)', () => {
  const L = { workerMemoryBytes: 224 * 1024 * 1024, workerCpuSeconds: 15 };
  const limits = (data: string, cpu = '15 20', fsize = '0 0', core = '1 1') =>
    `Limit                     Soft Limit           Hard Limit           Units\nMax cpu time              ${cpu.replace(' ', '                   ')} seconds\nMax file size             ${fsize.replace(' ', '                    ')} bytes\nMax data size             ${data}                bytes\nMax core file size        ${core.replace(' ', '                    ')} bytes\n`;
  test('accepts the caps as launched', () => {
    assert.equal(limitsProblem(limits(`${L.workerMemoryBytes} ${L.workerMemoryBytes}`), L, 19), null);
  });
  test('refuses anything looser', () => {
    assert.match(limitsProblem(limits('unlimited unlimited'), L, 19)!, /data/);
    assert.match(limitsProblem(limits(`${L.workerMemoryBytes} ${L.workerMemoryBytes}`, 'unlimited unlimited'), L, 19)!, /cpu/);
    assert.match(limitsProblem(limits(`${L.workerMemoryBytes} ${L.workerMemoryBytes}`, '15 20', 'unlimited unlimited'), L, 19)!, /fsize/);
    assert.match(limitsProblem(limits(`${L.workerMemoryBytes} ${L.workerMemoryBytes}`, '15 20', '0 0', 'unlimited unlimited'), L, 19)!, /core/);
    assert.match(limitsProblem(limits(`${L.workerMemoryBytes} ${L.workerMemoryBytes}`), L, 0)!, /nice/);
  });
  test('reads MemAvailable', () => {
    assert.equal(availableMemoryBytes('MemTotal: 979616 kB\nMemAvailable:     350092 kB\n'), 350092 * 1024);
    assert.equal(availableMemoryBytes('nothing here'), null);
  });
});

// --- The real worker ---

describe('conversion (real worker)', { skip: !linux && 'needs Linux and prlimit' }, () => {
  test("Taylor's case: a 1312×1199 transparent PNG over 256 KB → 128×117 PNG, alpha kept", async () => {
    const input = await sharp(ellipseRgba(1312, 1199), raw(1312, 1199)).png().toBuffer();
    assert.ok(input.length > MAX_EMOJI_BYTES);
    const img = await convertOk(input);
    assert.deepEqual([img.format, img.width, img.height, img.frames], ['png', 128, 117, 1]);
    const meta = await sharp(img.data).metadata();
    assert.equal(meta.hasAlpha, true);
    assert.deepEqual(await alphaCornerCentre(img.data), [0, 255], 'transparent corner, opaque centre');
  });

  test('JPEG with an EXIF rotation comes out upright (aspect ratio kept)', async () => {
    const input = await sharp(noise(1600 * 800 * 3), { raw: { width: 1600, height: 800, channels: 3 } })
      .jpeg({ quality: 95 }).withMetadata({ orientation: 6 }).toBuffer();
    assert.ok(input.length > MAX_EMOJI_BYTES);
    const img = await convertOk(input);
    assert.deepEqual([img.format, img.width, img.height], ['png', 64, 128]);
  });

  test('WebP: small still (transparent) → PNG; animated → GIF with every frame', async () => {
    const still = await sharp(ellipseRgba(64, 48), raw(64, 48)).webp({ lossless: true }).toBuffer();
    assert.ok(still.length <= MAX_EMOJI_BYTES);
    const s = await convertOk(still);
    assert.deepEqual([s.format, s.width, s.height, s.frames], ['png', 64, 48, 1]);
    assert.deepEqual(await alphaCornerCentre(s.data), [0, 255]);

    const delays = [100, 40, 250, 60, 80, 120];
    const anim = await sharp(frames(48, 48, 6), raw(48, 48, 6)).webp({ lossless: true, loop: 0, delay: delays }).toBuffer();
    const a = await convertOk(anim); // full size, every frame: encoded straight from the decoded stack
    assert.equal(await assertFramesKept(a.data, delays), 1);
    assert.equal(a.format, 'gif');
    assert.equal(a.frames, 6);
    assert.equal(a.sourceFrames, undefined, 'no frames dropped');
    assert.equal((await sharp(a.data, { animated: true }).metadata()).pages, 6);
  });

  test('oversized animated GIF → animated GIF ≤256 KB, total duration kept', async () => {
    const n = 24;
    const delays = Array.from({ length: n }, (_, i) => 40 + (i % 3) * 20);
    const input = await sharp(frames(240, 180, n), raw(240, 180, n)).gif({ loop: 0, delay: delays }).toBuffer();
    assert.ok(input.length > MAX_EMOJI_BYTES, `${input.length}`);
    const img = await convertOk(input);
    assert.equal(img.format, 'gif');
    assert.ok(img.frames > 1, 'still animated');
    assert.equal((await sharp(img.data, { animated: true }).metadata()).pages, img.frames);
    await assertFramesKept(img.data, delays); // resized: frames ordered, transparent, timing kept
  });

  test('a long animation that only fits by dropping frames keeps order, transparency and total time', async () => {
    const n = 300;
    const delays = Array.from({ length: n }, (_, i) => 20 + (i % 5) * 10);
    const input = await sharp(frames(128, 128, n), raw(128, 128, n)).gif({ loop: 0, delay: delays }).toBuffer();
    const img = await convertOk(input);
    assert.equal(img.format, 'gif');
    assert.equal(img.sourceFrames, n, 'reports that frames were dropped');
    const step = await assertFramesKept(img.data, delays);
    assert.ok(step > 1 && img.frames > 1, `step ${step}, ${img.frames} frames`);
  });

  test('the frame check itself catches reordered or retimed frames', async () => {
    const delays = [100, 200, 300, 400];
    const make = (order: number[], d: number[]) => sharp(
      Buffer.concat(order.map(i => frames(32, 32, 4).subarray(i * 32 * 32 * 4, (i + 1) * 32 * 32 * 4))), raw(32, 32, 4),
    ).gif({ loop: 0, delay: d }).toBuffer();
    await assertFramesKept(await make([0, 1, 2, 3], delays), delays);
    await assert.rejects(assertFramesKept(await make([0, 2, 1, 3], delays), delays), /expected source frame 1/);
    await assert.rejects(assertFramesKept(await make([0, 1, 2, 3], [100, 300, 200, 400]), delays), /per-frame timing/);
  });

  test('oversized animated WebP → animated GIF', async () => {
    const input = await sharp(frames(200, 200, 10), raw(200, 200, 10)).webp({ lossless: true, loop: 0, delay: Array(10).fill(80) }).toBuffer();
    assert.ok(input.length > MAX_EMOJI_BYTES);
    const img = await convertOk(input);
    assert.equal(img.format, 'gif');
    await assertFramesKept(img.data, Array(10).fill(80));
  });

  test('AVIF: small and oversized stills → PNG with alpha', async () => {
    const small = await sharp(ellipseRgba(64, 64), raw(64, 64)).avif({ quality: 50 }).toBuffer();
    assert.ok(small.length <= MAX_EMOJI_BYTES);
    const s = await convertOk(small);
    assert.deepEqual([s.format, s.width, s.height], ['png', 64, 64]);
    assert.deepEqual(await alphaCornerCentre(s.data), [0, 255]);

    const big = await sharp(ellipseRgba(600, 400), raw(600, 400)).avif({ lossless: true, effort: 0 }).toBuffer();
    assert.ok(big.length > MAX_EMOJI_BYTES, `${big.length}`);
    const b = await convertOk(big);
    assert.deepEqual([b.format, b.width, b.height], ['png', 128, 85]);
  });

  test('small images are never enlarged', async () => {
    const input = Buffer.concat([await sharp(ellipseRgba(40, 30), raw(40, 30)).webp().toBuffer()]);
    const img = await convertOk(input);
    assert.deepEqual([img.width, img.height], [40, 30]);
  });

  test('animated PNG, damaged, unknown and oversized inputs are refused with a reason', async () => {
    const png = await sharp(ellipseRgba(64, 64), raw(64, 64)).png().toBuffer();
    // acTL right after IHDR makes it an animated PNG (refused before any worker runs)
    const actl = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('acTL'), Buffer.alloc(12)]);
    const apng = Buffer.concat([png.subarray(0, 33), actl, png.subarray(33)]);
    assert.equal(isAnimatedPng(apng), true);
    assert.equal(await convertFail(apng), ANIMATED_PNG_REPLY);

    const damaged = Buffer.concat([png.subarray(0, 8), noise(300_000)]);
    assert.match(await convertFail(damaged), /damaged or incomplete/);

    const truncated = (await sharp(ellipseRgba(1312, 1199), raw(1312, 1199)).png().toBuffer()).subarray(0, 400_000);
    assert.match(await convertFail(truncated), /damaged or incomplete/);

    assert.match(await convertFail(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), /can't read that kind of image/);

    // A 30000×30000 header (decompression bomb) is refused from the header alone
    const bomb = Buffer.from(png);
    bomb.writeUInt32BE(30000, 16);
    bomb.writeUInt32BE(30000, 20);
    assert.match(await convertFail(Buffer.concat([bomb, noise(300_000)])), /too large to shrink safely|damaged/);

    // Too many frames
    const long = await sharp(frames(8, 8, 401), raw(8, 8, 401)).gif({ delay: Array(401).fill(20) }).toBuffer();
    assert.equal((await sharp(long, { animated: true }).metadata()).pages, 401, 'distinct frames, so none are merged');
    assert.match(await convertFail(long), /too long or too large/);
  });
});

describe('fails closed (real worker)', { skip: !linux && 'needs Linux and prlimit' }, () => {
  const input = () => sharp(ellipseRgba(1312, 1199), raw(1312, 1199)).png().toBuffer();
  const STOPPED = /too large or complex to shrink safely/;

  test('a memory cap too small to work in stops the worker; nothing comes back', async () => {
    assert.match(await convertFail(await input(), { ...FUNCTIONAL_LIMITS, workerMemoryBytes: 48 * 1024 * 1024 }), STOPPED);
  });

  test('wall-clock timeout kills it; the next conversion still runs', async () => {
    assert.match(await convertFail(await input(), { ...FUNCTIONAL_LIMITS, workerTimeoutMs: 1 }), STOPPED);
    await convertOk(await input());
  });

  test('a worker printing too much is killed', async () => {
    assert.match(await convertFail(await input(), { ...FUNCTIONAL_LIMITS, maxWorkerOutputBytes: 10 }), STOPPED);
  });

  test('not enough free memory: refused without starting a worker', async () => {
    assert.match(await convertFail(await input(), { ...FUNCTIONAL_LIMITS, minAvailableBytes: Number.MAX_SAFE_INTEGER }), /short on memory/);
  });

  const UNAVAILABLE = /isn't available on this server/;
  const worker = () => { const c = workerCommand(FUNCTIONAL_LIMITS)!; return c.args[c.args.length - 1]; };
  const runWorkerDirectly = async (env: NodeJS.ProcessEnv) => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', worker()], { input: await input(), env, timeout: 30_000 });
    return JSON.parse(r.stdout.toString());
  };

  test('the worker refuses to run when it was not started under its caps', async () => {
    const out = await runWorkerDirectly(workerEnv(FUNCTIONAL_LIMITS));
    assert.deepEqual([out.ok, out.code], [false, 'limits_not_applied']);
    assert.match(out.detail, /data/);
  });

  test('the worker refuses missing or malformed limits (never falls back to defaults)', async () => {
    const { EMOJI_LIMITS: _, ...noLimits } = workerEnv(FUNCTIONAL_LIMITS);
    for (const env of [noLimits, { ...noLimits, EMOJI_LIMITS: 'not json' }, { ...noLimits, EMOJI_LIMITS: JSON.stringify({ ...LIMITS, workerMemoryBytes: 'lots' }) }]) {
      const out = await runWorkerDirectly(env);
      assert.deepEqual([out.ok, out.code], [false, 'limits_not_applied'], String(env.EMOJI_LIMITS));
    }
  });

  test('no prlimit → refused, no worker started', async () => {
    assert.match(await convertFail(await input(), FUNCTIONAL_LIMITS, () => null), UNAVAILABLE);
    assert.equal(workerCommand(LIMITS, () => null), null);
  });

  test('a launcher that does not apply the caps → the worker refuses; nothing comes back', async () => {
    const plain = () => ({ file: process.execPath, args: ['--import', 'tsx', worker()] });
    assert.match(await convertFail(await input(), FUNCTIONAL_LIMITS, plain), UNAVAILABLE);
  });

  test('without nice the worker refuses (it checks its own priority)', async () => {
    const prlimitOnly = (l: Limits) => workerCommand(l, name => (name === 'prlimit' ? '/usr/bin/prlimit' : null));
    assert.match(await convertFail(await input(), FUNCTIONAL_LIMITS, prlimitOnly), UNAVAILABLE);
  });
});

describe('production limits cannot be loosened by accident', () => {
  test('the production entry point takes no limits at all', () => {
    assert.equal(convertForEmoji.length, 1);
  });

  test('the production command carries exactly the production caps', () => {
    const cmd = workerCommand(LIMITS, name => `/usr/bin/${name}`)!;
    assert.equal(cmd.file, '/usr/bin/prlimit');
    for (const arg of [`--data=${LIMITS.workerMemoryBytes}:${LIMITS.workerMemoryBytes}`, `--cpu=${LIMITS.workerCpuSeconds}:${LIMITS.workerCpuSeconds + 5}`, '--fsize=0:0', '--core=1:1', '--nofile=64:64']) {
      assert.ok(cmd.args.includes(arg), arg);
    }
    assert.deepEqual(cmd.args.slice(cmd.args.indexOf('--') + 1, cmd.args.indexOf('--') + 4), ['/usr/bin/nice', '-n', '19']);
  });

  test('malformed limits are refused before anything runs', async () => {
    let launched = 0;
    const counting = (l: Limits) => { launched++; return workerCommand(l); };
    const png = await sharp({ create: { width: 600, height: 600, channels: 4, background: '#f00' } }).png({ compressionLevel: 0 }).toBuffer();
    const bad: unknown[] = [null, {}, { ...LIMITS, workerMemoryBytes: Number.NaN }, { ...LIMITS, workerCpuSeconds: 0 }, { ...LIMITS, maxFrames: '400' }, (({ workerTimeoutMs: _, ...rest }) => rest)(LIMITS)];
    for (const l of bad) {
      assert.ok(limitsMalformed(l), JSON.stringify(l));
      const r = await convertForEmojiWithLimits(png, l, { allowLooser: true, launcher: counting });
      assert.equal(r.ok, false);
    }
    assert.equal(launched, 0, 'no worker command was even built');
  });

  test('looser-than-production limits need an explicit opt-in', async () => {
    assert.deepEqual(looserThanProduction(LIMITS), []);
    assert.deepEqual(looserThanProduction(FUNCTIONAL_LIMITS).sort(), ['minAvailableBytes', 'workerMemoryBytes']);
    let launched = 0;
    const counting = (l: Limits) => { launched++; return workerCommand(l); };
    const r = await convertForEmojiWithLimits(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(300_000)]), FUNCTIONAL_LIMITS, { launcher: counting });
    assert.deepEqual(r, { ok: false, reply: "Image shrinking isn't available on this server. Use an image under 256 KB." });
    assert.equal(launched, 0);
  });
});

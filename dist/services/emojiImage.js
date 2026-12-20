"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ANIMATED_PNG_REPLY = exports.BUSY_REPLY = exports.looserThanProduction = exports.limitsMalformed = exports.MAX_EMOJI_BYTES = exports.LIMITS = void 0;
exports.tryAcquireImageSlot = tryAcquireImageSlot;
exports.sniffImageType = sniffImageType;
exports.isAnimatedPng = isAnimatedPng;
exports.usableAsIs = usableAsIs;
exports.availableMemoryBytes = availableMemoryBytes;
exports.workerCommand = workerCommand;
exports.workerEnv = workerEnv;
exports.convertForEmoji = convertForEmoji;
exports.convertForEmojiWithLimits = convertForEmojiWithLimits;
/**
 * Shrinks images that are too big for a Discord emoji (256 KB) — in a separate, capped process.
 *
 * Tusky itself never loads sharp/libvips. Each conversion runs `emojiWorker.js` in a short-lived
 * child under per-process kernel limits set with `prlimit` (inherited by exec; no system
 * settings changed):
 * - RLIMIT_DATA: the child's data segment and private writable mappings (malloc/libvips buffers,
 *   the V8 heap, thread stacks). An allocation past it fails, so the child errors or aborts.
 *   It does NOT cover file-backed pages (the node binary, libvips/sharp libraries), page cache,
 *   shared mappings or kernel memory, so it bounds the child's anonymous memory, not its RSS.
 *   Measured off-VM on Node 20 / glibc 2.35; see docs/plans/2026-12-20-emoji-image-conversion.md.
 * - RLIMIT_CPU (CPU seconds, all threads), RLIMIT_FSIZE=0 (no file writes, so no temp files or
 *   dirty page cache), RLIMIT_CORE=1 (no core dumps; 1 also stops pipe/apport dumps),
 *   RLIMIT_NOFILE=64. Plus nice 19, one libvips/libuv/V8 worker thread, a wall-clock SIGKILL,
 *   and oom_score_adj 1000 so the kernel kills it before anything else.
 * The worker reads /proc/self/limits and refuses to run unless these limits are in place, and
 * this side refuses to start it without prlimit (fail closed). One conversion at a time, none
 * unless MemAvailable has room for the cap plus a margin, and nothing is uploaded unless the
 * child returns a valid image within the limits.
 */
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const pino_1 = __importDefault(require("pino"));
const emojiLimits_js_1 = require("./emojiLimits.js");
Object.defineProperty(exports, "LIMITS", { enumerable: true, get: function () { return emojiLimits_js_1.LIMITS; } });
Object.defineProperty(exports, "MAX_EMOJI_BYTES", { enumerable: true, get: function () { return emojiLimits_js_1.MAX_EMOJI_BYTES; } });
Object.defineProperty(exports, "limitsMalformed", { enumerable: true, get: function () { return emojiLimits_js_1.limitsMalformed; } });
Object.defineProperty(exports, "looserThanProduction", { enumerable: true, get: function () { return emojiLimits_js_1.looserThanProduction; } });
const MB = 1024 * 1024;
const logger = (0, pino_1.default)({ name: 'emoji-image' });
let slotsInUse = 0;
/**
 * Take one of the image slots before downloading. Returns a release function (safe to call
 * twice), or null when all are taken: then reply BUSY without downloading anything.
 */
function tryAcquireImageSlot(limits = emojiLimits_js_1.LIMITS) {
    if (slotsInUse >= limits.maxImageSlots)
        return null;
    slotsInUse++;
    let released = false;
    return () => {
        if (!released) {
            released = true;
            slotsInUse--;
        }
    };
}
exports.BUSY_REPLY = "I'm busy with other images right now. Try again in a minute.";
const ascii = (data, from, to) => String.fromCharCode(...data.subarray(from, to));
/**
 * Image type from the file's first bytes. Only these are ever handed to the converter (no SVG,
 * TIFF or anything else libvips could parse). Discord takes PNG, JPEG, GIF and WebP as-is.
 */
function sniffImageType(data) {
    if (data.length >= 8 && data[0] === 0x89 && ascii(data, 1, 4) === 'PNG')
        return 'png';
    if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)
        return 'jpeg';
    if (data.length >= 6 && (ascii(data, 0, 6) === 'GIF87a' || ascii(data, 0, 6) === 'GIF89a'))
        return 'gif';
    if (data.length >= 12 && ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 12) === 'WEBP')
        return 'webp';
    if (data.length >= 12 && ascii(data, 4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(data, 8, 12)))
        return 'avif';
    return null;
}
/** Animated PNG (an `acTL` chunk before the image data). libvips would flatten it to one frame. */
function isAnimatedPng(data) {
    let pos = 8;
    while (pos + 8 <= data.length) {
        const len = ((data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3]) >>> 0;
        const type = ascii(data, pos + 4, pos + 8);
        if (type === 'acTL')
            return true;
        if (type === 'IDAT' || type === 'IEND')
            return false;
        pos += 12 + len;
    }
    return false;
}
/**
 * Sent to Discord unchanged: a still PNG, a JPEG or a GIF (animated or not) that's already within
 * the limit. Everything else is converted to PNG (still) or GIF (animated), formats Discord takes
 * as emoji and animates; WebP and AVIF always are, since Discord's handling of them (and of
 * animated WebP) isn't something Tusky relies on.
 */
function usableAsIs(data, type) {
    if (data.length > emojiLimits_js_1.MAX_EMOJI_BYTES)
        return false;
    return type === 'jpeg' || type === 'gif' || (type === 'png' && !isAnimatedPng(data));
}
exports.ANIMATED_PNG_REPLY = "Animated PNGs can't be used: I can't keep their animation (Discord may show only the first frame). Save it as a GIF and try again.";
const WORKER_ERRORS = {
    unsupported: "I can't read that kind of image. Use a PNG, JPEG, GIF, WebP or AVIF.",
    too_many_pixels: `That image is too large to shrink safely (over ${emojiLimits_js_1.LIMITS.maxFramePixels / 1_000_000} megapixels). Crop or resize it first.`,
    too_many_frames: `That animation is too long or too large to shrink safely (limit ${emojiLimits_js_1.LIMITS.maxFrames} frames and ${emojiLimits_js_1.LIMITS.maxAnimationPixels / 1_000_000} megapixels across all frames). Trim it first.`,
    corrupt: "That image looks damaged or incomplete, so I couldn't convert it.",
    cannot_fit: "I couldn't shrink that animation under Discord's 256 KB emoji limit, even at 64 px with fewer colours and frames. Trim it first.",
    empty: "That image came out blank, so I didn't add it.",
    limits_not_applied: "Image shrinking isn't available on this server. Use an image under 256 KB.",
};
const LOW_MEMORY = "I'm short on memory right now, so I can't shrink that image safely. Try again later, or use an image under 256 KB.";
const UNAVAILABLE = "Image shrinking isn't available on this server. Use an image under 256 KB.";
const WORKER_FAILED = "That image was too large or complex to shrink safely, so I stopped. Try a smaller image (or one under 256 KB).";
/** Free memory per the kernel (MemAvailable), or null if it can't be read (not Linux). */
function availableMemoryBytes(meminfo) {
    try {
        const text = meminfo ?? (0, node_fs_1.readFileSync)('/proc/meminfo', 'utf8');
        const kb = text.match(/^MemAvailable:\s+(\d+)\s+kB/m);
        return kb ? Number(kb[1]) * 1024 : null;
    }
    catch {
        return null;
    }
}
function findTool(name) {
    return ['/usr/bin', '/bin'].map(d => `${d}/${name}`).find(p => (0, node_fs_1.existsSync)(p)) ?? null;
}
/** The worker command, capped. Null when the caps can't be applied (then nothing runs). */
function workerCommand(limits = emojiLimits_js_1.LIMITS, find = findTool) {
    const prlimit = find('prlimit');
    if (!prlimit || process.platform !== 'linux')
        return null;
    const here = __filename;
    const compiled = here.endsWith('.js');
    const worker = here.replace(/emojiImage\.(js|ts)$/, `emojiWorker.${compiled ? 'js' : 'ts'}`);
    // Without nice the worker runs at nice 0, and its own check then refuses to work
    const nice = find('nice');
    const mem = limits.workerMemoryBytes;
    return {
        file: prlimit,
        args: [
            `--data=${mem}:${mem}`,
            `--cpu=${limits.workerCpuSeconds}:${limits.workerCpuSeconds + 5}`,
            '--fsize=0:0',
            '--core=1:1',
            '--nofile=64:64',
            '--',
            ...(nice ? [nice, '-n', '19'] : []),
            process.execPath,
            '--max-old-space-size=48',
            '--v8-pool-size=1',
            // Tests and `npm run dev` run from src/ (TypeScript): load it through tsx
            ...(compiled ? [] : ['--import', 'tsx']),
            worker,
        ],
    };
}
/** The worker's whole environment: nothing of Tusky's (no tokens) is passed on. */
function workerEnv(limits = emojiLimits_js_1.LIMITS) {
    return {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        EMOJI_LIMITS: JSON.stringify(limits),
        // Keep libvips in memory (no temp files; RLIMIT_FSIZE forbids them anyway), one thread each
        VIPS_DISC_THRESHOLD: '1g',
        VIPS_CONCURRENCY: '1',
        UV_THREADPOOL_SIZE: '1',
        MALLOC_ARENA_MAX: '2',
        // tsx (tests/dev only) must not write its transform cache: RLIMIT_FSIZE is 0
        TSX_DISABLE_CACHE: '1',
    };
}
/** Runs one worker. Never throws: every way it can end is mapped to a WorkerOutput or a failure. */
async function runWorker(input, limits, launcher) {
    const cmd = launcher(limits);
    if (!cmd)
        return { crashed: 'no prlimit' };
    return new Promise(resolve => {
        const child = (0, node_child_process_1.spawn)(cmd.file, cmd.args, {
            stdio: ['pipe', 'pipe', 'pipe'],
            env: workerEnv(limits),
        });
        const out = [];
        let outBytes = 0;
        let errText = '';
        let settled = false;
        const finish = (r) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(r);
        };
        // Killing doesn't settle: 'close' does, once the child has really exited and its pipes are
        // shut, so the caller's slot is only freed after cleanup. (SIGKILL can't be ignored.)
        let killedFor = null;
        const kill = (reason) => {
            if (killedFor)
                return;
            killedFor = reason;
            child.kill('SIGKILL');
        };
        const timer = setTimeout(() => kill('timeout'), limits.workerTimeoutMs);
        child.stdout.on('data', (chunk) => {
            if (killedFor)
                return;
            outBytes += chunk.length;
            if (outBytes > limits.maxWorkerOutputBytes) {
                kill('output too large');
                return;
            }
            out.push(chunk);
        });
        child.stderr.on('data', (chunk) => { if (errText.length < 2000)
            errText += chunk.toString().slice(0, 2000); });
        child.on('error', e => finish({ crashed: `spawn: ${e.message}` }));
        child.on('close', (code, signal) => {
            if (killedFor) {
                finish({ crashed: `${killedFor} (${signal ?? code})` });
                return;
            }
            if (code === 0) {
                try {
                    finish(JSON.parse(Buffer.concat(out).toString('utf8')));
                    return;
                }
                catch { /* fall through */ }
            }
            finish({ crashed: `exit ${code ?? ''}${signal ? ` ${signal}` : ''}: ${errText.split('\n').find(l => /error|abort|fatal/i.test(l))?.slice(0, 200) ?? ''}` });
        });
        child.stdin.on('error', () => { });
        child.stdin.end(input);
    });
}
// One conversion at a time
let running = Promise.resolve();
/**
 * Converts an image for use as an emoji: a still image becomes a PNG whose longest side is
 * 128 px (aspect ratio and transparency kept); an animation becomes a GIF at ≤128 px with its
 * timing kept, reduced (size, colours, then frames) only as far as needed to fit 256 KB.
 * Always the production LIMITS: there is no way to pass others here.
 */
function convertForEmoji(input) {
    return convertWith(input, emojiLimits_js_1.LIMITS, workerCommand);
}
/**
 * Tests only: convert under other limits. Malformed limits fail closed; limits looser than
 * production are refused unless `allowLooser` (e.g. node ≥ 21 can't even start under the
 * production memory cap). `launcher` replaces the prlimit command (to test its absence).
 */
function convertForEmojiWithLimits(input, limits, opts = {}) {
    const malformed = (0, emojiLimits_js_1.limitsMalformed)(limits);
    if (malformed) {
        logger.error({ malformed }, 'Emoji conversion limits malformed; refused');
        return Promise.resolve({ ok: false, reply: UNAVAILABLE });
    }
    const looser = (0, emojiLimits_js_1.looserThanProduction)(limits);
    if (looser.length && !opts.allowLooser) {
        logger.error({ looser }, 'Emoji conversion limits looser than production; refused');
        return Promise.resolve({ ok: false, reply: UNAVAILABLE });
    }
    return convertWith(input, limits, opts.launcher ?? workerCommand);
}
async function convertWith(input, limits, launcher) {
    const type = sniffImageType(input);
    if (!type)
        return { ok: false, reply: WORKER_ERRORS.unsupported };
    if (type === 'png' && isAnimatedPng(input))
        return { ok: false, reply: exports.ANIMATED_PNG_REPLY };
    if (input.length > limits.maxInputBytes) {
        return { ok: false, reply: `That image is too big to shrink (${(input.length / MB).toFixed(1)} MB; the limit is ${limits.maxInputBytes / MB} MB).` };
    }
    if (!launcher(limits)) {
        logger.error('Emoji conversion unavailable: prlimit not found (or not Linux); refused');
        return { ok: false, reply: UNAVAILABLE };
    }
    // Callers hold an image slot (tryAcquireImageSlot), so at most maxImageSlots wait here
    const turn = running.then(async () => {
        const available = availableMemoryBytes();
        if (available === null || available < limits.minAvailableBytes) {
            logger.warn({ available, needed: limits.minAvailableBytes }, 'Emoji conversion skipped: low memory');
            return { ok: false, reply: available === null ? UNAVAILABLE : LOW_MEMORY };
        }
        const started = Date.now();
        const result = await runWorker(input, limits, launcher);
        if ('crashed' in result) {
            const ms = Date.now() - started;
            // Dying at once (V8 SIGTRAP) means node couldn't even start under the cap, e.g. after a
            // node upgrade that reserves more memory up front: conversions stay off until it's fixed
            if (/SIGTRAP/.test(result.crashed) && ms < 1500)
                logger.error({ reason: result.crashed, ms }, 'Emoji worker cannot start under its memory cap');
            else
                logger.warn({ reason: result.crashed, inputBytes: input.length, type, ms }, 'Emoji conversion worker failed');
            return { ok: false, reply: WORKER_FAILED };
        }
        if (!result.ok) {
            if (result.code === 'limits_not_applied')
                logger.error({ detail: result.detail }, 'Emoji worker ran without its limits; refused');
            logger.info({ code: result.code, detail: result.detail, vmHwmKb: result.vmHwmKb }, 'Emoji conversion refused');
            return { ok: false, reply: WORKER_ERRORS[result.code] ?? WORKER_FAILED };
        }
        const data = Buffer.from(result.data, 'base64');
        // Trust nothing: the output must itself be a small PNG/GIF
        if (data.length > emojiLimits_js_1.MAX_EMOJI_BYTES || sniffImageType(data) !== result.format) {
            logger.warn({ bytes: data.length, format: result.format }, 'Emoji conversion produced an unusable file');
            return { ok: false, reply: WORKER_FAILED };
        }
        const { data: _, vmHwmKb, ms, ok: __, ...meta } = result;
        logger.info({ inputBytes: input.length, type, outputBytes: data.length, ...meta, vmHwmKb, ms }, 'Emoji image converted');
        return { ok: true, image: { ...meta, data } };
    });
    running = turn.catch(() => undefined);
    return turn;
}
//# sourceMappingURL=emojiImage.js.map
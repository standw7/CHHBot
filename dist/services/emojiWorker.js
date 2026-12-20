"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.limitsProblem = limitsProblem;
/**
 * The capped child process behind `emojiImage.ts` `convertForEmoji`. Never run in Tusky's own
 * process: it loads sharp/libvips. Reads image bytes on stdin and prints one JSON line
 * (`WorkerOutput`). Expected failures (bad input, over the limits) are printed with exit code 0;
 * anything else (a cap reached, a crash) ends the process and the parent treats it as a failure.
 */
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const emojiLimits_js_1 = require("./emojiLimits.js");
const MAX_EMOJI_BYTES = 256 * 1024;
function vmHwmKb() {
    const m = (0, node_fs_1.readFileSync)('/proc/self/status', 'utf8').match(/^VmHWM:\s+(\d+)/m);
    return m ? Number(m[1]) : 0;
}
function print(out) {
    process.stdout.write(JSON.stringify(out));
}
class Refused extends Error {
    code;
    constructor(code, detail) {
        super(detail ?? code);
        this.code = code;
    }
}
/** libvips error text → our codes. Unknown errors count as a damaged image. */
function classify(error) {
    if (error instanceof Refused)
        return error;
    const msg = error instanceof Error ? error.message : String(error);
    if (/pixel limit/i.test(msg))
        return new Refused('too_many_pixels', msg);
    if (/unsupported image format|is not a known|operation is blocked/i.test(msg))
        return new Refused('unsupported', msg);
    return new Refused('corrupt', msg);
}
/**
 * The limits this process actually runs under (from /proc/self/limits), checked against what
 * emojiImage.ts asks for. Returns what's wrong, or null. Exported for tests.
 */
function limitsProblem(limitsText, L, nice) {
    const row = (name) => {
        const m = limitsText.match(new RegExp(`^${name}\\s+(\\S+)\\s+(\\S+)`, 'm'));
        return m ? { soft: m[1], hard: m[2] } : null;
    };
    const num = (v) => (v === undefined || v === 'unlimited' ? Infinity : Number(v));
    const data = row('Max data size');
    const cpu = row('Max cpu time');
    const fsize = row('Max file size');
    const core = row('Max core file size');
    if (!data || num(data.hard) > L.workerMemoryBytes)
        return `data ${data?.hard}`;
    if (!cpu || num(cpu.soft) > L.workerCpuSeconds || num(cpu.hard) > L.workerCpuSeconds + 5)
        return `cpu ${cpu?.soft}/${cpu?.hard}`;
    if (!fsize || num(fsize.hard) !== 0)
        return `fsize ${fsize?.hard}`;
    if (!core || num(core.hard) > 1)
        return `core ${core?.hard}`;
    if (nice < 19)
        return `nice ${nice}`;
    return null;
}
async function main() {
    // Missing or malformed limits: refuse before anything else (never fall back to defaults)
    let L;
    try {
        L = JSON.parse(process.env.EMOJI_LIMITS ?? '');
    }
    catch {
        throw new Refused('limits_not_applied', 'EMOJI_LIMITS missing or not JSON');
    }
    const malformed = (0, emojiLimits_js_1.limitsMalformed)(L);
    if (malformed)
        throw new Refused('limits_not_applied', `EMOJI_LIMITS malformed: ${malformed}`);
    // Fail closed: don't even load libvips unless the caps are really in place
    const problem = limitsProblem((0, node_fs_1.readFileSync)('/proc/self/limits', 'utf8'), L, (0, node_os_1.getPriority)());
    if (problem)
        throw new Refused('limits_not_applied', problem);
    // Be the kernel's first choice if memory ever runs out (raising our own score needs no privilege)
    (0, node_fs_1.writeFileSync)('/proc/self/oom_score_adj', '1000');
    const { default: sharp } = await import('sharp');
    sharp.cache(false);
    sharp.concurrency(1);
    // Only the decoders Tusky needs; never SVG, TIFF, PDF, etc. (the parent also sniffs first)
    sharp.block({ operation: ['VipsForeignLoad'] });
    sharp.unblock({ operation: ['VipsForeignLoadPngBuffer', 'VipsForeignLoadJpegBuffer', 'VipsForeignLoadGifBuffer', 'VipsForeignLoadNsgifBuffer', 'VipsForeignLoadWebpBuffer', 'VipsForeignLoadHeifBuffer'] });
    const input = (0, node_fs_1.readFileSync)(0);
    if (input.length === 0 || input.length > L.maxInputBytes)
        throw new Refused('unsupported', 'bad input size');
    const started = Date.now();
    // Header only: dimensions and frame count before anything is decoded
    const meta = await sharp(input, { animated: true, limitInputPixels: false, failOn: 'error' }).metadata();
    const width = meta.width ?? 0;
    const pages = Math.max(1, meta.pages ?? 1);
    const frameHeight = meta.pageHeight ?? (pages > 1 ? Math.floor((meta.height ?? 0) / pages) : meta.height ?? 0);
    if (!width || !frameHeight)
        throw new Refused('corrupt', 'no dimensions');
    if (width * frameHeight > L.maxFramePixels)
        throw new Refused('too_many_pixels', `${width}x${frameHeight}`);
    if (pages > 1 && (pages > L.maxFrames || width * frameHeight * pages > L.maxAnimationPixels)) {
        throw new Refused('too_many_frames', `${pages} frames of ${width}x${frameHeight}`);
    }
    const side = L.emojiSide;
    const fit = { width: side, height: side, fit: 'inside', withoutEnlargement: true };
    if (pages === 1) {
        // Still image → PNG (alpha kept), upright per EXIF, longest side ≤ 128 px
        let out = await sharp(input, { limitInputPixels: L.maxFramePixels, failOn: 'error' })
            .rotate().resize(fit).png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true });
        if (out.data.length > MAX_EMOJI_BYTES) {
            out = await sharp(input, { limitInputPixels: L.maxFramePixels, failOn: 'error' })
                .rotate().resize(fit).png({ palette: true, colours: 256, compressionLevel: 9 }).toBuffer({ resolveWithObject: true });
        }
        if (out.data.length > MAX_EMOJI_BYTES)
            throw new Refused('cannot_fit');
        const stats = await sharp(out.data).stats();
        if (stats.channels.length === 4 && stats.channels[3].max === 0)
            throw new Refused('empty');
        print({ ok: true, data: out.data.toString('base64'), format: 'png', width: out.info.width, height: out.info.height, frames: 1, vmHwmKb: vmHwmKb(), ms: Date.now() - started });
        return;
    }
    // Animation → GIF ≤ 128 px with its timing. Decode once to small RGBA frames, then encode,
    // shrinking only as needed: size, then colours, then dropping frames (their time is merged).
    const delays = meta.delay?.length === pages ? meta.delay : Array(pages).fill(100);
    const loop = meta.loop ?? 0;
    const frames = await sharp(input, { animated: true, limitInputPixels: L.maxAnimationPixels, failOn: 'error' })
        .resize(fit).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const fw = frames.info.width;
    const fh = frames.info.height / pages;
    if (!Number.isInteger(fh))
        throw new Refused('corrupt', 'uneven frames');
    const frameBytes = fw * fh * 4;
    // Frames at a smaller size, resized one at a time (cached per size)
    const sized = new Map();
    const framesAt = async (target) => {
        const cached = sized.get(target);
        if (cached)
            return cached;
        const scale = Math.min(1, target / Math.max(fw, fh));
        const w = Math.max(1, Math.round(fw * scale));
        const h = Math.max(1, Math.round(fh * scale));
        const list = [];
        for (let i = 0; i < pages; i++) {
            const frame = frames.data.subarray(i * frameBytes, (i + 1) * frameBytes);
            list.push(w === fw && h === fh ? frame // a view, not a copy
                : await sharp(frame, { raw: { width: fw, height: fh, channels: 4 } }).resize({ width: w, height: h, fit: 'fill' }).raw().toBuffer());
        }
        const entry = { w, h, frames: list };
        sized.clear(); // smaller sizes only ever follow larger ones: keep one size in memory
        sized.set(target, entry);
        return entry;
    };
    // Keep every `step`-th frame; a dropped frame's time goes to the frame before it
    const encode = async (target, step, colours) => {
        const { w, h, frames: list } = await framesAt(target);
        const keep = [];
        const keptDelays = [];
        for (let i = 0; i < pages; i += step) {
            keep.push(list[i]);
            keptDelays.push(delays.slice(i, i + step).reduce((a, b) => a + b, 0));
        }
        // All frames of the decoded stack: use it as is rather than joining a copy
        const pixels = step === 1 && w === fw && h === fh ? frames.data : Buffer.concat(keep);
        const data = await sharp(pixels, { raw: { width: w, height: h * keep.length, channels: 4, pageHeight: h } })
            .gif({ colours, effort: 4, loop, delay: keptDelays }).toBuffer();
        return { data, w, h, frames: keep.length };
    };
    const done = (out, colours) => print({
        ok: true, data: out.data.toString('base64'), format: 'gif', width: out.w, height: out.h, frames: out.frames,
        ...(out.frames < pages ? { sourceFrames: pages } : {}), ...(colours < 256 ? { colours } : {}),
        vmHwmKb: vmHwmKb(), ms: Date.now() - started,
    });
    // Shrink only as far as needed: size, then colours, then frames. Far over → skip ahead.
    for (const target of [side, 96, 64]) {
        for (const colours of [256, 128, 64]) {
            const out = await encode(target, 1, colours);
            if (out.data.length <= MAX_EMOJI_BYTES)
                return done(out, colours);
            if (out.data.length > 2.5 * MAX_EMOJI_BYTES)
                break;
        }
    }
    for (const step of [2, 3, 4, 6, 8]) {
        if (Math.ceil(pages / step) < 2)
            break;
        const out = await encode(64, step, 64);
        if (out.data.length <= MAX_EMOJI_BYTES)
            return done(out, 64);
    }
    throw new Refused('cannot_fit');
}
// Only when run as the worker program (tests import limitsProblem from here)
if (require.main === module)
    main().catch(error => {
        const r = classify(error);
        print({ ok: false, code: r.code, detail: r.message.slice(0, 300), vmHwmKb: vmHwmKb() });
    });
//# sourceMappingURL=emojiWorker.js.map
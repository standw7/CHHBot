import { LIMITS, MAX_EMOJI_BYTES, limitsMalformed, looserThanProduction, type Limits } from './emojiLimits.js';
export { LIMITS, MAX_EMOJI_BYTES, limitsMalformed, looserThanProduction, type Limits };
/**
 * Take one of the image slots before downloading. Returns a release function (safe to call
 * twice), or null when all are taken: then reply BUSY without downloading anything.
 */
export declare function tryAcquireImageSlot(limits?: {
    maxInputBytes: number;
    maxFramePixels: number;
    maxAnimationPixels: number;
    maxFrames: number;
    emojiSide: number;
    workerMemoryBytes: number;
    workerCpuSeconds: number;
    workerTimeoutMs: number;
    minAvailableBytes: number;
    maxWorkerOutputBytes: number;
    maxImageSlots: number;
}): (() => void) | null;
export declare const BUSY_REPLY = "I'm busy with other images right now. Try again in a minute.";
export type ImageType = 'png' | 'jpeg' | 'gif' | 'webp' | 'avif';
/**
 * Image type from the file's first bytes. Only these are ever handed to the converter (no SVG,
 * TIFF or anything else libvips could parse). Discord takes PNG, JPEG, GIF and WebP as-is.
 */
export declare function sniffImageType(data: Uint8Array): ImageType | null;
/** Animated PNG (an `acTL` chunk before the image data). libvips would flatten it to one frame. */
export declare function isAnimatedPng(data: Uint8Array): boolean;
/**
 * Sent to Discord unchanged: a still PNG, a JPEG or a GIF (animated or not) that's already within
 * the limit. Everything else is converted to PNG (still) or GIF (animated), formats Discord takes
 * as emoji and animates; WebP and AVIF always are, since Discord's handling of them (and of
 * animated WebP) isn't something Tusky relies on.
 */
export declare function usableAsIs(data: Uint8Array, type: ImageType): boolean;
export declare const ANIMATED_PNG_REPLY = "Animated PNGs can't be used: I can't keep their animation (Discord may show only the first frame). Save it as a GIF and try again.";
export interface Converted {
    data: Buffer;
    format: 'png' | 'gif';
    width: number;
    height: number;
    frames: number;
    /** Frames in the source, when some were dropped to fit. */
    sourceFrames?: number;
    /** Colours used, when the animation was reduced below 256 to fit. */
    colours?: number;
}
export type ConversionResult = {
    ok: true;
    image: Converted;
} | {
    ok: false;
    reply: string;
};
/** What the worker prints (one JSON line). */
export type WorkerOutput = ({
    ok: true;
    data: string;
    vmHwmKb: number;
    ms: number;
} & Omit<Converted, 'data'>) | {
    ok: false;
    code: WorkerErrorCode;
    detail?: string;
    vmHwmKb?: number;
};
export type WorkerErrorCode = 'unsupported' | 'too_many_pixels' | 'too_many_frames' | 'corrupt' | 'cannot_fit' | 'empty' | 'limits_not_applied';
/** Free memory per the kernel (MemAvailable), or null if it can't be read (not Linux). */
export declare function availableMemoryBytes(meminfo?: string): number | null;
/** The worker command, capped. Null when the caps can't be applied (then nothing runs). */
export declare function workerCommand(limits?: {
    maxInputBytes: number;
    maxFramePixels: number;
    maxAnimationPixels: number;
    maxFrames: number;
    emojiSide: number;
    workerMemoryBytes: number;
    workerCpuSeconds: number;
    workerTimeoutMs: number;
    minAvailableBytes: number;
    maxWorkerOutputBytes: number;
    maxImageSlots: number;
}, find?: (name: string) => string | null): {
    file: string;
    args: string[];
} | null;
/** The worker's whole environment: nothing of Tusky's (no tokens) is passed on. */
export declare function workerEnv(limits?: {
    maxInputBytes: number;
    maxFramePixels: number;
    maxAnimationPixels: number;
    maxFrames: number;
    emojiSide: number;
    workerMemoryBytes: number;
    workerCpuSeconds: number;
    workerTimeoutMs: number;
    minAvailableBytes: number;
    maxWorkerOutputBytes: number;
    maxImageSlots: number;
}): NodeJS.ProcessEnv;
/**
 * Converts an image for use as an emoji: a still image becomes a PNG whose longest side is
 * 128 px (aspect ratio and transparency kept); an animation becomes a GIF at ≤128 px with its
 * timing kept, reduced (size, colours, then frames) only as far as needed to fit 256 KB.
 * Always the production LIMITS: there is no way to pass others here.
 */
export declare function convertForEmoji(input: Buffer): Promise<ConversionResult>;
/**
 * Tests only: convert under other limits. Malformed limits fail closed; limits looser than
 * production are refused unless `allowLooser` (e.g. node ≥ 21 can't even start under the
 * production memory cap). `launcher` replaces the prlimit command (to test its absence).
 */
export declare function convertForEmojiWithLimits(input: Buffer, limits: unknown, opts?: {
    allowLooser?: boolean;
    launcher?: typeof workerCommand;
}): Promise<ConversionResult>;
//# sourceMappingURL=emojiImage.d.ts.map
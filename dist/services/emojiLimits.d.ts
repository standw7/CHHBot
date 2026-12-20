/**
 * Limits for emoji image conversion, shared by `emojiImage.ts` (Tusky's side) and
 * `emojiWorker.ts` (the capped child). Kept dependency-free so the worker loads nothing else.
 */
/** Discord's emoji upload limit (256 KiB). */
export declare const MAX_EMOJI_BYTES: number;
/**
 * Hard limits, measured off-VM on Node 20.20.0 / glibc 2.35 (the VM's runtime) in a 956 MB,
 * 2-CPU container: the worst case peaked at 151 MB of data (cap 224 MB). Still provisional until
 * confirmed on the VM itself, CPU time especially; see docs/plans/2026-12-20-emoji-image-conversion.md.
 */
export declare const LIMITS: {
    /** Largest source file accepted for conversion (download is cut off past this). */
    maxInputBytes: number;
    /** Largest single frame / still image, in pixels (e.g. 6000×4000). */
    maxFramePixels: number;
    /** Largest animation: frames × frame pixels, and frame count. */
    maxAnimationPixels: number;
    maxFrames: number;
    /** Emoji size: the longest side after shrinking. Discord shows emoji at 128 px at most. */
    emojiSide: number;
    /**
     * RLIMIT_DATA for the worker: bounds its private writable memory (V8 heap and reservations,
     * malloc/libvips, thread stacks). Not file-backed pages, page cache or kernel memory.
     */
    workerMemoryBytes: number;
    /** RLIMIT_CPU (soft: SIGXCPU, hard: SIGKILL) and wall-clock SIGKILL. */
    workerCpuSeconds: number;
    workerTimeoutMs: number;
    /** Don't start a conversion unless this much memory is available (cap + margin). */
    minAvailableBytes: number;
    /** Most a worker may print (a ≤256 KB image as base64 plus a little JSON). */
    maxWorkerOutputBytes: number;
    /**
     * Images Tusky handles at once, end to end: the slot is taken before the download and given
     * back only after the worker has exited. One, so Tusky buffers at most one source image
     * (≤ maxInputBytes) and runs at most one worker; anyone else gets "busy".
     */
    maxImageSlots: number;
};
export type Limits = typeof LIMITS;
/**
 * Null if `l` is a complete set of limits (every field a finite number > 0, except
 * minAvailableBytes ≥ 0). Anything else fails closed: no worker runs.
 */
export declare function limitsMalformed(l: unknown): string | null;
/** Fields where a bigger number is looser than production (minAvailableBytes: smaller is). */
export declare function looserThanProduction(l: Limits): string[];
//# sourceMappingURL=emojiLimits.d.ts.map
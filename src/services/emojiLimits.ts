/**
 * Limits for emoji image conversion, shared by `emojiImage.ts` (Tusky's side) and
 * `emojiWorker.ts` (the capped child). Kept dependency-free so the worker loads nothing else.
 */

const MB = 1024 * 1024;

/** Discord's emoji upload limit (256 KiB). */
export const MAX_EMOJI_BYTES = 256 * 1024;

/**
 * Hard limits, measured off-VM on Node 20.20.0 / glibc 2.35 (the VM's runtime) in a 956 MB,
 * 2-CPU container: the worst case peaked at 151 MB of data (cap 224 MB). Still provisional until
 * confirmed on the VM itself, CPU time especially; see docs/plans/2026-12-20-emoji-image-conversion.md.
 */
export const LIMITS = {
  /** Largest source file accepted for conversion (download is cut off past this). */
  maxInputBytes: 10 * MB,
  /** Largest single frame / still image, in pixels (e.g. 6000×4000). */
  maxFramePixels: 24_000_000,
  /** Largest animation: frames × frame pixels, and frame count. */
  maxAnimationPixels: 16_000_000,
  maxFrames: 400,
  /** Emoji size: the longest side after shrinking. Discord shows emoji at 128 px at most. */
  emojiSide: 128,
  /**
   * RLIMIT_DATA for the worker: bounds its private writable memory (V8 heap and reservations,
   * malloc/libvips, thread stacks). Not file-backed pages, page cache or kernel memory.
   */
  workerMemoryBytes: 224 * MB,
  /** RLIMIT_CPU (soft: SIGXCPU, hard: SIGKILL) and wall-clock SIGKILL. */
  workerCpuSeconds: 15,
  workerTimeoutMs: 30_000,
  /** Don't start a conversion unless this much memory is available (cap + margin). */
  minAvailableBytes: 224 * MB + 96 * MB,
  /** Most a worker may print (a ≤256 KB image as base64 plus a little JSON). */
  maxWorkerOutputBytes: 1 * MB,
  /**
   * Images Tusky handles at once, end to end: the slot is taken before the download and given
   * back only after the worker has exited. One, so Tusky buffers at most one source image
   * (≤ maxInputBytes) and runs at most one worker; anyone else gets "busy".
   */
  maxImageSlots: 1,
};


export type Limits = typeof LIMITS;

/**
 * Null if `l` is a complete set of limits (every field a finite number > 0, except
 * minAvailableBytes ≥ 0). Anything else fails closed: no worker runs.
 */
export function limitsMalformed(l: unknown): string | null {
  if (!l || typeof l !== 'object') return 'not an object';
  for (const key of Object.keys(LIMITS) as Array<keyof Limits>) {
    const v = (l as Record<string, unknown>)[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (v === 0 && key !== 'minAvailableBytes')) return `${key}=${String(v)}`;
  }
  return null;
}

/** Fields where a bigger number is looser than production (minAvailableBytes: smaller is). */
export function looserThanProduction(l: Limits): string[] {
  const looser = (Object.keys(LIMITS) as Array<keyof Limits>)
    .filter(k => k !== 'minAvailableBytes' && l[k] > LIMITS[k]);
  if (l.minAvailableBytes < LIMITS.minAvailableBytes) looser.push('minAvailableBytes');
  return looser;
}


import { type Limits } from './emojiLimits.js';
/**
 * The limits this process actually runs under (from /proc/self/limits), checked against what
 * emojiImage.ts asks for. Returns what's wrong, or null. Exported for tests.
 */
export declare function limitsProblem(limitsText: string, L: Pick<Limits, 'workerMemoryBytes' | 'workerCpuSeconds'>, nice: number): string | null;
//# sourceMappingURL=emojiWorker.d.ts.map
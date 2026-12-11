/** Discord rejects messages over 2000 characters (error 50035); stay safely under it. */
export declare const MESSAGE_LIMIT = 1900;
/**
 * Joins lines with newlines, starting a new chunk whenever the next line would
 * push the current one past `limit`. A single line longer than `limit` is cut.
 */
export declare function chunkLines(lines: readonly string[], limit?: number): string[];
//# sourceMappingURL=chunkLines.d.ts.map
/**
 * "Did you mean…?" suggestions for mistyped prefix commands (`!standigns` → `!standings`).
 * Pure so it can be unit tested; the caller decides whether to reply.
 */
/** Optimal string alignment distance: Levenshtein plus adjacent transpositions ("teh" → "the" = 1). */
export declare function editDistance(a: string, b: string): number;
/**
 * Up to `limit` candidates close to `input`, best first. Short inputs need a near-exact match so
 * ordinary chat like `!!` or `!ok` stays quiet; a 3+ letter prefix also counts (`!stand` → standings).
 */
export declare function suggestCommands(input: string, candidates: Iterable<string>, limit?: number): string[];
//# sourceMappingURL=commandSuggest.d.ts.map
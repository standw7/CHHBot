"use strict";
/**
 * "Did you mean…?" suggestions for mistyped prefix commands (`!standigns` → `!standings`).
 * Pure so it can be unit tested; the caller decides whether to reply.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.editDistance = editDistance;
exports.suggestCommands = suggestCommands;
/** Optimal string alignment distance: Levenshtein plus adjacent transpositions ("teh" → "the" = 1). */
function editDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++)
        d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
            }
        }
    }
    return d[a.length][b.length];
}
/**
 * Up to `limit` candidates close to `input`, best first. Short inputs need a near-exact match so
 * ordinary chat like `!!` or `!ok` stays quiet; a 3+ letter prefix also counts (`!stand` → standings).
 */
function suggestCommands(input, candidates, limit = 3) {
    const q = input.toLowerCase();
    if (q.length < 3 || !/^[a-z0-9_-]+$/.test(q))
        return [];
    const maxDistance = q.length <= 5 ? 1 : 2;
    const scored = [];
    for (const name of new Set(candidates)) {
        if (name === q)
            return []; // exact match isn't a typo
        const distance = editDistance(q, name);
        if (distance <= maxDistance)
            scored.push({ name, score: distance });
        else if (name.startsWith(q))
            scored.push({ name, score: maxDistance + 0.5 });
    }
    return scored
        .sort((a, b) => a.score - b.score || a.name.length - b.name.length || a.name.localeCompare(b.name))
        .slice(0, limit)
        .map(s => s.name);
}
//# sourceMappingURL=commandSuggest.js.map
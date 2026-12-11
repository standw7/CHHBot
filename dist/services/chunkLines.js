"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MESSAGE_LIMIT = void 0;
exports.chunkLines = chunkLines;
/** Discord rejects messages over 2000 characters (error 50035); stay safely under it. */
exports.MESSAGE_LIMIT = 1900;
/**
 * Joins lines with newlines, starting a new chunk whenever the next line would
 * push the current one past `limit`. A single line longer than `limit` is cut.
 */
function chunkLines(lines, limit = exports.MESSAGE_LIMIT) {
    const chunks = [];
    let current = '';
    for (const raw of lines) {
        const line = raw.length > limit ? `${raw.slice(0, limit - 1)}…` : raw;
        const joined = current ? `${current}\n${line}` : line;
        if (joined.length > limit && current) {
            chunks.push(current);
            current = line;
        }
        else {
            current = joined;
        }
    }
    if (current)
        chunks.push(current);
    return chunks;
}
//# sourceMappingURL=chunkLines.js.map
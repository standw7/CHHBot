import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkLines } from './chunkLines.js';

test('chunkLines keeps short output in one message', () => {
  assert.deepEqual(chunkLines(['a', 'b', 'c']), ['a\nb\nc']);
});

test('chunkLines splits on line boundaries and never exceeds the limit', () => {
  const lines = Array.from({ length: 10 }, (_, i) => `${i + 1}. https://cdn.example/${'x'.repeat(250)}`);
  const chunks = chunkLines(lines);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.length <= 1900, `chunk is ${c.length}`);
  assert.equal(chunks.join('\n'), lines.join('\n'));
});

test('chunkLines cuts a single line that is too long on its own', () => {
  const [only] = chunkLines(['y'.repeat(5000)], 100);
  assert.equal(only.length, 100);
});

test('chunkLines returns nothing for no lines', () => {
  assert.deepEqual(chunkLines([]), []);
});

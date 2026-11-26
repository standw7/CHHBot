import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editDistance, suggestCommands } from './commandSuggest.js';

const COMMANDS = ['help', 'next', 'watch', 'replay', 'stats', 'schedule', 'standings', 'player', 'remind', 'reminders', 'follow', 'unfollow', 'following', 'followers', 'goal', 'yams'];

test('editDistance counts transpositions as one edit', () => {
  assert.equal(editDistance('teh', 'the'), 1);
  assert.equal(editDistance('standigns', 'standings'), 1);
  assert.equal(editDistance('', 'abc'), 3);
  assert.equal(editDistance('same', 'same'), 0);
});

test('suggests close typos, best first', () => {
  assert.deepEqual(suggestCommands('standigns', COMMANDS), ['standings']);
  assert.deepEqual(suggestCommands('shcedule', COMMANDS), ['schedule']);
  assert.deepEqual(suggestCommands('nxet', COMMANDS), ['next']);
  assert.deepEqual(suggestCommands('gaol', COMMANDS), ['goal']);
});

test('prefixes of 3+ letters suggest the commands they start', () => {
  assert.deepEqual(suggestCommands('stand', COMMANDS), ['standings']);
  assert.deepEqual(suggestCommands('remi', COMMANDS), ['remind', 'reminders']);
});

test('caps the number of suggestions', () => {
  assert.equal(suggestCommands('follo', COMMANDS, 2).length, 2);
});

test('stays quiet for short, unrelated, exact, or non-word input', () => {
  assert.deepEqual(suggestCommands('ok', COMMANDS), []);
  assert.deepEqual(suggestCommands('wow', COMMANDS), []);
  assert.deepEqual(suggestCommands('banana', COMMANDS), []);
  assert.deepEqual(suggestCommands('next', COMMANDS), []);
  assert.deepEqual(suggestCommands('!!!', COMMANDS), []);
  assert.deepEqual(suggestCommands('???', COMMANDS), []);
});

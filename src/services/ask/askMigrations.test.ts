import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ASK_NICKNAMES_SCHEMA, ASK_PRESET_TEXT_FIXES, fixSeededAskPresets, type SqlDb } from '../../db/askMigrations.js';
import { STARTER_PRESETS } from './presets.js';

// Tusky runs on better-sqlite3 (Node 20 in production and CI). It may not be built for a newer
// dev machine's Node, so fall back to node:sqlite there; both have the same prepare/run/exec shape.
type TestDb = {
  exec(sql: string): unknown;
  prepare(sql: string): { run(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] };
};

function openMemoryDb(): TestDb {
  try {
    const Database = require('better-sqlite3');
    return new Database(':memory:');
  } catch {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(':memory:');
  }
}

const ASK_PRESETS_DDL = `
  CREATE TABLE ask_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, trigger TEXT NOT NULL, response TEXT NOT NULL,
    exact_only INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL
  );`;

function freshDb(): TestDb {
  const db = openMemoryDb();
  db.exec(ASK_PRESETS_DDL);
  return db;
}

describe('seeded preset text migrations (walrus fix, then chirpy voice)', () => {
  test('every final string is in the starter set and no replaced one is', () => {
    const responses = new Set(STARTER_PRESETS.flatMap(p => p.responses));
    const olds = new Set(ASK_PRESET_TEXT_FIXES.map(([o]) => o));
    for (const [oldText, newText] of ASK_PRESET_TEXT_FIXES) {
      assert.ok(!responses.has(oldText), `still shipped: ${oldText}`);
      // A new text is either shipped as-is or rewritten again by a later fix
      assert.ok(responses.has(newText) || olds.has(newText), newText);
    }
    for (const [, newText] of ASK_PRESET_TEXT_FIXES) assert.doesNotMatch(newText, /walrus/i);
  });

  test('later fixes never rewrite their own output (so the migration is idempotent)', () => {
    // A fix whose output is an earlier (or its own) input would rewrite rows again on the next run
    ASK_PRESET_TEXT_FIXES.forEach(([, newText], i) => {
      const earlierOlds = ASK_PRESET_TEXT_FIXES.slice(0, i + 1).map(([o]) => o);
      assert.ok(!earlierOlds.includes(newText), `fix ${i} output is an earlier input: ${newText}`);
    });
  });

  test('rewrites exactly the seeded rows, leaves admin rows alone, and is idempotent', () => {
    const db = freshDb();
    const insert = db.prepare('INSERT INTO ask_presets (guild_id, trigger, response, exact_only, created_by, created_at) VALUES (?, ?, ?, 0, ?, ?)');
    insert.run('g1', 'bad bot', 'Fair. I am a walrus with a Wi-Fi connection.', null, 'now'); // never got the walrus fix
    insert.run('g1', 'you suck', 'Fair. I am a woolly mammoth with a Wi-Fi connection.', null, 'now');
    insert.run('g1', 'go mammoth', 'Tusks up.', null, 'now');
    insert.run('g1', 'custom', 'I am a walrus and I stand by it.', 'admin', 'now');
    insert.run('g1', 'custom2', 'Tusks up, but my own way.', 'admin', 'now');

    assert.ok(fixSeededAskPresets(db as unknown as SqlDb) >= 3);
    assert.equal(fixSeededAskPresets(db as unknown as SqlDb), 0);

    const rows = db.prepare('SELECT trigger, response FROM ask_presets ORDER BY id').all() as { trigger: string; response: string }[];
    assert.deepEqual(rows.map(r => r.response), [
      "Bold chirp from someone who still can't lift the puck.",
      "Bold chirp from someone who still can't lift the puck.",
      'TUSKS UP! 🦣',
      'I am a walrus and I stand by it.',
      'Tusks up, but my own way.',
    ]);
  });

  test('nickname schema creates idempotently with one row per (guild, nickname)', () => {
    const db = freshDb();
    db.exec(ASK_NICKNAMES_SCHEMA);
    db.exec(ASK_NICKNAMES_SCHEMA);
    const insert = db.prepare('INSERT INTO ask_nicknames (guild_id, nickname, nickname_key, player, created_at) VALUES (?, ?, ?, ?, ?)');
    insert.run('g1', 'Cools', 'cools', 'Logan Cooley', 'now');
    insert.run('g2', 'Cools', 'cools', 'Logan Cooley', 'now');
    assert.throws(() => insert.run('g1', 'COOLS', 'cools', 'Someone Else', 'now'), /UNIQUE/);
  });
});

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Guild } from 'discord.js';
import { playerEmoji, serverEmoji } from './serverEmoji.js';
import { buildGoalCard, type GoalCardData } from './goalCard.js';
import { buildFinalCard } from './finalCard.js';
import type { BoxscoreResponse } from '../nhl/types.js';

function guildWith(...names: string[]): Guild {
  const list = names.map((name, i) => ({ name, id: String(i + 1), animated: name.endsWith('2'), available: true }));
  return { emojis: { cache: { find: (f: (e: unknown) => boolean) => list.find(f) } } } as unknown as Guild;
}

describe('serverEmoji', () => {
  test('animated version first, then still, then fallback', () => {
    assert.equal(serverEmoji(guildWith('lamp', 'lamp2'), 'lamp', '🚨'), '<a:lamp2:2>');
    assert.equal(serverEmoji(guildWith('lamp'), 'lamp', '🚨'), '<:lamp:1>');
    assert.equal(serverEmoji(guildWith(), 'lamp', '🚨'), '🚨');
    assert.equal(serverEmoji(undefined, 'lamp'), '');
    assert.equal(serverEmoji(guildWith('test_lamp', 'test_lamp2'), 'lamp', '🚨'), '<a:test_lamp2:2>');
  });
});

describe('playerEmoji', () => {
  const g = guildWith('shades2', 'chiclets2', 'veggie2');
  test('full or abbreviated name; curly apostrophe ok', () => {
    assert.equal(playerEmoji(g, 'Dylan Guenther'), '<a:shades2:1>');
    assert.equal(playerEmoji(g, 'L. O’Brien'), '<a:chiclets2:2>');
    assert.equal(playerEmoji(g, 'K. Vejmelka'), '<a:veggie2:3>');
  });
  test('others get nothing', () => {
    assert.equal(playerEmoji(g, 'Clayton Keller'), '');
    assert.equal(playerEmoji(undefined, 'Dylan Guenther'), '');
  });
});

describe('goal card emojis', () => {
  const uta = { id: 59, abbrev: 'UTA', commonName: { default: 'Mammoth' }, score: 1, logo: '' };
  const stl = { id: 19, abbrev: 'STL', commonName: { default: 'Blues' }, score: 0, logo: '' };
  const data = (team: string, guild?: Guild) => ({
    play: { eventId: 1, periodDescriptor: { number: 1, periodType: 'REG' }, timeRemaining: '10:00', details: {} },
    homeTeam: uta, awayTeam: stl, scoringTeamAbbrev: team, scoringTeamLogo: 'https://example.com/a.png', guild, primaryTeam: 'UTA',
  }) as unknown as GoalCardData;
  const g = guildWith('lamp2');
  test('three lamps on both sides for either team; no custom emojis: siren', () => {
    const title = (d: GoalCardData) => buildGoalCard(d, 'off').embed.data.title!;
    assert.match(title(data('UTA', g)), /^(<a:lamp2:1>){3} Mammoth .* Goal (<a:lamp2:1>){3}$/);
    assert.match(title(data('STL', g)), /^(<a:lamp2:1>){3} Blues .* Goal (<a:lamp2:1>){3}$/);
    assert.match(title(data('UTA')), /🚨 Mammoth .* Goal 🚨/);
  });
});

describe('final card win line', () => {
  const box = (us: number, them: number) => ({
    id: 1, gameState: 'FINAL',
    homeTeam: { id: 59, abbrev: 'UTA', logo: '', score: us, sog: 30 }, awayTeam: { id: 19, abbrev: 'STL', logo: '', score: them, sog: 20 },
    periodDescriptor: { number: 4, periodType: 'OT' },
  }) as unknown as BoxscoreResponse;
  const g = guildWith('tusks2');
  const corner = (...a: Parameters<typeof buildFinalCard>) => buildFinalCard(...a).embed.data.thumbnail?.url ?? '';
  test('Tusks Up in the corner, only on our win and never with spoilers hidden', () => {
    assert.equal(corner(box(3, 2), 'off', g, 'UTA'), 'https://cdn.discordapp.com/emojis/1.webp?size=128&animated=true');
    for (const args of [[box(2, 3), 'off', g, 'UTA'], [box(3, 2), 'off', g, 'STL'], [box(3, 2), 'off', undefined, 'UTA'], [box(3, 2), 'wrap_scores', g, 'UTA']] as Parameters<typeof buildFinalCard>[]) {
      assert.doesNotMatch(corner(...args), /emojis/);
    }
  });
});

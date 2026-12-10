import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PAL_ROLES, planPalToggle, resolvePalRole } from './palRoles.js';

const [pos, prag, neg] = PAL_ROLES;

describe('resolvePalRole', () => {
  test('keys, short forms, colors, and the full role name', () => {
    assert.equal(resolvePalRole('positivity'), pos);
    assert.equal(resolvePalRole('PRAG'), prag);
    assert.equal(resolvePalRole('neg'), neg);
    assert.equal(resolvePalRole('gold'), neg);
    assert.equal(resolvePalRole('Vegas gold'), neg);
    assert.equal(resolvePalRole('gray-blue'), prag);
    assert.equal(resolvePalRole('gray indigo'), prag);
    assert.equal(resolvePalRole('Positivity Pal'), pos);
    assert.equal(resolvePalRole('pragma'), prag);
  });

  test('unknown or too short is null', () => {
    assert.equal(resolvePalRole('mod'), null);
    assert.equal(resolvePalRole('p'), null);
    assert.equal(resolvePalRole(''), null);
    assert.equal(resolvePalRole('pal'), null);
  });
});

describe('planPalToggle', () => {
  test('no pal role: adds it', () => {
    assert.deepEqual(planPalToggle([], pos), { add: pos, remove: [] });
  });

  test('a different one: switches', () => {
    assert.deepEqual(planPalToggle(['negativity'], pos), { add: pos, remove: [neg] });
  });

  test('the same one: takes it off', () => {
    assert.deepEqual(planPalToggle(['positivity'], pos), { add: null, remove: [pos] });
  });

  test('somehow holding several: ends with one, or none', () => {
    assert.deepEqual(planPalToggle(['positivity', 'negativity'], prag), { add: prag, remove: [pos, neg] });
    assert.deepEqual(planPalToggle(['positivity', 'negativity'], neg), { add: null, remove: [pos, neg] });
  });

  test('stacked highest first: positivity, pragmatism, negativity', () => {
    assert.deepEqual(PAL_ROLES.map(p => p.key), ['positivity', 'pragmatism', 'negativity']);
  });
});

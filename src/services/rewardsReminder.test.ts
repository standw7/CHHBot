import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { initialRewardsSchedule, dueRewardsSlot, REWARDS_PING_INTERVAL_MS, dailyCheckInStatus, DAILY_CHECKIN_HOUR } from './rewardsReminder.js';

const MIN = 60_000;
const SCHEDULED = Date.parse('2026-10-10T01:00:00Z');

describe('initialRewardsSchedule', () => {
  test('before the listed start: anchors at the start, first ping at 0:00', () => {
    const s = initialRewardsSchedule(SCHEDULED, SCHEDULED - 10 * MIN);
    assert.deepEqual(s, { anchorAt: SCHEDULED, lastSlot: -1 });
    assert.equal(dueRewardsSlot(s, SCHEDULED - 1_000), null);
    assert.equal(dueRewardsSlot(s, SCHEDULED), 0);
  });

  test('started within 5 min after a mark (restart): that mark still pings', () => {
    const now = SCHEDULED + 3 * MIN;
    const s = initialRewardsSchedule(SCHEDULED, now);
    assert.deepEqual(s, { anchorAt: SCHEDULED, lastSlot: -1 });
    assert.equal(dueRewardsSlot(s, now), 0);
  });

  test('joined late: anchors at the listed start and skips stale marks', () => {
    const now = SCHEDULED + 20 * MIN;
    const s = initialRewardsSchedule(SCHEDULED, now);
    assert.deepEqual(s, { anchorAt: SCHEDULED, lastSlot: 0 });
    assert.equal(dueRewardsSlot(s, now), null);
  });

  test('joined late after the 1:30 mark: 1:30 is skipped too', () => {
    const now = SCHEDULED + 100 * MIN;
    const s = initialRewardsSchedule(SCHEDULED, now);
    assert.equal(s.lastSlot, 2);
    assert.equal(dueRewardsSlot(s, now), null);
  });
});

describe('dueRewardsSlot', () => {
  const run = (from: number, to: number) => {
    let s = initialRewardsSchedule(SCHEDULED, from);
    const fired: number[] = [];
    for (let t = from; t <= to; t += 10_000) {
      const slot = dueRewardsSlot(s, t);
      if (slot !== null) {
        fired.push((t - SCHEDULED) / MIN);
        s = { ...s, lastSlot: slot };
      }
    }
    return fired;
  };

  test('tracked from pre-game: pings at the listed start, then every 45 min (not puck drop)', () => {
    assert.deepEqual(run(SCHEDULED - 30 * MIN, SCHEDULED + 150 * MIN), [0, 45, 90, 135]);
  });

  test('joined 20 min in: pings only at 0:45, 1:30, 2:15', () => {
    assert.deepEqual(run(SCHEDULED + 20 * MIN, SCHEDULED + 150 * MIN), [45, 90, 135]);
  });

  test('never due before the anchor', () => {
    assert.equal(dueRewardsSlot({ anchorAt: SCHEDULED, lastSlot: -1 }, SCHEDULED - 46 * MIN), null);
  });

  test('not due one second before a mark, due exactly at it', () => {
    const s = { anchorAt: SCHEDULED, lastSlot: 0 };
    assert.equal(dueRewardsSlot(s, SCHEDULED + REWARDS_PING_INTERVAL_MS - 1_000), null);
    assert.equal(dueRewardsSlot(s, SCHEDULED + REWARDS_PING_INTERVAL_MS), 1);
  });

  test('downtime across several marks sends one ping for the latest mark', () => {
    const s = { anchorAt: SCHEDULED, lastSlot: 0 };
    assert.equal(dueRewardsSlot(s, SCHEDULED + 100 * MIN), 2);
  });

  test('interval is 45 minutes', () => {
    assert.equal(REWARDS_PING_INTERVAL_MS, 45 * MIN);
  });
});

describe('dailyCheckInStatus', () => {
  const WINDOW = { start: '2026-09-29', end: '2027-04-10' };

  test('reminder hour is 5pm', () => {
    assert.equal(DAILY_CHECKIN_HOUR, 17);
  });

  test('before 5pm local → not yet', () => {
    assert.equal(dailyCheckInStatus(16, '2026-10-05', WINDOW), 'not_yet');
  });

  test('5pm or later in the season window → due', () => {
    assert.equal(dailyCheckInStatus(17, '2026-10-05', WINDOW), 'due');
    assert.equal(dailyCheckInStatus(23, '2026-10-05', WINDOW), 'due');
  });

  test('window edges are inclusive', () => {
    assert.equal(dailyCheckInStatus(17, '2026-09-29', WINDOW), 'due');
    assert.equal(dailyCheckInStatus(17, '2027-04-10', WINDOW), 'due');
  });

  test('outside the window → needs a playoff check', () => {
    assert.equal(dailyCheckInStatus(17, '2027-04-20', WINDOW), 'check_playoffs');
    assert.equal(dailyCheckInStatus(17, '2026-07-01', WINDOW), 'check_playoffs');
  });
});

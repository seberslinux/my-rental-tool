const test = require('node:test');
const assert = require('node:assert/strict');
const { highlights } = require('../src/services/analytics-highlights');

const month = (m, total) => ({ month: `2026-${m}`, total });
const last = (m, total) => ({ month: `2025-${m}`, total });
const full = (m, rate) => ({ month: `2026-${m}`, occupancy_rate: rate });
const arrivals = (...n) => n.map((bookings_starting, day) => ({ day, bookings_starting }));
const EVEN = arrivals(2, 2, 2, 2, 2, 2, 2);
const run = (over) => highlights({ months: [], prior: [], occupancy: [], arrivals: EVEN, houses: 1, today: '2026-12-22', ...over });

test('the newest month most of which is known is set against last year', () => {
  const months = [month('11', 80), month('12', 116)];
  const prior = [last('11', 100), last('12', 100)];
  const occupancy = [full('11', 90), full('12', 90)];
  assert.deepEqual(run({ months, prior, occupancy })[0], { kind: 'month', month: '2026-12', total: 116, last_year: 100, change_pct: 16 });
  // Early in the month it is still filling up, so the one before speaks.
  assert.equal(run({ months, prior, occupancy, today: '2026-12-10' })[0].change_pct, -20);
});

test('no comparison without a last year, and a small one is no change', () => {
  const occupancy = [full('12', 90)];
  assert.deepEqual(run({ months: [month('12', 100)], occupancy }), []);
  assert.equal(run({ months: [month('12', 103)], prior: [last('12', 100)], occupancy })[0].change_pct, 0);
});

test('the longest run of quiet months, over all the houses', () => {
  const months = ['06', '07', '08', '09', '10'].map((m) => month(m, 100));
  const occupancy = [
    full('06', 100), full('06', 60), full('07', 90), full('07', 10),
    full('08', 20), full('08', 10), full('09', 40), full('09', 10), full('10', 20)];
  const [h] = run({ months, prior: [last('08', 200), last('09', 100), last('10', 100)], occupancy, houses: 2 }).filter((x) => x.kind === 'quiet');
  assert.deepEqual(h, { kind: 'quiet', from: '2026-08', to: '2026-10', total: 300, change_pct: -25, occupancy: 17 });
});

test('few nights that earned more than last year are not called weak', () => {
  const months = [month('03', 300), month('04', 100)];
  const occupancy = [full('03', 20), full('04', 90)];
  assert.deepEqual(run({ months, prior: [last('03', 200)], occupancy }), []);
});

test('months still to come are not called quiet', () => {
  const months = ['10', '11', '12'].map((m) => month(m, 0));
  assert.deepEqual(run({ months, occupancy: [full('10', 90)], today: '2026-11-05' }), []);
});

test('arrival days only when they stand out, and only with enough stays', () => {
  assert.deepEqual(run({}), []);
  assert.deepEqual(run({ arrivals: arrivals(1, 6, 1, 1, 1, 5, 1) }), [{ kind: 'arrivals', days: [1, 5], count: 11, of: 16 }]);
  assert.deepEqual(run({ arrivals: arrivals(0, 3, 0, 0, 0, 2, 0) }), []);
});

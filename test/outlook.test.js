const test = require('node:test');
const assert = require('node:assert/strict');
const o = require('../src/services/outlook');
const { checked } = require('../src/services/home-summary');
const { wantsAnswer } = require('../src/services/guest-messages');

const TODAY = '2026-12-22';
const house = { id: 1, name: 'Lodge' };
const stay = (check_in, check_out, created_at, extra = {}) =>
  ({ property_id: 1, status: 'confirmed', platform: 'Airbnb', check_in, check_out, created_at, ...extra });

test('late in a month the comparison starts with the next one', () => {
  assert.deepEqual(o.months(TODAY).map((m) => m.key), ['2027-01', '2027-02', '2027-03']);
  assert.deepEqual(o.months('2027-01-03').map((m) => m.key), ['2027-01', '2027-02', '2027-03']);
});

test('last year is counted as it stood on this date, not as it ended', () => {
  const bookings = [
    stay('2025-06-01', '2025-06-04', '2025-05-01'),
    stay('2027-02-01', '2027-02-11', '2026-11-01'),
    stay('2026-02-01', '2026-02-05', '2025-12-01'),
    stay('2026-02-10', '2026-02-20', '2026-01-15'), // booked after this date last year
  ];
  const r = o.againstLastYear({ properties: [house], bookings, today: TODAY });
  const feb = r.months[1];
  assert.deepEqual([feb.booked, feb.last_year, feb.verdict], [10, 4, 'ahead']);
  assert.equal(r.overall.verdict, 'ahead');
});

test('a night is counted once, and cancelled stays and blocks not at all', () => {
  const b = [
    stay('2027-01-01', '2027-01-04', ''), stay('2027-01-02', '2027-01-05', ''),
    stay('2027-01-10', '2027-01-12', '', { status: 'cancelled' }), stay('2027-01-20', '2027-01-22', '', { platform: 'Blocked channel' }),
  ];
  assert.equal(o.nightsBooked(b, '2027-01-01', '2027-02-01'), 4);
});

test('a small difference is no difference', () => {
  assert.equal(o.verdict(43, 41), 'same');
  assert.equal(o.verdict(10, 9), 'same');
  assert.equal(o.verdict(34, 21), 'ahead');
  assert.equal(o.verdict(9, 21), 'behind');
});

test('a house with no last year is not called ahead of it', () => {
  const r = o.againstLastYear({ properties: [house], bookings: [stay('2027-01-01', '2027-01-09', '2026-12-01')], today: TODAY });
  assert.equal(r.overall.verdict, null);
  assert.match(o.inWords({ lastYear: r }).text, /no bookings from a year ago/);
});

test('income compares the same days of both years, and says nothing in January', () => {
  const b = [
    stay('2025-01-02', '2025-01-04', '', { converted_total_price: 2000 }),
    stay('2025-12-24', '2025-12-28', '', { converted_total_price: 90000 }), // after this date last year
    stay('2026-03-01', '2026-03-03', '', { converted_total_price: 2500 }),
  ];
  const r = o.incomeSoFar({ bookings: b, today: TODAY });
  assert.deepEqual([r.change_pct, r.direction], [25, 'up']);
  assert.equal(o.incomeSoFar({ bookings: b, today: '2027-01-20' }), null);
});

test('a month is compared with the same month last year, once most of it is known', () => {
  const b = [
    stay('2024-12-10', '2024-12-12', '', { converted_total_price: 1000 }),
    stay('2025-12-10', '2025-12-12', '', { converted_total_price: 2000 }),
    stay('2026-12-10', '2026-12-12', '', { converted_total_price: 2500 }),
  ];
  assert.deepEqual(o.monthOnMonth({ bookings: b, today: TODAY }), { label: 'December', change_pct: 25, direction: 'up' });
  // Early in January the last month that says anything is December.
  assert.equal(o.monthOnMonth({ bookings: b, today: '2026-01-05' }).change_pct, 100);
  assert.equal(o.monthOnMonth({ bookings: b, today: '2026-11-20' }), null, 'no November last year');
});

test('how full a month ended counts only houses that had guests then', () => {
  const properties = [house, { id: 2, name: 'New' }];
  const bookings = [stay('2025-06-01', '2025-06-04', ''), stay('2026-02-01', '2026-02-15', '2026-01-20')];
  const lastYear = o.againstLastYear({ properties, bookings, today: TODAY });
  assert.equal(o.endedLastYear({ lastYear, bookings }).get('2027-02'), 50);
});

test('under ten points beside similar places is the same', () => {
  assert.equal(o.besideOthers(50, 57), 'same');
  assert.equal(o.besideOthers(71, 50), 'ahead');
  assert.equal(o.besideOthers(13, 45), 'behind');
  assert.equal(o.besideOthers(13, null), null);
});

const rate = (date, min_stay = 2, available = 1) => ({ property_id: 1, date, min_stay, available, price: 3000 });

test('a gap shorter than the minimum stay is found, a bookable one is not', () => {
  const bookings = [stay('2026-12-24', '2026-12-28', ''), stay('2026-12-29', '2027-01-03', ''), stay('2027-01-05', '2027-01-08', '')];
  const rates = ['2026-12-28', '2027-01-03', '2027-01-04'].map((d) => rate(d));
  const gaps = o.tooShortToBook({ properties: [house], bookings, rates, today: TODAY });
  assert.deepEqual(gaps.map((g) => [g.date, g.nights, g.min_stay]), [['2026-12-28', 1, 2]]);
});

test('a gap beside a block counts; a closed night and an open end do not', () => {
  const bookings = [stay('2026-12-24', '2026-12-28', '')];
  const blocks = [{ property_id: 1, date: '2026-12-29', end_date: '2026-12-31' }];
  const at = (r) => o.tooShortToBook({ properties: [house], bookings, blocks, rates: r, today: TODAY }).length;
  assert.equal(at([rate('2026-12-28')]), 1);
  assert.equal(at([rate('2026-12-28', 2, 0)]), 0);
  assert.equal(at([rate('2026-12-28', 1)]), 0);
});

const price = (kind, extra = {}) => ({ kind, week: '2027-02-01', open: 5, yours: 3900, theirs: kind === 'price_down' ? 2700 : 5000, property_id: 1, property: 'Lodge', currency: 'ZAR', ...extra });
const standing = (verdict) => ({ houses: [{ id: 1, months: [{ key: '2027-02', verdict }] }] });

test('a lower price is not suggested for a month that is ahead, nor a higher one behind', () => {
  const kinds = (p, v) => o.worthChanging({ prices: [p], lastYear: standing(v) }).map((s) => s.kind);
  assert.deepEqual(kinds(price('price_down'), 'ahead'), []);
  assert.deepEqual(kinds(price('price_down'), 'same'), ['price_down']);
  assert.deepEqual(kinds(price('price_up'), 'behind'), []);
  assert.deepEqual(kinds(price('price_down', { open: 1 }), 'same'), []);
});

test('never more than three, and what was hidden stays hidden', () => {
  const gaps = [{ key: 'short:1:2026-12-28', property_id: 1, property: 'Lodge', date: '2026-12-28', nights: 1, min_stay: 2 }];
  const prices = [price('price_down'), price('price_down', { week: '2027-02-08' }), price('price_up', { week: '2027-02-15' }), price('price_up', { week: '2027-02-22' })];
  assert.equal(o.worthChanging({ gaps, prices, lastYear: standing('same') }).length, 3);
  assert.deepEqual(o.worthChanging({ gaps, dismissed: new Set(['short:1:2026-12-28']) }), []);
});

test("Claude's text is dropped when it has a number it was not given", () => {
  const facts = { months: [{ month: 'February', booked: 34, last_year: 21 }] };
  assert.ok(checked('You are ahead.\n\nFebruary has 34 nights, against 21.', facts));
  assert.equal(checked('You are ahead.\n\nFebruary is 62% up.', facts), null);
  assert.equal(checked('One line only', facts), null);
});

test('thanks is not a question; a question, a request or a problem is', () => {
  for (const t of ['See you soon!', 'Thanks so much 🙏', '👍', 'Danke, bis bald']) assert.equal(wantsAnswer(t), false, t);
  for (const t of ['Is there wood?', 'Thank you. The geyser is not working', 'We arrive at 5pm', 'Danke! Können wir früher kommen', '']) assert.equal(wantsAnswer(t), true, t);
});

test('ahead overall with one month behind says so', () => {
  const m = (month, booked, last_year) => ({ month, booked, last_year, verdict: o.verdict(booked, last_year) });
  const r = o.inWords({ lastYear: { overall: { booked: 61, last_year: 33, verdict: 'ahead' }, months: [m('January', 13, 25), m('February', 38, 8), m('March', 10, 10)] } });
  assert.equal(r.headline, 'You are ahead of last year, except in January.');
  assert.match(r.text, /January has 13 nights booked against 25 and February has 38 against 8 at this time last year\. March is about the same/);
});

test('the months ahead: booked now, plus what came in after this date last year', () => {
  const paid = (total) => ({ converted_total_price: total });
  const bookings = [
    stay('2025-06-01', '2025-06-04', '2025-05-01', paid(3000)),
    stay('2027-01-05', '2027-01-15', '2026-11-01', paid(20000)),
    stay('2027-01-20', '2027-01-23', '2026-11-01', { platform: 'VRBO', ...paid(0) }),
    stay('2026-01-02', '2026-01-06', '2025-12-01', paid(8000)),   // booked by then already
    stay('2026-01-10', '2026-01-15', '2026-01-04', paid(15000)),  // came in later
    stay('2026-02-01', '2026-03-31', '2026-01-04', paid(20000)),  // two months: not expected again
  ];
  const [jan, feb] = o.monthsAhead({ properties: [house], bookings, today: TODAY });
  assert.deepEqual([jan.month, jan.nights, jan.booked_nights, jan.booked_nights_without_a_price, jan.booked_revenue], ['2027-01', 31, 13, 3, 20000]);
  assert.deepEqual([jan.expected_nights, jan.expected_revenue, jan.has_history], [18, 35000, true]);
  assert.deepEqual([feb.booked_nights, feb.expected_nights, feb.expected_revenue], [0, 0, 0]);
});

test('no month is expected to end on more nights than it has', () => {
  const bookings = [
    stay('2025-06-01', '2025-06-04', '2025-05-01'),
    stay('2027-02-01', '2027-02-26', '2026-11-01', { converted_total_price: 25000 }),
    stay('2026-02-01', '2026-02-20', '2026-01-04', { converted_total_price: 19000 }),
    stay('2027-02-27', '2027-02-28', '2026-11-01', { platform: 'Blocked channel' }),
  ];
  const feb = o.monthsAhead({ properties: [house], bookings, today: TODAY })[1];
  assert.deepEqual([feb.nights, feb.booked_nights, feb.expected_nights], [28, 25, 27]);
  const fresh = o.monthsAhead({ properties: [house], bookings: bookings.slice(1, 2), today: TODAY })[1];
  assert.deepEqual([fresh.has_history, fresh.expected_nights], [false, 25]);
});

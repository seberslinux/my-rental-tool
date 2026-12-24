const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFacts, comparablePrices, writePrices, monthWindows, nightsWithin } = require('../src/services/revenue-advice');

/**
 * The figures Claude is shown. If these are wrong the advice is wrong
 * with great confidence, so the arithmetic is pinned here.
 */

const TODAY = '2026-12-21';
const props = [{ id: 1, name: 'Hill Top Lodge', base_currency: 'ZAR', max_guests: 4 }];
const listings = [
  { id: 10, name: 'Ours', property_id: 1, is_own: true, is_benchmark: false },
  { id: 11, name: "Tal's house", property_id: 1, is_own: false, is_benchmark: true },
  { id: 12, name: 'Sea Song', property_id: 1, is_own: false, is_benchmark: false },
  { id: 13, name: 'Seaforest', property_id: 1, is_own: false, is_benchmark: false },
];

test('the rest of this month, then four whole months', () => {
  const w = monthWindows(TODAY);
  assert.deepEqual(w.map((x) => [x.label, x.from, x.to, x.nights]), [
    ['December 2026', '2026-12-21', '2027-01-01', 11],
    ['January 2027', '2027-01-01', '2027-02-01', 31],
    ['February 2027', '2027-02-01', '2027-03-01', 28],
    ['March 2027', '2027-03-01', '2027-04-01', 31],
    ['April 2027', '2027-04-01', '2027-05-01', 30],
  ]);
  assert.equal(nightsWithin('2027-01-30', '2027-02-03', '2027-02-01', '2027-03-01'), 2, 'only the nights inside the month');
});

test('a month: our bookings, last year, and the competitors side by side', () => {
  const facts = buildFacts({
    today: TODAY, properties: props, listings,
    bookings: [
      { property_id: 1, check_in: '2027-02-10', check_out: '2027-02-14', status: 'confirmed', price_per_night: 3000, created_at: '2026-12-15' },
      { property_id: 1, check_in: '2027-02-20', check_out: '2027-02-22', status: 'cancelled', price_per_night: 3000, created_at: '2026-12-15' },
      { property_id: 1, check_in: '2025-10-01', check_out: '2025-10-03', status: 'confirmed', price_per_night: 2500, created_at: '2025-09-01' },
      { property_id: 1, check_in: '2026-02-01', check_out: '2026-02-08', status: 'confirmed', price_per_night: 2500, created_at: '2025-11-01' },
      { property_id: 1, check_in: '2026-02-10', check_out: '2026-02-26', status: 'confirmed', price_per_night: 2000, created_at: '2026-01-20' },
      { property_id: 1, check_in: '2025-12-24', check_out: '2025-12-29', status: 'confirmed', price_per_night: 4000, created_at: '2025-12-01' },
      { property_id: 1, check_in: '2026-01-02', check_out: '2026-01-20', status: 'confirmed', platform: 'Blocked channel', price_per_night: 0, created_at: '2025-12-01' },
      { property_id: 1, check_in: '2027-02-02', check_out: '2027-02-04', status: 'confirmed', platform: 'Blocked channel', price_per_night: 0, created_at: '2026-12-15' },
    ],
    blocks: [{ property_id: 1, date: '2027-02-01', end_date: '2027-02-03' }],
    rates: [
      { property_id: 1, date: '2027-02-05', price: 2400, min_stay: 2, available: 1 },
      { property_id: 1, date: '2027-02-06', price: 2800, min_stay: 2, available: 1 },
      { property_id: 1, date: '2027-02-11', price: 9999, min_stay: 2, available: 0 },
    ],
    peerCalendar: [
      { listing_id: 10, month: '2027-02', nights: 28, taken: 7 },
      { listing_id: 11, month: '2027-02', nights: 28, taken: 21 },
      { listing_id: 12, month: '2027-02', nights: 28, taken: 14 },
      { listing_id: 13, month: '2027-02', nights: 28, taken: 0 },
    ],
    peerPrices: [
      { listing_id: 10, month: '2027-02', nightly: 4200 },
      { listing_id: 11, month: '2027-02', nightly: 5000 },
      { listing_id: 12, month: '2027-02', nightly: 3600 },
    ],
    peerNewlyTaken: [{ listing_id: 11, month: '2027-02', nights: 5 }],
    autoPricing: [{ property_id: 1, mode: 'suggest', floor: 2000, ceiling: 6000 }],
    holidays: [{ start: '2027-03-21', end: '2027-03-21', name: 'Human Rights Day', label: 'South Africa' }],
  });

  const house = facts.properties[0];
  assert.equal(house.benchmark, "Tal's house");
  assert.equal(house.competitors_watched, 3);
  assert.deepEqual(house.automatic_pricing, { mode: 'suggest', lowest_smoobu_rate: 2000, highest_smoobu_rate: 6000 });

  const feb = house.months.find((m) => m.month === 'February 2027');
  assert.equal(feb.booked_nights, 4, 'the cancelled booking does not count');
  assert.equal(feb.blocked_nights, 3, 'closed dates count once, however they arrive');
  assert.equal(feb.open_nights, 21);
  assert.equal(feb.occupancy_pct, 16, '4 of the 25 nights that can be sold');
  assert.equal(feb.booked_revenue, 12000);
  assert.equal(feb.nights_booked_in_last_14_days, 4);
  assert.deepEqual(feb.booked_by_this_day_last_year, { booked_nights: 7, occupancy_pct: 25, average_nightly: 2500 }, 'not what was booked after this day last year');
  assert.equal(facts.properties[0].months[0].booked_by_this_day_last_year.booked_nights, 5, 'the rest of December against the same days');
  assert.deepEqual(feb.smoobu_rate_open_nights, { average: 2600, lowest: 2400, highest: 2800 }, 'only nights still open');
  assert.equal(feb.minimum_stay_open_nights, 2);

  assert.equal(feb.airbnb.our_nights_taken_pct, 25);
  assert.equal(feb.airbnb.competitors_median_taken_pct, 50);
  assert.equal(feb.airbnb.competitors_fuller_than_us, 2);
  assert.equal(feb.airbnb.benchmark_taken_pct, 75);
  assert.equal(feb.airbnb.our_asking_nightly, 4200);
  assert.equal(feb.airbnb.competitors_median_asking_nightly, 4300);
  assert.deepEqual(feb.airbnb.competitors_asking_range, { lowest: 3600, highest: 5000 });
  assert.equal(feb.airbnb.competitors_median_nights_newly_taken_last_14_days, 0);

  const jan = house.months.find((m) => m.month === 'January 2027');
  assert.deepEqual(jan.booked_by_this_day_last_year, { booked_nights: 0, occupancy_pct: 0, average_nightly: null }, 'closed dates are not bookings');
  const fresh = buildFacts({ today: TODAY, properties: props, bookings: [{ property_id: 1, check_in: '2026-02-01', check_out: '2026-02-08', status: 'confirmed', price_per_night: 2500, created_at: '2025-11-01' }] });
  assert.equal(fresh.properties[0].months[2].booked_by_this_day_last_year, null, 'a house with no guests by then has no comparison');
  assert.equal(jan.airbnb.competitors_median_taken_pct, null);
  assert.equal(JSON.stringify(facts).includes('guest'), false, 'no guest details go to Claude');
});

test('a booking without a price counts as booked, not as a night at R0', () => {
  const stay = (check_in, check_out, price_per_night, created_at) => ({ property_id: 1, check_in, check_out, status: 'confirmed', platform: price_per_night ? 'Airbnb' : 'VRBO', price_per_night, created_at });
  const { properties } = buildFacts({ today: TODAY, properties: props, bookings: [
    stay('2027-02-01', '2027-02-05', 3400, '2026-12-01'), stay('2027-02-12', '2027-02-18', 0, '2026-12-14'),
    stay('2025-10-01', '2025-10-03', 2000, '2025-09-01'), stay('2026-02-01', '2026-02-03', 3000, '2025-11-01'), stay('2026-02-05', '2026-02-09', 0, '2025-11-01'),
  ] });
  const feb = properties[0].months[2];
  assert.equal(feb.booked_nights, 10);
  assert.equal(feb.booked_average_nightly, 3400);
  assert.equal(feb.booked_nights_without_a_price, 6);
  assert.deepEqual(feb.booked_by_this_day_last_year, { booked_nights: 6, occupancy_pct: 21, average_nightly: 3000 });
});

test('the next three days: what is waiting, with no guest names', () => {
  const { nextDaysFrom } = require('../src/services/revenue-advice');
  const out = nextDaysFrom({
    needs: [
      { key: 'unanswered:4', title: 'Svisi has not answered about Hill Top Lodge', subtitle: 'Cleaning today', sortAt: 0 },
      { key: 'health:1:markup_short_booking', title: 'Booking.com pays out under your base', sortAt: 0 },
      { key: 'issue:4', title: 'Leak at kitchen sink', subtitle: 'Hill Top Lodge', sortAt: 0 },
      { title: 'The loft has no cleaner', subtitle: 'In 9 days', sortAt: 9, tone: 'red' },
    ],
    upcoming: [
      { kind: 'out', property: 'Hill Top Lodge', date: '2026-12-21', time: '10:00', sortAt: 0, guest: 'Sandra Gore', cleaner: { name: 'Svisi', status: 'pending' } },
      { kind: 'in', property: 'The loft', date: '2026-12-23', time: '15:00', sortAt: 2, guest: 'Sam Guestson', nights: 3, guests: 2 },
      { kind: 'in', property: 'The loft', date: '2026-12-30', time: '15:00', sortAt: 9, guest: 'Later Person' },
    ],
    summary: { risks: [{ key: 'unsold14' }, { key: 'balance:3' }] },
  }, 2);
  assert.deepEqual(out.needs_doing.map((n) => n.what), ['Leak at kitchen sink'], 'only what falls in three days, without the warnings nobody acts on');
  assert.equal(out.arrivals_and_departures.length, 2);
  assert.equal(out.arrivals_and_departures[0].cleaner, 'Svisi', 'who is coming, not whether they answered');
  assert.equal(out.guest_conversations_waiting_for_a_reply, 2);
  assert.equal(out.money_at_risk, 1);
  assert.doesNotMatch(JSON.stringify(out), /Gore|Guestson|Sandra|Later/, 'no guest names');
});

test('quotes over different stays are put on the same two nights', () => {
  const fees = { 10: 500, 11: 1000 };
  const prices = comparablePrices([
    { listing_id: 10, month: '2027-02', nightly: 3250, nights: 2 },
    { listing_id: 11, month: '2027-02', nightly: 3200, nights: 5 },
  ], (id) => fees[id] ?? null);
  assert.deepEqual(prices, [
    { listing_id: 10, month: '2027-02', nightly: 3250 },
    { listing_id: 11, month: '2027-02', nightly: 3500 },
  ], 'the five-night quote looked cheaper only because its cleaning was spread further');
});

test('a price to try is written with the rate to type into Smoobu', () => {
  const houses = [
    { name: 'Hill Top Lodge', currency: 'ZAR', markup: 20.5, cleaning: 500 },
    { name: 'New House', currency: 'ZAR', markup: 0, cleaning: null },
  ];
  assert.equal(writePrices('- February: raise to {{Hill Top Lodge|3504}}.', houses), '- February: raise to R3,504 on Airbnb (R2,700 in Smoobu).');
  assert.equal(writePrices('{{hill top lodge|R3,300-3,504}}', houses), 'R3,300 to R3,504 on Airbnb (R2,530 to R2,700 in Smoobu)');
  assert.equal(writePrices('{{New House|3000}}', houses), 'R3,000 on Airbnb', 'no guess without a markup and cleaning fee');
  assert.equal(writePrices('{{Elsewhere|3000}} and R4,000', houses), 'R3,000 on Airbnb and R4,000');
});

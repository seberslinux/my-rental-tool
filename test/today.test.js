const test = require('node:test');
const assert = require('node:assert/strict');
const { buildToday } = require('../src/services/today');

/**
 * The three cases where the old home screen disagreed with itself.
 *
 * It answered "does this checkout have a cleaner" in four places, each
 * looking at the data its own way, and they contradicted each other on
 * the same screen. These fixtures are the shapes that broke it.
 */

const props = [{ id: 1, name: 'Hill Top Lodge', clean_fresh_nights: 3 }];
const TODAY = '2026-08-10';
const stay = (o) => ({ status: 'confirmed', platform: 'Airbnb', property_id: 1, ...o });
const job = (o) => ({ property_id: 1, status: 'confirmed', ...o });

test('a real cleaner on the day counts, even beside an empty row', () => {
  // The reported bug. Francesca had accepted; a row left behind by a
  // deleted cleaner sat on the same day; the board keyed jobs by
  // property+date in a Map, so one hid the other and "No cleaner" won.
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [stay({ smoobu_id: 1, check_in: '2026-08-08', check_out: TODAY })],
    jobs: [
      job({ id: 1, cleaning_date: TODAY, cleaner_id: 5, cleaner_name: 'Francesca' }),
      job({ id: 2, cleaning_date: TODAY, cleaner_id: null, cleaner_name: null, status: 'pending' }),
    ],
  });

  const row = out.upcoming.find((b) => b.kind === 'out');
  assert.equal(row.cleaner.name, 'Francesca');
  assert.equal(out.needs.filter((n) => n.key.startsWith('unstaffed')).length, 0,
    'and it is not also listed as needing somebody');
});

test('a declined job is not cover', () => {
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [stay({ smoobu_id: 2, check_in: '2026-08-08', check_out: TODAY })],
    jobs: [job({ id: 3, cleaning_date: TODAY, cleaner_id: 5, cleaner_name: 'Jane', status: 'declined' })],
  });
  assert.equal(out.upcoming.find((b) => b.kind === 'out').cleaner, null);
  assert.equal(out.needs.filter((n) => n.key.startsWith('unstaffed')).length, 1);
});

test('accepted, then marked unavailable, is raised rather than looking covered', () => {
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [stay({ smoobu_id: 3, check_in: '2026-08-08', check_out: TODAY })],
    jobs: [job({ id: 4, cleaning_date: TODAY, cleaner_id: 5, cleaner_name: 'Jane' })],
    isFree: () => false,
  });
  const clash = out.needs.find((n) => n.key.startsWith('clash'));
  assert.ok(clash);
  assert.match(clash.title, /can no longer clean/);
});

test('one checkout with nobody produces exactly one thing to do', () => {
  // The old screen produced three: a badge, an attention row, and a day
  // sheet warning.
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [stay({ smoobu_id: 4, check_in: '2026-08-08', check_out: TODAY })],
    jobs: [],
  });
  assert.equal(out.needs.filter((n) => n.key.startsWith('unstaffed')).length, 1);
});

test('needs are ordered by when they bite, not by kind', () => {
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [
      stay({ smoobu_id: 5, check_in: '2026-08-01', check_out: '2026-08-12' }),
      stay({ smoobu_id: 6, check_in: '2026-08-05', check_out: TODAY }),
    ],
    jobs: [],
    horizonDays: 3,
  });
  const dates = out.needs.map((n) => n.sortAt);
  assert.deepEqual(dates, [...dates].sort((a, b) => a - b));
});

test('a property nobody is arriving at raises nothing', () => {
  const out = buildToday({ properties: props, today: TODAY, stays: [], jobs: [] });
  assert.deepEqual(out.needs, []);
  assert.deepEqual(out.upcoming, []);
});

test('blocked nights are not a checkout', () => {
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [stay({ smoobu_id: 7, check_in: '2026-08-08', check_out: TODAY, platform: 'Blocked channel auto' })],
    jobs: [],
  });
  assert.deepEqual(out.upcoming, [], 'nobody slept there, nobody is leaving');
});

// --- the tense of a checkout ---------------------------------------------

test('once the guests have gone, it stops saying they are leaving', () => {
  // "Checks out today" sat on the screen all afternoon, hours after the
  // guest had left: future tense for something already done, which made
  // the one urgent row on the page read like a plan.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Gracey', check_in: '2026-08-07', check_out: '2026-08-10',
  }];

  const morning = buildToday({ properties, stays, today: '2026-08-10', now: '08:30' });
  const unstaffedM = morning.needs.find((n) => n.key.startsWith('unstaffed:'));
  assert.equal(unstaffedM.title, 'The loft has no cleaner');
  assert.equal(unstaffedM.subtitle, 'Guests leave today');

  const afternoon = buildToday({ properties, stays, today: '2026-08-10', now: '15:00' });
  const unstaffedA = afternoon.needs.find((n) => n.key.startsWith('unstaffed:'));
  assert.equal(unstaffedA.subtitle, 'Guests have left — it is dirty now');
});

test('a property that is already dirty sorts above one that will be', () => {
  const properties = [
    { id: 1, name: 'The loft', check_out_time: '10:00' },
    { id: 2, name: 'Hill Top Lodge', check_out_time: '10:00' },
  ];
  const stays = [
    // Leaves tomorrow — still in the future.
    { smoobu_id: 'b', property_id: 2, status: 'confirmed', platform: 'Airbnb',
      guest_name: 'Siba', check_in: '2026-08-08', check_out: '2026-08-11' },
    // Left this morning.
    { smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
      guest_name: 'Gracey', check_in: '2026-08-07', check_out: '2026-08-10' },
  ];

  const { needs } = buildToday({ properties, stays, today: '2026-08-10', now: '15:00' });
  const unstaffed = needs.filter((n) => n.key.startsWith('unstaffed:'));
  assert.equal(unstaffed[0].title, 'The loft has no cleaner', 'dirty now comes first');
  assert.equal(unstaffed[1].title, 'Hill Top Lodge has no cleaner');
});

test('without a clock it does not guess that anybody has left', () => {
  // buildToday is called in tests and from the cron without a time; the
  // safe reading is the one that does not claim something has happened.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Gracey', check_in: '2026-08-07', check_out: '2026-08-10',
  }];
  const { needs } = buildToday({ properties, stays, today: '2026-08-10' });
  assert.equal(needs.find((n) => n.key.startsWith('unstaffed:')).subtitle, 'Guests leave today');
});

test('every row names its own property', () => {
  // A row read on its own used to be meaningless — "Nobody is cleaning
  // this" needs the line underneath it to mean anything, and the tab
  // badge that counts these has no line underneath.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Gracey', check_in: '2026-08-07', check_out: '2026-08-10',
  }];
  const issues = [{ id: 7, property_id: 1, title: 'Shower head dripping' }];
  const { needs } = buildToday({ properties, stays, issues, today: '2026-08-10', now: '15:00' });

  needs.forEach((n) => {
    assert.match(n.title, /The loft/, `"${n.title}" does not say which property`);
  });
});

test('the board says a guest has left, not that they are leaving', () => {
  // The row under "Needs you" was corrected; this one still read
  // "Check-out · today" for the same guest who had already gone.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Gracey', check_in: '2026-08-07', check_out: '2026-08-10',
  }];
  const morning = buildToday({ properties, stays, today: '2026-08-10', now: '08:30' });
  assert.equal(morning.upcoming.find((b) => b.kind === 'out').when, 'today');

  const afternoon = buildToday({ properties, stays, today: '2026-08-10', now: '15:00' });
  assert.equal(afternoon.upcoming.find((b) => b.kind === 'out').when, 'already left');
});

// --- one row per property ------------------------------------------------

test('a property row carries the state, the guest and the cleaner together', () => {
  // Three sections used to answer a third of this each, a page apart.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Gracey', check_in: '2026-08-07', check_out: '2026-08-14',
  }];
  const jobs = [{
    id: 1, property_id: 1, cleaning_date: '2026-08-14', cleaner_id: 5,
    cleaner_name: 'Jane', status: 'confirmed',
  }];

  const { properties: rows } = buildToday({
    properties, stays, jobs, today: '2026-08-10', now: '12:00',
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'The loft');
  assert.equal(rows[0].guest.name, 'Gracey', 'who is in it');
  assert.equal(rows[0].guest.leaving_today, false);
  assert.equal(rows[0].cleaner.name, 'Jane', 'who cleans it next');
  assert.equal(rows[0].cleaner.date, '2026-08-14');
});

test('a guest who has already gone is not still staying there', () => {
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Gracey', check_in: '2026-08-07', check_out: '2026-08-10',
  }];

  const morning = buildToday({ properties, stays, today: '2026-08-10', now: '08:00' });
  assert.equal(morning.properties[0].guest.name, 'Gracey', 'still theirs until they leave');
  assert.equal(morning.properties[0].guest.leaving_today, true);

  const afternoon = buildToday({ properties, stays, today: '2026-08-10', now: '15:00' });
  assert.equal(afternoon.properties[0].guest, null, 'they have gone');
});

test('a declined job is not offered as the next cleaner', () => {
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const jobs = [{
    id: 1, property_id: 1, cleaning_date: '2026-08-12', cleaner_id: 5,
    cleaner_name: 'Jane', status: 'declined',
  }];
  const { properties: rows } = buildToday({ properties, jobs, today: '2026-08-10' });
  assert.equal(rows[0].cleaner, null, 'she said no');
});

test('the forward window is a week, not two days', () => {
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Later', check_in: '2026-08-15', check_out: '2026-08-18',
  }];
  const { upcoming } = buildToday({ properties, stays, today: '2026-08-10' });
  assert.equal(upcoming.length, 1, 'an arrival five days out is worth planning for');
  assert.equal(upcoming[0].kind, 'in');
});

test('a checkout a week out is planning, not something that needs you', () => {
  // The forward list looks seven days ahead. "Needs you" must not, or
  // widening one window silently fills the other with things that are
  // not urgent — a checkout in a week beside a property already dirty.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Later', check_in: '2026-08-10', check_out: '2026-08-17',
  }];
  const { needs, upcoming } = buildToday({ properties, stays, today: '2026-08-10' });

  assert.equal(upcoming.filter((u) => u.kind === 'out').length, 1, 'still worth planning for');
  assert.equal(
    needs.filter((n) => n.key.startsWith('unstaffed')).length, 0,
    'but not something to do today'
  );
});

// --- what is left to sell ------------------------------------------------

test('the money band counts the nights nobody has bought yet', () => {
  // The old home screen showed gross revenue and average nightly rate —
  // report numbers, already on Analytics. What this page is for is what
  // to do next, and that is the unsold nights.
  const properties = [
    { id: 1, name: 'The loft', check_out_time: '10:00' },
    { id: 2, name: 'Hill Top Lodge', check_out_time: '10:00' },
  ];
  // One booking, 4 nights, in the next fortnight.
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'G', check_in: '2026-08-12', check_out: '2026-08-16',
    total_price: 4000,
  }];

  const { money } = buildToday({ properties, stays, today: '2026-08-10' });

  assert.equal(money.capacity_30, 60, 'two properties, thirty nights each');
  assert.equal(money.open_nights_30, 56, '60 less the 4 sold');
  assert.equal(money.occupancy_30, 7, '4/60 rounded');
  assert.equal(money.capacity_14, 28);
  assert.equal(money.open_nights_14, 24);
  assert.equal(money.booked_revenue_30, 4000, 'committed by an arrival in the window');
});

test('a block is not a sale', () => {
  // Nights taken off sale are not revenue and must not read as occupancy.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'b', property_id: 1, status: 'confirmed', platform: 'Blocked',
    guest_name: 'Blocked', check_in: '2026-08-12', check_out: '2026-08-16',
    total_price: 0,
  }];
  const { money } = buildToday({ properties, stays, today: '2026-08-10' });
  assert.equal(money.open_nights_30, 30, 'still all to sell');
  assert.equal(money.occupancy_30, 0);
});

test('no properties means no money band rather than a divide by zero', () => {
  const { money } = buildToday({ properties: [], today: '2026-08-10' });
  assert.equal(money, null);
});

test('a holiday inside the next 30 days is surfaced, one beyond it is not', () => {
  // Why those nights might sell. A holiday that has already passed, or
  // that falls outside the window the numbers describe, is not a reason
  // to look at a price today.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const holidays = [
    { start: '2026-08-24', end: '2026-08-24', name: 'Heritage Day', label: 'South Africa', kind: 'public' },
    { start: '2026-08-03', end: '2026-09-14', name: 'Summer Holidays', label: 'Bavaria', kind: 'school' },
    { start: '2026-12-25', end: '2026-12-25', name: 'Christmas', label: 'South Africa', kind: 'public' },
    { start: '2026-07-01', end: '2026-07-20', name: 'Past Term', label: 'Hamburg', kind: 'school' },
  ];

  const { money } = buildToday({ properties, holidays, today: '2026-08-10' });

  const names = money.holidays.map((h) => h.name);
  assert.deepEqual(names, ['Summer Holidays', 'Heritage Day'], 'in the window, earliest first');
  assert.ok(!names.includes('Christmas'), 'beyond thirty days');
  assert.ok(!names.includes('Past Term'), 'already over');

  const heritage = money.holidays.find((h) => h.name === 'Heritage Day');
  assert.equal(heritage.label, 'South Africa', 'says whose');
  assert.equal(heritage.days_away, 14);
});

test('a term already running counts as now, not as days away', () => {
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const holidays = [
    { start: '2026-08-03', end: '2026-09-14', name: 'Summer Holidays', label: 'Bavaria', kind: 'school' },
  ];
  const { money } = buildToday({ properties, holidays, today: '2026-08-10' });
  assert.equal(money.holidays.length, 1, 'still running, so still relevant');
  assert.ok(money.holidays[0].days_away < 0, 'it began a week ago');
});

// --- supplies ------------------------------------------------------------

test('supplies are their own section, not something that needs you', () => {
  // Bin liners at the same weight as a checkout with nobody cleaning is
  // how the old attention list buried the things that mattered.
  const out = buildToday({
    properties: props, today: TODAY,
    supplies: [
      { id: 1, property_id: 1, item_name: 'Laundry liquid', quantity: 1,
        created_at: TODAY, added_by_name: 'Moreblessing' },
    ],
  });
  assert.equal(out.supplies.length, 1);
  assert.equal(out.needs.length, 0, 'not in needs you');
});

test('a supply line says what, where, who and when', () => {
  const out = buildToday({
    properties: props, today: TODAY,
    supplies: [
      { id: 7, property_id: 1, item_name: 'Bin liners', quantity: 3, unit: 'rolls',
        notes: 'Large', created_at: '2026-08-08', added_by_name: 'Moreblessing' },
    ],
  });
  const s = out.supplies[0];
  assert.equal(s.item, 'Bin liners');
  assert.equal(s.property, 'Hill Top Lodge');
  assert.equal(s.who, 'Moreblessing');
  assert.equal(s.amount, '3 rolls');
  assert.equal(s.notes, 'Large');
  assert.equal(s.asked, '2d ago');
});

test('a quantity of one is not worth saying', () => {
  // "1 " in front of every line is noise, and the unit rarely says
  // anything on its own.
  const out = buildToday({
    properties: props, today: TODAY,
    supplies: [{ id: 2, property_id: 1, item_name: 'Dishwasher tablets', quantity: 1, created_at: TODAY }],
  });
  assert.equal(out.supplies[0].amount, '');
});

test('nothing asked for means an empty list, which the screen does not draw', () => {
  const out = buildToday({ properties: props, today: TODAY });
  assert.deepEqual(out.supplies, []);
});

/* ---------------------------------------------------------------------- *
 * From the home-page review
 * ---------------------------------------------------------------------- */

test('blocked nights are reported beside the open ones, not hidden in them', () => {
  // "21 open" over-promised by every blocked night. The open count keeps
  // its meaning — a block is not a sale — and the block is said as well.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'b', property_id: 1, status: 'confirmed', platform: 'Blocked channel',
    guest_name: '', check_in: '2026-08-12', check_out: '2026-08-15', total_price: 0,
  }];
  const { money } = buildToday({ properties, stays, today: '2026-08-10' });
  assert.equal(money.open_nights_14, 14, 'still unsold');
  assert.equal(money.blocked_nights_14, 3, 'and three of them cannot be sold');
  assert.equal(money.blocked_nights_30, 3);
});

test('the money leads with what you keep, after the channel takes its cut', () => {
  // R4,000 on Booking.com at 15% commission and 2.1% bank charge, with
  // VAT on both: the gross is mostly the channel's business.
  const properties = [{
    id: 1, name: 'The loft', check_out_time: '10:00',
    commission_booking: 15, bank_charge_booking: 2.1, vat_rate: 15,
  }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Booking.com',
    guest_name: 'G', check_in: '2026-08-12', check_out: '2026-08-16', total_price: 4000,
  }];
  const { money } = buildToday({ properties, stays, today: '2026-08-10' });
  assert.equal(money.booked_revenue_30, 4000, 'gross, as before');
  assert.equal(money.kept_30, 3213, '4000 less 19.66%');
});

test('a stay on a channel with no fees on file is counted at its price', () => {
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Direct booking',
    guest_name: 'G', check_in: '2026-08-12', check_out: '2026-08-14', total_price: 3000,
  }];
  const { money } = buildToday({ properties, stays, today: '2026-08-10' });
  assert.equal(money.kept_30, 3000, 'not guessed at');
});

test('the forward list says when, for how long, and which booking', () => {
  const properties = [{ id: 1, name: 'The loft', check_in_time: '15:00', check_out_time: '11:00' }];
  const stays = [{
    smoobu_id: 77, property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Siyanda', check_in: '2026-08-11', check_out: '2026-08-13',
    num_guests: 2, children: 1,
  }];
  const { upcoming } = buildToday({ properties, stays, today: '2026-08-10' });
  const inRow = upcoming.find((u) => u.kind === 'in');
  const outRow = upcoming.find((u) => u.kind === 'out');
  assert.equal(inRow.time, '15:00');
  assert.equal(outRow.time, '11:00', "the property's own checkout time");
  assert.equal(inRow.smoobu_id, 77, 'so a row can open the booking');
  assert.equal(inRow.nights, 2);
  assert.equal(inRow.guests, 3, 'children are guests too');
});

test('a property row knows its booking and what it is worth', () => {
  const properties = [{
    id: 1, name: 'Hill Top Lodge', check_out_time: '10:00',
    commission_airbnb: 15, vat_rate: 15,
  }];
  const stays = [{
    smoobu_id: 501, property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'Hunter', check_in: '2026-08-09', check_out: '2026-08-12', total_price: 6000,
  }];
  const { properties: rows } = buildToday({ properties, stays, today: '2026-08-10' });
  assert.equal(rows[0].guest.smoobu_id, 501);
  assert.equal(rows[0].guest.nights, 3);
  assert.equal(rows[0].guest.kept, 4965, '6000 less 15% and the VAT on it');
});

// --- needs you: the morning check, and putting things away --------------

const loft = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
const health = [{
  property_id: 1, property: 'The loft', status: 'red',
  findings: [
    { key: 'markup_short_airbnb', severity: 'red', title: 'Airbnb pays out under your base at The loft', detail: '95.8% of base.' },
    { key: 'markup_tight_booking', severity: 'amber', title: 'Booking.com barely covers its commission at The loft', detail: '' },
  ],
}];

test("the morning check's reds are in needs you, and its ambers are not", () => {
  const { needs } = buildToday({ properties: loft, healthResults: health, today: '2026-08-10' });
  const keys = needs.map((n) => n.key);
  assert.ok(keys.includes('health:1:markup_short_airbnb'));
  assert.ok(!keys.includes('health:1:markup_tight_booking'), 'worth a look, not a task');
  assert.match(needs.find((n) => n.key === 'health:1:markup_short_airbnb').title, /The loft/);
});

test('an issue that has been put away is off the front page', () => {
  const issues = [{ id: 7, property_id: 1, title: 'Leak at kitchen sink' }];
  const shown = buildToday({ properties: loft, issues, today: '2026-08-10' }).needs;
  assert.equal(shown.length, 1);
  assert.equal(shown[0].dismissible, true);

  const hidden = buildToday({
    properties: loft, issues, today: '2026-08-10',
    dismissed: new Map([['issue:7', 'attention']]),
  }).needs;
  assert.equal(hidden.length, 0);
});

test('a finding put away as amber comes back when it turns red', () => {
  // Living with a tight markup is not agreeing to pay out under base.
  const { needs } = buildToday({
    properties: loft, healthResults: health, today: '2026-08-10',
    dismissed: new Map([['health:1:markup_short_airbnb', 'amber']]),
  });
  assert.ok(needs.find((n) => n.key === 'health:1:markup_short_airbnb'));
});

test('a red put away as red stays away', () => {
  const { needs } = buildToday({
    properties: loft, healthResults: health, today: '2026-08-10',
    dismissed: new Map([['health:1:markup_short_airbnb', 'red']]),
  });
  assert.equal(needs.find((n) => n.key === 'health:1:markup_short_airbnb'), undefined);
});

test('a clean nobody is doing cannot be put away', () => {
  // Solved by sending somebody. Hiding it is how a property goes uncleaned.
  const properties = [{ id: 1, name: 'The loft', check_out_time: '10:00' }];
  const stays = [{
    smoobu_id: 'a', property_id: 1, status: 'confirmed', platform: 'Airbnb',
    guest_name: 'G', check_in: '2026-08-08', check_out: '2026-08-11',
  }];
  const { needs } = buildToday({ properties, stays, today: '2026-08-10' });
  needs.forEach((n) => {
    if (!n.key.startsWith('issue:') && !n.key.startsWith('health:')) {
      assert.notEqual(n.dismissible, true, `${n.key} must stay until somebody acts`);
    }
  });
});

/**
 * The summary at the top of Home, and the list under it speaking up
 * only about this week.
 */
test('the summary says what happens today, what to do and what is at risk', () => {
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [
      stay({ smoobu_id: 31, guest_name: 'Ann', check_in: '2026-08-08', check_out: TODAY }),
      stay({ smoobu_id: 32, guest_name: 'Bo', check_in: '2026-08-22', check_out: '2026-08-24' }),
    ],
    jobs: [job({ id: 1, cleaning_date: TODAY, cleaner_id: 5, cleaner_name: 'Francesca' })],
    balances: [
      { id: 9, property_id: 1, first_name: 'Cy', currency: 'ZAR', balance: 4910, balance_due: '2026-08-05' },
      { id: 10, property_id: 1, first_name: 'Di', currency: 'ZAR', balance: 2000, balance_due: '2026-08-13' },
    ],
  });

  assert.deepEqual(out.summary.today, ['Ann leaves Hill Top Lodge by 10:00 · Francesca cleaning']);
  assert.equal(out.summary.next, null, 'no "next" when something happens today');
  const [first, second] = out.summary.risks;
  assert.equal(first.tone, 'red', 'the overdue balance leads');
  assert.match(first.text, /Cy's balance of R4,910 for Hill Top Lodge was due 5 Aug and is unpaid/);
  assert.match(out.summary.risks.find((r) => r.key === 'balance:10').text, /is due 13 Aug/);
  assert.ok(out.summary.risks.some((r) => r.key === 'unsold14'), 'most of the fortnight is unsold');
  assert.ok(second);
});

test('a quiet day names the next thing coming, and a sold fortnight is no risk', () => {
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [stay({ smoobu_id: 41, guest_name: 'Eve', check_in: '2026-08-12', check_out: '2026-08-26' })],
    jobs: [job({ id: 3, cleaning_date: '2026-08-11', cleaner_id: 5, cleaner_name: 'Francesca' })],
  });
  assert.deepEqual(out.summary.today, []);
  assert.equal(out.summary.next, 'Eve arrives at Hill Top Lodge in 2 days');
  assert.equal(out.summary.risks.filter((r) => r.key === 'unsold14').length, 0);
});

test('what is more than a week out is marked later, not counted as this week', () => {
  const out = buildToday({
    properties: props, today: TODAY,
    stays: [
      stay({ smoobu_id: 51, guest_name: 'Ann', check_in: '2026-08-08', check_out: TODAY }),
      stay({ smoobu_id: 52, guest_name: 'Bo', check_in: '2026-08-22', check_out: '2026-08-24' }),
    ],
  });
  const soon = out.needs.filter((n) => !n.later), later = out.needs.filter((n) => n.later);
  assert.ok(soon.some((n) => n.key.startsWith('unstaffed')), "today's checkout with nobody cleaning is this week");
  assert.ok(later.length > 0 && later.every((n) => n.sortAt > 7));
  assert.deepEqual(out.summary.todo, { soon: soon.length, later: later.length, first: soon[0].title });
});

test('the Today line does not call an unanswered job cover', () => {
  const line = (status) => buildToday({
    properties: props, today: TODAY,
    stays: [stay({ smoobu_id: 61, guest_name: 'Ann', check_in: '2026-08-08', check_out: TODAY })],
    jobs: [job({ id: 1, cleaning_date: TODAY, cleaner_id: 5, cleaner_name: 'Svisi', status })],
  }).summary.today[0];
  assert.match(line('pending'), /Svisi not answered yet$/);
  assert.match(line('confirmed'), /Svisi cleaning$/);
  assert.match(line('completed'), /Svisi has cleaned$/);
});

test('an arrival is only without a clean when nobody was sent, not when nobody ticked it off', () => {
  const property = { id: 1, name: 'Lodge', check_out_time: '10:00' };
  const stays = [
    { smoobu_id: 1, property_id: 1, status: 'confirmed', guest_name: 'A', check_in: '2026-08-01', check_out: '2026-08-06' },
    { smoobu_id: 2, property_id: 1, status: 'confirmed', guest_name: 'B', check_in: '2026-08-12', check_out: '2026-08-14' },
  ];
  const arrival = (jobs) => buildToday({ properties: [property], stays, jobs, today: '2026-08-10' }).upcoming.find((b) => b.kind === 'in');
  assert.equal(arrival([]).no_clean, true);
  assert.equal(arrival([{ id: 1, property_id: 1, cleaner_id: 9, cleaner_name: 'Jane', status: 'pending', cleaning_date: '2026-08-06' }]).no_clean, false);
});

test('an open fault is on the next arrival at that house, and only that one', () => {
  const property = { id: 1, name: 'Lodge' };
  const stay = (id, a, b) => ({ smoobu_id: id, property_id: 1, status: 'confirmed', guest_name: 'G', check_in: a, check_out: b });
  const out = buildToday({ properties: [property], today: '2026-08-10', issues: [{ id: 5, property_id: 1, title: 'Leak' }],
    stays: [stay(1, '2026-08-11', '2026-08-13'), stay(2, '2026-08-13', '2026-08-16')] });
  assert.deepEqual(out.upcoming.filter((b) => b.kind === 'in').map((b) => b.faults), [['Leak'], undefined]);
  assert.equal(out.house.faults[0].property, 'Lodge');
});

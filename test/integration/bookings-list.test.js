/**
 * The bookings list: each stay with what it is worth, what has come in
 * and what is still to come, built on the Money page's payout rules.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { getAgent, getApp, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedBooking, loginAs } = require('../helpers/seed');
const { inDays, daysAgo, todayISO } = require('../helpers/dates');
const money = require('../../src/services/money');
const { pool } = require('../../src/db/database');

test.before(async () => { await getApp(); });
test.beforeEach(async () => { await resetDb(); });
test.after(async () => { await closePool(); });

/** 15% commission and 15% VAT on it: R3,000 pays out R2,482.50. */
async function house(owner, name = 'The loft') {
  const p = await seedProperty({ owner, name });
  await pool.query(
    `UPDATE properties SET commission_airbnb = 15, commission_booking = 15, bank_charge_airbnb = 0, bank_charge_booking = 0,
            vat_airbnb = 15, vat_booking = 15 WHERE id = $1`, [p.id]);
  return p;
}

async function depositLink(p, smoobuId, { balanceDue }) {
  await pool.query(
    `INSERT INTO payment_links (token, property_id, check_in, check_out, first_name, email, amount_cents, expires_at, status,
                                paid_at, smoobu_reservation_id, source, plan, deposit_cents, balance_due)
     VALUES ($1, $2, $3, $4, 'Anna', 'anna@example.com', 400000, NOW(), 'booked', NOW() - INTERVAL '20 days', $5, 'website', 'deposit',
             200000, $6)`,
    [`t${smoobuId}`, p.id, inDays(40), inDays(43), smoobuId, balanceDue]);
}

test('an upcoming channel stay: worth its total, its payout still to come', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin);
  await seedBooking({ property: p, platform: 'Airbnb', guest_name: 'Ben Smith', check_in: inDays(3), check_out: inDays(6), total_price: 3000, num_guests: 2 });
  await pool.query(`UPDATE bookings SET children = 1 WHERE guest_name = 'Ben Smith'`);
  await seedBooking({ property: p, platform: 'Airbnb', status: 'cancelled', check_in: inDays(4), check_out: inDays(5) });
  await seedBooking({ property: p, platform: 'Blocked channel', check_in: inDays(8), check_out: inDays(9), total_price: 0 });

  const list = await money.bookingsList(null, { today: todayISO(), view: 'upcoming' });
  assert.equal(list.bookings.length, 1, 'not the cancelled stay, not the block');
  const b = list.bookings[0];
  assert.deepEqual(
    [b.guest, b.channel, b.nights, b.guests, b.total, b.net, b.paid, b.due, b.state],
    ['Ben Smith', 'Airbnb', 3, 3, 3000, 2482.5, 0, 2482.5, 'due']);
  assert.deepEqual(b.next, { date: inDays(4), amount: 2482.5, kind: 'payout', status: 'expected' });
  assert.deepEqual(list.totals, { count: 1, total: 3000, net: 2482.5, paid: 0, due: 2482.5 });
});

test('a stay that is over sits under past, paid out', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin);
  await seedBooking({ property: p, platform: 'Airbnb', guest_name: 'Gus Hill', check_in: daysAgo(10), check_out: daysAgo(7), total_price: 3000 });
  await seedBooking({ property: p, platform: 'Airbnb', guest_name: 'Ivo Mars', check_in: daysAgo(30), check_out: daysAgo(27), total_price: 3000 });

  const upcoming = await money.bookingsList(null, { today: todayISO(), view: 'upcoming' });
  assert.equal(upcoming.bookings.length, 0);
  const past = await money.bookingsList(null, { today: todayISO(), view: 'past' });
  assert.deepEqual(past.bookings.map((b) => b.guest), ['Gus Hill', 'Ivo Mars'], 'latest first');
  assert.deepEqual([past.bookings[0].paid, past.bookings[0].due, past.bookings[0].state, past.bookings[0].next], [2482.5, 0, 'paid', null]);
});

test('a deposit stay: part paid, then overdue, and it leads the money-due view', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin);
  await seedBooking({ property: p, platform: 'Direct booking', guest_name: 'Anna Meyer', smoobu_id: 501, check_in: inDays(40), check_out: inDays(43), total_price: 4000 });
  await depositLink(p, 501, { balanceDue: inDays(10) });
  await seedBooking({ property: p, platform: 'Airbnb', guest_name: 'Ben Smith', check_in: inDays(3), check_out: inDays(6), total_price: 3000 });

  let list = await money.bookingsList(null, { today: todayISO(), view: 'upcoming' });
  const anna = list.bookings.find((b) => b.guest === 'Anna Meyer');
  assert.deepEqual([anna.paid, anna.due, anna.state], [2000, 2000, 'part']);
  assert.deepEqual(anna.next, { date: inDays(10), amount: 2000, kind: 'balance', status: 'expected' });

  await pool.query(`UPDATE payment_links SET balance_due = $1`, [daysAgo(2)]);
  list = await money.bookingsList(null, { today: todayISO(), view: 'due' });
  assert.deepEqual(list.bookings.map((b) => [b.guest, b.state]), [['Anna Meyer', 'overdue'], ['Ben Smith', 'due']], 'overdue first');
});

test('the money-due view leaves out stays that are fully paid', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin);
  await seedBooking({ property: p, platform: 'Airbnb', guest_name: 'Gus Hill', check_in: daysAgo(10), check_out: daysAgo(7), total_price: 3000 });
  const list = await money.bookingsList(null, { today: todayISO(), view: 'due' });
  assert.equal(list.bookings.length, 0);
});

test('a manager sees only their own houses, and a wrong view is a 400', async () => {
  const mine = await seedUser({ role: 'property_manager' });
  const other = await seedUser({ role: 'property_manager' });
  const p = await house(mine, 'Mine');
  const q = await house(other, 'Theirs');
  await seedBooking({ property: p, platform: 'Airbnb', guest_name: 'Ben Smith', check_in: inDays(3), check_out: inDays(6), total_price: 3000 });
  await seedBooking({ property: q, platform: 'Airbnb', guest_name: 'Zed Other', check_in: inDays(3), check_out: inDays(6), total_price: 3000 });

  const agent = await getAgent();
  await loginAs(agent, mine);
  const { body } = await agent.get('/api/money/bookings?view=upcoming').expect(200);
  assert.deepEqual(body.bookings.map((b) => b.guest), ['Ben Smith']);
  const asked = await agent.get(`/api/money/bookings?view=upcoming&property_id=${q.id}`).expect(200);
  assert.equal(asked.body.bookings.length, 0, 'asking for a house you cannot see gives nothing');
  await agent.get('/api/money/bookings?view=everything').expect(400);
});

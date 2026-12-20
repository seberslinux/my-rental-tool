/**
 * The Money page: channel payouts on each channel's payout rule, net of
 * fees; direct bookings from their payment links; balances overdue.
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

/** A house with 15% Airbnb and Booking.com commission and 15% VAT on it: R3,000 pays out R2,482.50. */
async function house(owner, name = 'The loft') {
  const p = await seedProperty({ owner, name });
  await pool.query(
    `UPDATE properties SET commission_airbnb = 15, commission_booking = 15, bank_charge_airbnb = 0, bank_charge_booking = 0,
            vat_airbnb = 15, vat_booking = 15 WHERE id = $1`, [p.id]);
  return p;
}

async function depositLink(p, smoobuId, { balanceDue, balancePaid = false }) {
  await pool.query(
    `INSERT INTO payment_links (token, property_id, check_in, check_out, first_name, email, amount_cents, expires_at, status,
                                paid_at, smoobu_reservation_id, source, plan, deposit_cents, balance_due, balance_paid_at)
     VALUES ($1, $2, $3, $4, 'Anna', 'anna@example.com', 400000, NOW(), 'booked', NOW() - INTERVAL '20 days', $5, 'website', 'deposit',
             200000, $6, $7)`,
    [`t${smoobuId}`, p.id, inDays(40), inDays(43), smoobuId, balanceDue, balancePaid ? new Date() : null]);
}

test('a channel booking pays out on its rule, net of commission and VAT', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin);
  await seedBooking({ property: p, platform: 'Airbnb', guest_name: 'Ben Smith', check_in: inDays(3), check_out: inDays(6), total_price: 3000 });
  await seedBooking({ property: p, platform: 'Booking.com', check_in: inDays(1), check_out: inDays(4), total_price: 3000 });
  await seedBooking({ property: p, platform: 'Blocked channel', check_in: inDays(2), check_out: inDays(3), total_price: 0 });
  await seedBooking({ property: p, platform: 'Airbnb', status: 'cancelled', check_in: inDays(2), check_out: inDays(3) });

  const o = await money.overview(null, todayISO());
  assert.equal(o.upcoming.length, 2, 'not the block, not the cancelled stay');
  const [airbnb, booking] = o.upcoming;
  assert.deepEqual([airbnb.channel, airbnb.date, airbnb.amount, airbnb.guest, airbnb.status], ['Airbnb', inDays(4), 2482.5, 'Ben', 'expected']);
  assert.deepEqual([booking.channel, booking.date], ['Booking.com', inDays(11)], 'seven days after check-out');
  assert.equal(o.totals.next_7, 2482.5);
  assert.equal(o.totals.next_14, 4965);
});

test('a payout whose date has passed counts as received in its month', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin);
  await seedBooking({ property: p, platform: 'Airbnb', check_in: daysAgo(2), check_out: inDays(1), total_price: 3000 });
  const o = await money.overview(null, todayISO());
  assert.equal(o.upcoming.length, 0);
  const month = o.months.find((m) => m.month === daysAgo(1).slice(0, 7));
  assert.equal(month.Airbnb, 2482.5);
  assert.equal(month.total, 2482.5);
});

test('a direct deposit booking: the deposit received, the balance expected, then overdue', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin);
  await seedBooking({ property: p, platform: 'Direct booking', smoobu_id: 501, check_in: inDays(40), check_out: inDays(43), total_price: 4000 });
  await depositLink(p, 501, { balanceDue: inDays(10) });
  let o = await money.overview(null, todayISO());
  assert.deepEqual(o.upcoming.map((x) => [x.kind, x.amount, x.date, x.status]), [['balance', 2000, inDays(10), 'expected']]);

  await pool.query('UPDATE payment_links SET balance_due = $1', [daysAgo(3)]);
  o = await money.overview(null, todayISO());
  assert.equal(o.totals.overdue, 2000);
  assert.equal(o.upcoming[0].status, 'overdue');
  assert.equal(o.months.reduce((s, m) => s + m.Direct, 0), 2000, 'the deposit is in');
});

test('the payout rules can be changed, and only to something sensible', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin);
  await seedBooking({ property: p, platform: 'Booking.com', check_in: inDays(1), check_out: inDays(4), total_price: 3000 });
  const agent = await getAgent();
  await loginAs(agent, admin);
  await agent.put('/api/money/rules').send({ 'Booking.com': { from: 'check_out', days: 99 } }).expect(400);
  await agent.put('/api/money/rules').send({ 'Booking.com': { from: 'check_in', days: 2 } }).expect(200);
  const o = (await agent.get('/api/money').expect(200)).body;
  assert.deepEqual(o.rules['Booking.com'], { from: 'check_in', days: 2 });
  assert.equal(o.upcoming[0].date, inDays(3));
  assert.deepEqual(o.rules.Airbnb, money.DEFAULT_RULES.Airbnb, 'the others stay as they were');
});

test('a property manager sees only their own houses and cannot change the rules', async () => {
  const admin = await seedUser({ role: 'admin' });
  const manager = await seedUser({ role: 'property_manager' });
  const mine = await house(manager, 'Mine');
  const other = await house(admin, 'Other');
  await seedBooking({ property: mine, platform: 'Airbnb', check_in: inDays(3), check_out: inDays(5) });
  await seedBooking({ property: other, platform: 'Airbnb', check_in: inDays(3), check_out: inDays(5) });
  const agent = await getAgent();
  await loginAs(agent, manager);
  const o = (await agent.get('/api/money').expect(200)).body;
  assert.deepEqual(o.upcoming.map((x) => x.property), ['Mine']);
  assert.equal((await agent.get(`/api/money?property_id=${other.id}`).expect(200)).body.upcoming.length, 0);
  await agent.put('/api/money/rules').send({ Airbnb: { from: 'check_in', days: 2 } }).expect(403);
});

/**
 * What is left of a month: kept after fees, less cleaning, supplies,
 * repairs and monthly costs, each from where it is already recorded.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { getAgent, getApp, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedBooking, seedCleaner, loginAs } = require('../helpers/seed');
const { pool } = require('../../src/db/database');

// The last full month, so every date here has already gone by.
const now = new Date();
const on = (months, day) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, day)).toISOString().slice(0, 10);
const MONTH = on(-1, 1).slice(0, 7);
const first = on(-1, 1); const last = on(0, 0); const next = on(0, 1);

test.before(async () => { await getApp(); });
test.beforeEach(async () => { await resetDb(); });
test.after(async () => { await closePool(); });

async function house(owner, name) {
  const p = await seedProperty({ owner, name });
  await pool.query(
    `UPDATE properties SET commission_airbnb = 15, bank_charge_airbnb = 0, vat_airbnb = 15, cleaning_hours_required = 3 WHERE id = $1`, [p.id]);
  return p;
}
const job = (p, c, date, status) => pool.query("INSERT INTO cleaning_jobs (property_id, cleaner_id, cleaning_date, start_time, end_time, status) VALUES ($1, $2, $3, '10:00', '13:00', $4)", [p.id, c.id, date, status]);
const totals = (r) => Object.fromEntries(r.body.lines.map((l) => [l.id, l.total]));

test('a month adds up from bookings, cleanings, repairs, one-off and monthly costs', async () => {
  const admin = await seedUser({ role: 'admin' });
  const loft = await house(admin, 'The loft');
  const lodge = await house(admin, 'The lodge');
  // Three of the four nights are in the month: 3/4 of R4,000 less 17.25%.
  await seedBooking({ property: loft, platform: 'Airbnb', check_in: on(0, -2), check_out: on(0, 2), total_price: 4000 });
  const hourly = await seedCleaner(); const flat = await seedCleaner();
  await pool.query("UPDATE cleaners SET hourly_rate = 100, rate_type = 'hourly' WHERE id = $1", [hourly.id]);
  await pool.query("UPDATE cleaners SET flat_rate = 450, rate_type = 'flat' WHERE id = $1", [flat.id]);
  await job(loft, hourly, on(-1, 5), 'completed');
  await job(loft, hourly, last, 'pending');
  await job(lodge, flat, on(-1, 10), 'ready');
  await job(loft, hourly, on(-1, 11), 'declined');
  await job(loft, hourly, next, 'confirmed');
  await pool.query(`INSERT INTO maintenance_issues (property_id, title, status, reported_date, resolved_date, cost) VALUES
    ($1, 'Geyser', 'resolved', '${on(-1, -1)}', '${on(-1, 2)}', 800), ($1, 'Tap', 'open', '${on(-1, 3)}', NULL, 0)`, [loft.id]);

  const agent = await getAgent();
  await loginAs(agent, admin);
  await agent.post('/api/money/costs').send({ property_id: loft.id, kind: 'Laundry', amount: 120, date: last, note: 'Sheets' }).expect(201);
  await agent.post('/api/money/costs').send({ property_id: loft.id, kind: 'Licence', amount: 60, date: first }).expect(201);
  await agent.put('/api/money/costs/monthly').send({ property_id: loft.id, name: 'Internet', amount: 700 }).expect(200);
  await agent.put('/api/money/costs/monthly').send({ property_id: loft.id, name: 'internet', amount: 750 }).expect(200);

  const whole = await agent.get(`/api/money/costs?month=${MONTH}`).expect(200);
  assert.ok(Math.abs(whole.body.kept - (4000 * 0.8275 * 3) / 4) < 0.02, `kept ${whole.body.kept}`);
  assert.deepEqual(totals(whole), { cleaning: 1050, supplies: 120, repairs: 800, monthly: 750, other: 60 }, 'saving the same name again changes the amount');
  assert.ok(Math.abs(whole.body.left - (whole.body.kept - 2780)) < 0.02);

  const lodgeOnly = await agent.get(`/api/money/costs?month=${MONTH}&property_id=${lodge.id}`).expect(200);
  assert.deepEqual([lodgeOnly.body.kept, totals(lodgeOnly)], [0, { cleaning: 450, supplies: 0, repairs: 0, monthly: 0 }]);

  const sheets = whole.body.lines.find((l) => l.id === 'supplies').items[0];
  assert.equal(sheets.what, 'Sheets');
  await agent.delete(`/api/money/costs/${sheets.id}`).expect(200);
  await agent.delete(`/api/money/costs/monthly/${whole.body.monthly[0].id}`).expect(200);
  await agent.delete(`/api/money/costs/${sheets.id}`).expect(404);
  assert.deepEqual(totals(await agent.get(`/api/money/costs?month=${MONTH}`)), { cleaning: 1050, supplies: 0, repairs: 800, monthly: 0, other: 60 });
});

test('a cost needs a name, an amount and a date', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await house(admin, 'The loft');
  const agent = await getAgent();
  await loginAs(agent, admin);
  const good = { property_id: p.id, kind: 'Supplies', amount: 10, date: first };
  for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 'x' }, { date: '' }, { date: '2026-13-45' }, { kind: ' ' }]) {
    await agent.post('/api/money/costs').send({ ...good, ...bad }).expect(400);
  }
  await agent.get('/api/money/costs?month=June').expect(400);
});

test('a manager sees and changes only the costs of their own houses', async () => {
  const admin = await seedUser({ role: 'admin' });
  const manager = await seedUser({ role: 'property_manager' });
  const mine = await house(manager, 'Mine');
  const other = await house(admin, 'Not mine');
  const boss = await getAgent(); await loginAs(boss, admin);
  const { body: cost } = await boss.post('/api/money/costs').send({ property_id: other.id, kind: 'Supplies', amount: 99, date: first }).expect(201);
  const { body: rent } = await boss.put('/api/money/costs/monthly').send({ property_id: other.id, name: 'Rent', amount: 5000 }).expect(200);

  const agent = await getAgent(); await loginAs(agent, manager);
  await agent.post('/api/money/costs').send({ property_id: mine.id, kind: 'Supplies', amount: 10, date: first }).expect(201);
  await agent.post('/api/money/costs').send({ property_id: other.id, kind: 'Supplies', amount: 10, date: first }).expect(403);
  await agent.put('/api/money/costs/monthly').send({ property_id: other.id, name: 'Rent', amount: 1 }).expect(403);
  await agent.delete(`/api/money/costs/${cost.id}`).expect(403);
  await agent.delete(`/api/money/costs/monthly/${rent.id}`).expect(403);
  const seen = await agent.get(`/api/money/costs?month=${MONTH}`).expect(200);
  assert.deepEqual([totals(seen).supplies, totals(seen).monthly, seen.body.monthly.length], [10, 0, 0]);
});

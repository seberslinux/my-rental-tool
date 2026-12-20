const test = require('node:test');
const assert = require('node:assert/strict');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const {
  seedUser, seedProperty, seedBooking, seedCleaner, linkCleanerToProperty, loginAs,
} = require('../helpers/seed');
const { pool } = require('../../src/db/database');
const { daysAgo, inDays } = require('../helpers/dates');

/**
 * A property manager sees the cleaning and pay of their own properties,
 * and nothing of anybody else's.
 *
 * The cleaners routes had no property scoping at all. /pay-summary
 * returned every property's completed cleans and what was owed for them,
 * a `property_id` filter for somebody else's property was honoured as
 * asked, /payments listed every payment to every cleaner, and /calendar
 * showed every property's jobs and checkouts.
 */

async function seedJob(cleaner, property, date, status) {
  const { rows } = await pool.query(
    `INSERT INTO cleaning_jobs (cleaner_id, property_id, cleaning_date, start_time, end_time, status)
     VALUES ($1, $2, $3, '10:00', '12:30', $4) RETURNING id`,
    [cleaner.id, property.id, date, status]
  );
  return rows[0];
}

// A cleaner who works both properties, so the one person's pay spans the
// boundary — the case where a leak is easiest to miss.
async function twoOwners() {
  await resetDb();
  const admin = await seedUser({ role: 'admin' });
  const mine = await seedUser({ role: 'property_manager' });
  const theirs = await seedUser({ role: 'property_manager' });
  const myFlat = await seedProperty({ owner: mine, name: 'My Flat' });
  const theirFlat = await seedProperty({ owner: theirs, name: 'Their Flat' });

  const cleaner = await seedCleaner({ name: 'Shared Cleaner' });
  await pool.query(
    "UPDATE cleaners SET rate_type = 'flat', flat_rate = $1 WHERE id = $2",
    [100, cleaner.id]
  );
  await linkCleanerToProperty(cleaner, myFlat);
  await linkCleanerToProperty(cleaner, theirFlat);

  // Both cleans in the same past month, whichever month that is.
  const day = daysAgo(40);
  const month = day.slice(0, 7);
  const monthDay = (d) => `${month}-${d}`;
  await seedJob(cleaner, myFlat, monthDay('01'), 'completed');
  await seedJob(cleaner, theirFlat, monthDay('02'), 'completed');

  return { admin, mine, theirs, myFlat, theirFlat, cleaner, month };
}

async function as(user) {
  const agent = await getAgent();
  await loginAs(agent, user);
  return agent;
}

// getApp first: it runs the migrations, so this file passes on an empty
// database as well as after the others.
test.before(async () => { await getApp(); await resetDb(); });
test.after(async () => { await closePool(); });

test("a manager's pay summary holds only their own property's cleans", async () => {
  const { mine, month } = await twoOwners();
  const agent = await as(mine);

  const res = await agent.get(`/api/cleaners/pay-summary?month=${month}`).expect(200);
  const jobs = res.body.cleaners.flatMap((c) => c.jobs);
  assert.deepEqual(jobs.map((j) => j.property_name), ['My Flat']);
  assert.equal(res.body.grand_total, 100, 'the other property is not in the total');
  assert.ok(!JSON.stringify(res.body).includes('Their Flat'));
});

test('asking for somebody else\'s property by id does not reach it', async () => {
  const { mine, theirFlat, myFlat, month } = await twoOwners();
  const agent = await as(mine);

  const only = await agent
    .get(`/api/cleaners/pay-summary?month=${month}&property_id=${theirFlat.id}`)
    .expect(200);
  assert.deepEqual(only.body.cleaners, []);
  assert.equal(only.body.grand_total, 0);

  // Mixed in with their own, the other one is dropped, not added.
  const mixed = await agent
    .get(`/api/cleaners/pay-summary?month=${month}&property_id=${myFlat.id},${theirFlat.id}`)
    .expect(200);
  assert.equal(mixed.body.grand_total, 100);
  assert.ok(!JSON.stringify(mixed.body).includes('Their Flat'));
});

test('an admin still sees every property, and can still filter', async () => {
  const { admin, myFlat, month } = await twoOwners();
  const agent = await as(admin);

  const all = await agent.get(`/api/cleaners/pay-summary?month=${month}`).expect(200);
  assert.equal(all.body.grand_total, 200);
  assert.equal(all.body.cleaners[0].jobs.length, 2);

  const one = await agent
    .get(`/api/cleaners/pay-summary?month=${month}&property_id=${myFlat.id}`)
    .expect(200);
  assert.equal(one.body.grand_total, 100);
});

test('cleaner payments are closed to a scoped manager, open to an admin', async () => {
  const { admin, mine, cleaner, month } = await twoOwners();
  const { rows } = await pool.query(
    'INSERT INTO cleaner_payments (cleaner_id, month, amount) VALUES ($1, $2, $3) RETURNING id',
    [cleaner.id, month, 200]
  );
  const paymentId = rows[0].id;

  // A payment covers the cleaner's whole month across both owners, so a
  // manager of one cannot be shown it, nor change it.
  const manager = await as(mine);
  await manager.get('/api/cleaners/payments').expect(403);
  await manager.post('/api/cleaners/payments')
    .send({ cleaner_id: cleaner.id, month, amount: 1 }).expect(403);
  await manager.patch(`/api/cleaners/payments/${paymentId}/mark-paid`).expect(403);
  await manager.delete(`/api/cleaners/payments/${paymentId}`).expect(403);

  const stillThere = await pool.query('SELECT paid_at FROM cleaner_payments WHERE id = $1', [paymentId]);
  assert.equal(stillThere.rows.length, 1);
  assert.equal(stillThere.rows[0].paid_at, null);

  const owner = await as(admin);
  const list = await owner.get('/api/cleaners/payments').expect(200);
  assert.equal(list.body.length, 1);
});

test("the calendar and a cleaner's job list show only the manager's own work", async () => {
  const { mine, myFlat, theirFlat, cleaner } = await twoOwners();
  const day = inDays(5);
  await seedJob(cleaner, theirFlat, day, 'pending');
  await seedBooking({ property: theirFlat, check_in: inDays(2), check_out: day, guest_name: 'Their Guest' });
  await seedBooking({ property: myFlat, check_in: inDays(2), check_out: day });

  const agent = await as(mine);
  const cal = await agent.get(`/api/cleaners/calendar?from=${inDays(1)}&to=${inDays(7)}`).expect(200);
  const body = JSON.stringify(cal.body);
  assert.ok(!body.includes('Their Flat'), 'no job, checkout or reason names the other property');
  const d = cal.body.days[day];
  assert.deepEqual(d.checkouts.map((c) => c.property_id), [myFlat.id]);
  assert.deepEqual(d.jobs, []);
  // The cleaner is still busy that day, they just are not shown where.
  assert.ok(d.unavailable.some((c) => c.id === cleaner.id && c.committed));

  const jobs = await agent.get(`/api/cleaners/${cleaner.id}/jobs`).expect(200);
  assert.deepEqual([...new Set(jobs.body.map((j) => j.property_id))], [myFlat.id]);
});

test("a manager cannot assign or re-status work on somebody else's property", async () => {
  const { mine, theirFlat, cleaner } = await twoOwners();
  const theirJob = await seedJob(cleaner, theirFlat, inDays(3), 'pending');

  const agent = await as(mine);
  await agent.post('/api/cleaners/jobs/assign')
    .send({ cleaner_id: cleaner.id, property_id: theirFlat.id, cleaning_date: inDays(4) })
    .expect(403);
  await agent.put(`/api/cleaners/jobs/${theirJob.id}/status`).send({ status: 'completed' }).expect(403);

  const job = await pool.query('SELECT status FROM cleaning_jobs WHERE id = $1', [theirJob.id]);
  assert.equal(job.rows[0].status, 'pending', 'nothing was written');
  const count = await pool.query(
    'SELECT COUNT(*)::int AS n FROM cleaning_jobs WHERE property_id = $1', [theirFlat.id]
  );
  assert.equal(count.rows[0].n, 2, 'no job was assigned');
});

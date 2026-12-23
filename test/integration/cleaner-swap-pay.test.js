const test = require('node:test');
const assert = require('node:assert/strict');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { pool } = require('../../src/db/database');
const { seedUser, seedProperty, seedCleaner, linkCleanerToProperty, loginAs } = require('../helpers/seed');
const { inDays, daysAgo } = require('../helpers/dates');

/** Changing who does a clean, and what a month of cleans comes to. */

test.before(async () => { await getApp(); });
test.after(async () => { await closePool(); });

const job = async (cleaner, property, date, status = 'confirmed') => (await pool.query(
  `INSERT INTO cleaning_jobs (cleaner_id, property_id, cleaning_date, start_time, end_time, status)
   VALUES ($1, $2, $3, '10:00', '12:30', $4) RETURNING id`, [cleaner.id, property.id, date, status])).rows[0].id;

async function setup() {
  await resetDb();
  const owner = await seedUser({ role: 'admin' });
  const property = await seedProperty({ owner });
  const ann = await seedCleaner({ name: 'Ann' });
  const bea = await seedCleaner({ name: 'Bea' });
  await linkCleanerToProperty(ann, property);
  await linkCleanerToProperty(bea, property);
  const agent = await getAgent();
  await loginAs(agent, owner);
  return { agent, property, ann, bea };
}

test('changing the cleaner moves the clean, and tells them both', async () => {
  const { agent, property, ann, bea } = await setup();
  const id = await job(ann, property, inDays(3));
  await agent.put(`/api/cleaners/jobs/${id}/cleaner`).send({ cleaner_id: bea.id }).expect(200);

  const { rows } = await pool.query('SELECT cleaner_id, status FROM cleaning_jobs');
  assert.deepEqual(rows, [{ cleaner_id: bea.id, status: 'pending' }], 'one clean, with one person');
  const told = (await pool.query('SELECT cleaner_id, event FROM notifications WHERE cleaner_id IS NOT NULL ORDER BY event DESC')).rows;
  assert.deepEqual(told, [{ cleaner_id: ann.id, event: 'job_cancelled' }, { cleaner_id: bea.id, event: 'job_assigned' }]);
});

test('a second cleaner is sent only when that is meant', async () => {
  const { agent, property, ann, bea } = await setup();
  const ask = (more = {}) => agent.post('/api/cleaners/jobs/assign').send({ cleaner_id: bea.id, property_id: property.id, cleaning_date: inDays(3), ...more });
  const count = async () => (await pool.query('SELECT count(*)::int n FROM cleaning_jobs')).rows[0].n;
  const id = await job(ann, property, inDays(3));

  const res = await ask().expect(409);
  assert.deepEqual(res.body.coming, [{ job_id: id, name: 'Ann', can_change: true }]);
  assert.match(res.body.error, /Ann already has this clean/);
  assert.equal(await count(), 1);
  assert.equal((await pool.query('SELECT count(*)::int n FROM notifications')).rows[0].n, 0, 'nobody is told anything yet');

  await ask({ second: true }).expect(201);
  assert.equal(await count(), 2);

  // Another day, a refusal and a finished clean leave the day open.
  await job(ann, property, inDays(5), 'declined');
  await ask({ cleaning_date: inDays(5) }).expect(201);
  await job(ann, property, inDays(6), 'completed');
  await ask({ cleaning_date: inDays(6) }).expect(201);
});

test('a note given with a change of cleaner reaches the new one', async () => {
  const { agent, property, ann, bea } = await setup();
  const id = await job(ann, property, inDays(3));
  const note = async () => (await pool.query('SELECT note FROM cleaning_jobs WHERE id = $1', [id])).rows[0].note;
  await agent.put(`/api/cleaners/jobs/${id}/cleaner`).send({ cleaner_id: bea.id, note: 'Key is with Tom' }).expect(200);
  assert.equal(await note(), 'Key is with Tom');
  assert.match((await pool.query('SELECT body FROM notifications WHERE cleaner_id = $1', [bea.id])).rows[0].body, /Key is with Tom/);
  await agent.put(`/api/cleaners/jobs/${id}/cleaner`).send({ cleaner_id: ann.id }).expect(200);
  assert.equal(await note(), 'Key is with Tom', 'kept when nothing new is said');
});

test('a clean that is over, taken or not theirs cannot be changed', async () => {
  const { agent, property, ann, bea } = await setup();
  const put = (id, cleaner_id, who = agent) => who.put(`/api/cleaners/jobs/${id}/cleaner`).send({ cleaner_id });
  await put(await job(ann, property, daysAgo(2), 'completed'), bea.id).expect(409);
  const id = await job(ann, property, inDays(3));
  await job(bea, property, inDays(3));
  assert.match((await put(id, bea.id).expect(409)).body.error, /already down/);
  await put(id, 'x').expect(400);
  await put(id, 999999).expect(404);
  await put(999999, bea.id).expect(404);

  const other = await getAgent();
  await loginAs(other, await seedUser({ role: 'property_manager' }));
  await put(id, bea.id, other).expect(403);
  assert.equal((await pool.query('SELECT cleaner_id FROM cleaning_jobs WHERE id = $1', [id])).rows[0].cleaner_id, ann.id);
});

test('pay counts cleans nobody ticked off, not refused ones, and shares out a monthly wage', async () => {
  const { agent, property, ann, bea } = await setup();
  const month = daysAgo(40).slice(0, 7);
  await pool.query("UPDATE cleaners SET rate_type = 'flat', flat_rate = 450 WHERE id = $1", [ann.id]);
  await pool.query("UPDATE cleaners SET rate_type = 'monthly', flat_rate = 4000 WHERE id = $1", [bea.id]);
  await job(ann, property, `${month}-03`, 'completed');
  await job(ann, property, `${month}-08`, 'pending');
  await job(ann, property, `${month}-12`, 'declined');
  await job(bea, property, `${month}-05`);
  await job(bea, property, `${month}-15`);

  const pay = (await agent.get(`/api/cleaners/pay-summary?month=${month}`).expect(200)).body;
  assert.deepEqual(pay.cleaners.map((c) => [c.cleaner_name, c.jobs.length, c.subtotal]), [['Ann', 2, 900], ['Bea', 2, 4000]]);
  const costs = (await agent.get(`/api/money/costs?month=${month}`).expect(200)).body;
  assert.equal(costs.lines.find((l) => l.id === 'cleaning').total, pay.grand_total, 'the same figure as Costs');
});

test('notes can be emptied', async () => {
  const { agent, ann } = await setup();
  await agent.put(`/api/cleaners/${ann.id}`).send({ notes: 'Has a car' }).expect(200);
  assert.equal((await agent.put(`/api/cleaners/${ann.id}`).send({ notes: '' }).expect(200)).body.notes, '');
});

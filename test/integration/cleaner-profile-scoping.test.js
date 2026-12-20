const test = require('node:test');
const assert = require('node:assert/strict');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const {
  seedUser, seedProperty, seedCleaner, linkCleanerToProperty, loginAs,
} = require('../helpers/seed');
const { pool } = require('../../src/db/database');
const { inDays } = require('../helpers/dates');

/**
 * A property manager manages the cleaners who work at their properties,
 * and nobody else's.
 *
 * The cleaner profile routes had no property scoping. GET /api/cleaners
 * listed every cleaner with every owner's property names, and a manager
 * of one flat could edit, re-schedule, invite or delete a cleaner who
 * only ever worked for somebody else.
 *
 * The rule: a cleaner linked to at least one of the caller's properties
 * is theirs to see and edit, showing only the caller's properties. One
 * who also works for another owner cannot be deleted by them. A cleaner
 * linked to no property belongs to nobody yet, so any manager sees them.
 */

async function seedJob(cleaner, property, date, status = 'pending') {
  const { rows } = await pool.query(
    `INSERT INTO cleaning_jobs (cleaner_id, property_id, cleaning_date, start_time, end_time, status)
     VALUES ($1, $2, $3, '10:00', '12:30', $4) RETURNING id`,
    [cleaner.id, property.id, date, status]
  );
  return rows[0];
}

// Three cleaners: one only mine, one only theirs, one working for both.
async function twoOwners() {
  await resetDb();
  const admin = await seedUser({ role: 'admin' });
  const mine = await seedUser({ role: 'property_manager' });
  const theirs = await seedUser({ role: 'property_manager' });
  const myFlat = await seedProperty({ owner: mine, name: 'My Flat' });
  const theirFlat = await seedProperty({ owner: theirs, name: 'Their Flat' });

  const myCleaner = await seedCleaner({ name: 'Anna Mine' });
  const theirCleaner = await seedCleaner({ name: 'Bea Theirs' });
  const shared = await seedCleaner({ name: 'Cara Shared' });
  await linkCleanerToProperty(myCleaner, myFlat);
  await linkCleanerToProperty(theirCleaner, theirFlat);
  await linkCleanerToProperty(shared, myFlat);
  await linkCleanerToProperty(shared, theirFlat);

  return { admin, mine, theirs, myFlat, theirFlat, myCleaner, theirCleaner, shared };
}

async function as(user) {
  const agent = await getAgent();
  await loginAs(agent, user);
  return agent;
}

const cleanerRow = async (id) =>
  (await pool.query('SELECT * FROM cleaners WHERE id = $1', [id])).rows[0];

// getApp first: it runs the migrations, so this file passes on an empty
// database as well as after the others.
test.before(async () => { await getApp(); await resetDb(); });
test.after(async () => { await closePool(); });

test('a manager lists only cleaners at their properties, with only their properties', async () => {
  const { mine, myCleaner, shared, myFlat } = await twoOwners();
  const agent = await as(mine);

  const res = await agent.get('/api/cleaners').expect(200);
  assert.deepEqual(res.body.map((c) => c.name), ['Anna Mine', 'Cara Shared']);
  const byId = Object.fromEntries(res.body.map((c) => [c.id, c]));
  assert.deepEqual(byId[myCleaner.id].properties.map((p) => p.id), [myFlat.id]);
  assert.deepEqual(byId[shared.id].properties.map((p) => p.id), [myFlat.id],
    'the shared cleaner shows only the manager\'s own property');
  assert.ok(!JSON.stringify(res.body).includes('Their Flat'));
});

test('a cleaner linked to no property is visible to every manager', async () => {
  const { mine, theirs } = await twoOwners();
  const newcomer = await seedCleaner({ name: 'Eve New' });

  for (const user of [mine, theirs]) {
    const agent = await as(user);
    const list = await agent.get('/api/cleaners').expect(200);
    const eve = list.body.find((c) => c.id === newcomer.id);
    assert.ok(eve, 'listed');
    assert.deepEqual(eve.properties, []);
    await agent.put(`/api/cleaners/${newcomer.id}`).send({ notes: 'Starts Monday' }).expect(200);
  }

  const agent = await as(mine);
  await agent.delete(`/api/cleaners/${newcomer.id}`).expect(200);
});

test('an admin still lists every cleaner with every property', async () => {
  const { admin, shared } = await twoOwners();
  const agent = await as(admin);

  const res = await agent.get('/api/cleaners').expect(200);
  assert.deepEqual(res.body.map((c) => c.name), ['Anna Mine', 'Bea Theirs', 'Cara Shared']);
  const cara = res.body.find((c) => c.id === shared.id);
  assert.deepEqual(cara.properties.map((p) => p.name).sort(), ['My Flat', 'Their Flat']);
});

test("another owner's cleaner cannot be read, changed, invited or deleted", async () => {
  const { mine, theirCleaner } = await twoOwners();
  const id = theirCleaner.id;
  const day = inDays(3);
  const { rows: [override] } = await pool.query(
    'INSERT INTO cleaner_availability_overrides (cleaner_id, date, available) VALUES ($1, $2, 1) RETURNING id',
    [id, inDays(4)]
  );
  const agent = await as(mine);

  await agent.put(`/api/cleaners/${id}`).send({ name: 'Renamed', hourly_rate: 1 }).expect(404);
  await agent.put(`/api/cleaners/${id}/availability`)
    .send({ schedule: [{ day_of_week: 1, start_time: '08:00', end_time: '12:00' }] }).expect(404);
  await agent.post(`/api/cleaners/${id}/overrides`).send({ date: day, available: false }).expect(404);
  await agent.delete(`/api/cleaners/${id}/overrides?date=${inDays(4)}`).expect(404);
  await agent.delete(`/api/cleaners/${id}/overrides/${override.id}`).expect(404);
  await agent.post(`/api/cleaners/${id}/invite`).expect(404);
  await agent.delete(`/api/cleaners/${id}`).expect(404);

  const row = await cleanerRow(id);
  assert.equal(row.name, 'Bea Theirs');
  const avail = await pool.query('SELECT 1 FROM cleaner_availability WHERE cleaner_id = $1', [id]);
  assert.equal(avail.rows.length, 0);
  const overrides = await pool.query(
    'SELECT date FROM cleaner_availability_overrides WHERE cleaner_id = $1', [id]
  );
  assert.equal(overrides.rows.length, 1, 'only the seeded override, untouched');
  const invites = await pool.query('SELECT 1 FROM cleaner_invites WHERE cleaner_id = $1', [id]);
  assert.equal(invites.rows.length, 0);
});

test('a shared cleaner can be edited by either owner', async () => {
  const { mine, shared } = await twoOwners();
  const agent = await as(mine);

  const put = await agent.put(`/api/cleaners/${shared.id}`).send({ notes: 'Has a key' }).expect(200);
  assert.equal(put.body.notes, 'Has a key');
  await agent.put(`/api/cleaners/${shared.id}/availability`)
    .send({ schedule: [{ day_of_week: 2, start_time: '08:00', end_time: '12:00' }] }).expect(200);
  await agent.post(`/api/cleaners/${shared.id}/overrides`)
    .send({ date: inDays(3), available: true }).expect(200);
  await agent.post(`/api/cleaners/${shared.id}/invite`).expect(201);
});

test('a shared cleaner cannot be deleted by one owner, but can by an admin', async () => {
  const { admin, mine, shared } = await twoOwners();

  const manager = await as(mine);
  const refused = await manager.delete(`/api/cleaners/${shared.id}`).expect(403);
  assert.ok(!JSON.stringify(refused.body).includes('Their Flat'));
  assert.ok(await cleanerRow(shared.id), 'still there');

  const owner = await as(admin);
  await owner.delete(`/api/cleaners/${shared.id}`).expect(200);
  assert.equal(await cleanerRow(shared.id), undefined);
});

test("a manager can delete their own cleaner, unless they still have the other owner's work", async () => {
  const { mine, myCleaner, myFlat, theirFlat } = await twoOwners();
  const other = await seedCleaner({ name: 'Dee Unlinked' });
  await linkCleanerToProperty(other, myFlat);
  // Linked only to my flat, but still down for a clean at theirs.
  await seedJob(other, theirFlat, inDays(6));

  const agent = await as(mine);
  await agent.delete(`/api/cleaners/${other.id}`).expect(403);
  const jobs = await pool.query('SELECT 1 FROM cleaning_jobs WHERE cleaner_id = $1', [other.id]);
  assert.equal(jobs.rows.length, 1, "the other owner's clean is untouched");

  await agent.delete(`/api/cleaners/${myCleaner.id}`).expect(200);
  assert.equal(await cleanerRow(myCleaner.id), undefined);
});

test("marking a shared cleaner off does not name the other owner's clean", async () => {
  const { admin, mine, shared, theirFlat, myFlat } = await twoOwners();
  const day = inDays(5);
  await seedJob(shared, theirFlat, day);
  const later = inDays(6);
  await seedJob(shared, myFlat, later);

  const manager = await as(mine);
  const off = await manager.post(`/api/cleaners/${shared.id}/overrides`)
    .send({ date: day, available: false }).expect(200);
  assert.deepEqual(off.body.jobs, []);
  assert.ok(!JSON.stringify(off.body).includes('Their Flat'));

  // Their own clean is still shown to them.
  const ownOff = await manager.post(`/api/cleaners/${shared.id}/overrides`)
    .send({ date: later, available: false }).expect(200);
  assert.deepEqual(ownOff.body.jobs.map((j) => j.property_name), ['My Flat']);

  const back = await manager.delete(`/api/cleaners/${shared.id}/overrides?date=${day}`).expect(200);
  assert.ok(!JSON.stringify(back.body).includes('Their Flat'));

  // An admin is told about every clash, as before.
  const owner = await as(admin);
  const adminOff = await owner.post(`/api/cleaners/${shared.id}/overrides`)
    .send({ date: day, available: false }).expect(200);
  assert.deepEqual(adminOff.body.jobs.map((j) => j.property_name), ['Their Flat']);
  assert.equal(adminOff.body.jobs[0].property_id, undefined, 'same shape as before');
});

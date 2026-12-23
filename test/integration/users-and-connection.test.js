const test = require('node:test');
const assert = require('node:assert/strict');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, loginAs } = require('../helpers/seed');
const { daysAgo, inDays } = require('../helpers/dates');
const { pool } = require('../../src/db/database');
const smoobu = require('../../src/services/smoobu');

/** Who can sign in, and loading the bookings again from Smoobu. */

const real = { ...smoobu };
const envKey = process.env.SMOOBU_API_KEY;
test.before(() => getApp());
test.beforeEach(() => { process.env.SMOOBU_API_KEY = 'test-key'; return resetDb(); });
test.afterEach(() => { Object.assign(smoobu, real); if (envKey === undefined) delete process.env.SMOOBU_API_KEY; else process.env.SMOOBU_API_KEY = envKey; });
test.after(() => closePool());

async function admin() {
  const owner = await seedUser({ role: 'admin' });
  const agent = await getAgent();
  await loginAs(agent, owner);
  return { owner, agent };
}

test('somebody whose access is removed is out at once, and can be let back in', async () => {
  const { agent } = await admin();
  const other = await seedUser({ role: 'property_manager' });
  const theirs = await getAgent();
  await loginAs(theirs, other);
  await theirs.get('/api/auth/me').expect(200);

  await agent.delete(`/api/users/${other.id}`).expect(200);
  await theirs.get('/api/auth/me').expect(401);

  await agent.put(`/api/users/${other.id}`).send({ active: 1 }).expect(200);
  await loginAs(await getAgent(), other);
});

test('an admin cannot shut themselves out', async () => {
  const { owner, agent } = await admin();
  for (const body of [{ active: 0 }, { active: false }, { role: 'cleaner' }]) {
    await agent.put(`/api/users/${owner.id}`).send(body).expect(400);
  }
  await agent.delete(`/api/users/${owner.id}`).expect(400);
  await agent.put(`/api/users/${owner.id}`).send({ name: 'New name', role: 'admin' }).expect(200);
  await agent.get('/api/users').expect(200);
});

test('the connection says when the key comes from the server', async () => {
  const { agent } = await admin();
  assert.deepEqual((await agent.get('/api/settings/smoobu-key').expect(200)).body, { connected: false, shared: true });
  delete process.env.SMOOBU_API_KEY;
  assert.deepEqual((await agent.get('/api/settings/smoobu-key').expect(200)).body, { connected: false, shared: false });
});

test('loading bookings again loses nothing when Smoobu does not answer', async () => {
  const { owner, agent } = await admin();
  const p = await seedProperty({ owner });
  const add = (id, name, from, to) => pool.query(
    `INSERT INTO bookings (smoobu_id, property_id, guest_name, check_in, check_out, status) VALUES ($1, $2, $3, $4, $5, 'confirmed')`, [id, p.id, name, from, to]);
  await add(1, 'Long ago', daysAgo(900), daysAgo(897));
  await add(2, 'Recent', daysAgo(10), daysAgo(7));
  await add(3, 'Next year', inDays(300), inDays(303));
  const names = async () => (await pool.query('SELECT guest_name FROM bookings ORDER BY smoobu_id')).rows.map((r) => r.guest_name);

  smoobu.getProperties = async () => [{ id: p.smoobu_id, name: p.name }];
  smoobu.getPropertyDetails = async () => ({});
  smoobu.getAllBookings = async () => { throw new Error('no answer'); };
  await agent.post('/api/analytics/reset-and-resync').expect(500);
  assert.deepEqual(await names(), ['Long ago', 'Recent', 'Next year']);

  smoobu.getAllBookings = async () => [{
    id: 4, type: 'reservation', arrival: daysAgo(5), departure: daysAgo(3), 'created-at': daysAgo(30), 'modified-at': daysAgo(30),
    'guest-name': 'From Smoobu', price: 1000, adults: 2, children: 0, channel: { name: 'Airbnb' }, apartment: { id: p.smoobu_id, name: p.name },
  }];
  await agent.post('/api/analytics/reset-and-resync').expect(200);
  assert.deepEqual(await names(), ['Long ago', 'Next year', 'From Smoobu'], 'only the dates Smoobu was asked about are replaced');
});

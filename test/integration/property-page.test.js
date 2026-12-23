const test = require('node:test');
const assert = require('node:assert/strict');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedCleaner, linkCleanerToProperty, loginAs } = require('../helpers/seed');

test.before(() => getApp());
test.beforeEach(() => resetDb());
test.after(() => closePool());

async function twoHouses() {
  const admin = await seedUser({ role: 'admin' });
  const manager = await seedUser({ role: 'property_manager' });
  const mine = await seedProperty({ owner: manager, name: 'Mine' });
  const other = await seedProperty({ owner: admin, name: 'Other' });
  return { admin, manager, mine, other };
}

test('house rules and Wi-Fi are kept', async () => {
  const { admin, mine } = await twoHouses();
  const agent = await getAgent();
  await loginAs(agent, admin);
  await agent.put(`/api/properties/${mine.id}`).send({ checkin_instructions: 'No smoking', wifi_network: 'Sea' }).expect(200);
  const { body } = await agent.get('/api/properties').expect(200);
  const saved = body.find((p) => p.id === mine.id);
  assert.equal(saved.checkin_instructions, 'No smoking');
  assert.equal(saved.wifi_network, 'Sea');
});

test('the cleaner order reads back as it was saved', async () => {
  const { admin, mine } = await twoHouses();
  const a = await seedCleaner({ name: 'Anna' });
  const b = await seedCleaner({ name: 'Bea' });
  await linkCleanerToProperty(a, mine);
  await linkCleanerToProperty(b, mine);
  const agent = await getAgent();
  await loginAs(agent, admin);
  const names = async () => (await agent.get(`/api/properties/${mine.id}/cleaner-order`).expect(200)).body.map((c) => c.name);
  assert.deepEqual(await names(), ['Anna', 'Bea']);
  await agent.put(`/api/properties/${mine.id}/cleaner-order`).send({ cleaner_ids: [b.id, a.id] }).expect(200);
  assert.deepEqual(await names(), ['Bea', 'Anna']);
});

test('a manager reads neither the people nor the cleaners of somebody else\'s house', async () => {
  const { manager, mine, other } = await twoHouses();
  const agent = await getAgent();
  await loginAs(agent, manager);
  for (const part of ['users', 'cleaner-order']) {
    await agent.get(`/api/properties/${mine.id}/${part}`).expect(200);
    await agent.get(`/api/properties/${other.id}/${part}`).expect(403);
  }
});

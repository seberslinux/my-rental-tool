const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedCleaner, loginAs, linkCleanerToProperty } = require('../helpers/seed');
const { pool } = require('../../src/db/database');
const { runMigrations } = require('../../src/db/migrations');
const { inDays } = require('../helpers/dates');

/** To do: who reported a fault, who fixes it and by when. */

test.before(async () => { await resetDb(); });
test.after(async () => { await closePool(); });

async function setup() {
  await resetDb();
  const owner = await seedUser({ role: 'admin' });
  const property = await seedProperty({ owner });
  const agent = await getAgent();
  await loginAs(agent, owner);
  return { owner, property, agent };
}

test('who reported it and who fixes it are kept apart', async () => {
  const { property, agent } = await setup();
  const cleaner = await seedCleaner({ name: 'Ann', phone: '+27821234567' });
  await pool.query('UPDATE cleaners SET pin = $1 WHERE id = $2', [bcrypt.hashSync('1234', 4), cleaner.id]);
  await linkCleanerToProperty(cleaner, property);
  const portal = await getAgent();
  await portal.post('/api/auth/cleaner-login').send({ phone: '+27821234567', pin: '1234' }).expect(200);
  const { id } = (await portal.post('/api/cleaner-portal/maintenance').send({ property_id: property.id, title: 'Tap drips' }).expect(201)).body;

  const [seen] = (await agent.get('/api/maintenance').expect(200)).body;
  assert.deepEqual([seen.reported_by, seen.assigned_to], ['Ann', '']);
  const due = inDays(2);
  const planned = (await agent.put(`/api/maintenance/${id}`).send({ assigned_to: 'Plumber', due_date: due }).expect(200)).body;
  assert.deepEqual([planned.reported_by, planned.assigned_to, planned.due_date], ['Ann', 'Plumber', due]);
  assert.equal((await agent.put(`/api/maintenance/${id}`).send({ due_date: '' }).expect(200)).body.due_date, '');
  await agent.put(`/api/maintenance/${id}`).send({ due_date: 'Friday' }).expect(400);
});

test('a fixed thing can be opened again and is no longer done', async () => {
  const { property, agent } = await setup();
  const { id } = (await agent.post('/api/maintenance').send({ property_id: property.id, title: 'Geyser' }).expect(201)).body;
  await agent.patch(`/api/maintenance/${id}/resolve`).expect(200);
  const again = (await agent.put(`/api/maintenance/${id}`).send({ status: 'open', resolved_date: '' }).expect(200)).body;
  assert.deepEqual([again.status, again.resolved_date], ['open', '']);
});

test('older reports move over once, and a cleaner who fixes something stays', async () => {
  const { property, agent } = await setup();
  await seedCleaner({ name: 'Ann' });
  const old = (who) => pool.query(
    `INSERT INTO maintenance_issues (property_id, title, reported_date, assigned_to) VALUES ($1, $2, '2026-01-02', $2)`, [property.id, who]);
  await old('Ann'); await old('Plumber');
  await runMigrations();
  const read = async () => (await pool.query('SELECT title, reported_by, assigned_to FROM maintenance_issues ORDER BY id')).rows.map(Object.values);
  assert.deepEqual(await read(), [['Ann', 'Ann', ''], ['Plumber', '', 'Plumber']]);
  const { rows } = await pool.query("SELECT id FROM maintenance_issues WHERE title = 'Plumber'");
  await agent.put(`/api/maintenance/${rows[0].id}`).send({ assigned_to: 'Ann' }).expect(200);
  await runMigrations();
  assert.deepEqual((await read())[1], ['Plumber', '', 'Ann']);
});

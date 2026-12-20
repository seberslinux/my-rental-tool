const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const {
  seedUser, seedProperty, seedCleaner, loginAs, linkCleanerToProperty, seedAvailability,
} = require('../helpers/seed');
const { inDays } = require('../helpers/dates');
const { pool } = require('../../src/db/database');

/**
 * A cleaner's PIN hash never leaves the server.
 *
 * The PIN is four digits, so its bcrypt hash falls to ten thousand
 * guesses: holding the hash is holding the PIN. The cleaner routes read
 * `SELECT *` and sent the row back, so every manager listing cleaners
 * received every cleaner's hash, and could sign in as any of them.
 *
 * Each test asks one route and searches the whole body, at any depth,
 * for the hash itself and for any key called `pin`. Searching for the
 * value as well as the key catches the hash coming back under another
 * name.
 */

const PIN = '4821';

// Migrations first, so this file runs on its own against an empty database.
test.before(async () => { await getApp(); await resetDb(); });
test.after(async () => { await closePool(); });

/** Every hash in `hashes` absent from `body`, and no `pin` key anywhere. */
function assertNoPinHash(body, hashes, where) {
  const text = JSON.stringify(body);
  for (const h of hashes) {
    assert.ok(!text.includes(h), `${where}: response contains a PIN hash`);
  }
  (function walk(v, path) {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        assert.notEqual(k, 'pin', `${where}: ${path}.pin is in the response`);
        walk(x, `${path}.${k}`);
      }
    }
  })(body, 'body');
}

async function cleanerWithPin(overrides = {}) {
  const cleaner = await seedCleaner(overrides);
  const hash = bcrypt.hashSync(PIN, 4);
  await pool.query('UPDATE cleaners SET pin = $1 WHERE id = $2', [hash, cleaner.id]);
  return { ...cleaner, hash };
}

/**
 * An admin, a manager of one property, a cleaner with a PIN and one
 * without, both linked to that property and free on the test day.
 */
async function setup() {
  await resetDb();
  const admin = await seedUser({ role: 'admin' });
  const manager = await seedUser({ role: 'property_manager' });
  const property = await seedProperty({ owner: admin });
  await pool.query(
    `INSERT INTO user_properties (user_id, property_id, role) VALUES ($1, $2, 'manager')`,
    [manager.id, property.id]
  );
  const withPin = await cleanerWithPin({ name: 'Ada', phone: '+27821234567' });
  const withoutPin = await seedCleaner({ name: 'Bea' });
  const day = inDays(3);
  const dow = new Date(day + 'T12:00:00').getDay();
  for (const c of [withPin, withoutPin]) {
    await linkCleanerToProperty(c, property);
    await seedAvailability(c, dow, '08:00', '17:00');
  }
  return { admin, manager, property, withPin, withoutPin, day };
}

async function signedIn(user) {
  const agent = await getAgent();
  await loginAs(agent, user);
  return agent;
}

for (const [role, who] of [['admin', 'an admin'], ['manager', 'a property manager']]) {
  test(`GET /api/cleaners sends no PIN hash to ${who}, only whether one is set`, async () => {
    const s = await setup();
    const agent = await signedIn(s[role]);
    const res = await agent.get('/api/cleaners').expect(200);

    assertNoPinHash(res.body, [s.withPin.hash], 'GET /api/cleaners');
    const byId = new Map(res.body.map((c) => [c.id, c]));
    assert.equal(byId.get(s.withPin.id)?.has_pin, true);
    assert.equal(byId.get(s.withoutPin.id)?.has_pin, false);
    // The rest of the profile still comes through.
    assert.equal(byId.get(s.withPin.id).name, 'Ada');
    assert.equal(byId.get(s.withPin.id).phone, '+27821234567');
    assert.ok(Array.isArray(byId.get(s.withPin.id).properties));
    assert.ok(Array.isArray(byId.get(s.withPin.id).availability));
  });
}

test('GET /api/cleaners/available-for-date sends no PIN hash, with or without a property', async () => {
  const s = await setup();
  const agent = await signedIn(s.admin);

  const all = await agent.get(`/api/cleaners/available-for-date?date=${s.day}`).expect(200);
  assert.ok(all.body.some((c) => c.id === s.withPin.id), 'the cleaner is listed as free');
  assertNoPinHash(all.body, [s.withPin.hash], 'available-for-date');

  const one = await agent
    .get(`/api/cleaners/available-for-date?date=${s.day}&property_id=${s.property.id}`)
    .expect(200);
  assert.ok(one.body.some((c) => c.id === s.withPin.id), 'the cleaner is listed as free');
  assertNoPinHash(one.body, [s.withPin.hash], 'available-for-date?property_id');
});

test('PUT /api/cleaners/:id sends no PIN hash back after an edit', async () => {
  const s = await setup();
  const agent = await signedIn(s.admin);

  const res = await agent.put(`/api/cleaners/${s.withPin.id}`).send({ notes: 'Has a key' }).expect(200);
  assertNoPinHash(res.body, [s.withPin.hash], 'PUT /api/cleaners/:id');
  assert.equal(res.body.notes, 'Has a key');
  assert.equal(res.body.has_pin, true);
});

test('PUT /api/cleaners/:id with a new PIN sends neither hash back, and the PIN still works', async () => {
  const s = await setup();
  const agent = await signedIn(s.admin);

  const res = await agent.put(`/api/cleaners/${s.withoutPin.id}`).send({ pin: '7302' }).expect(200);
  const { rows } = await pool.query('SELECT pin FROM cleaners WHERE id = $1', [s.withoutPin.id]);
  assert.ok(rows[0].pin, 'the PIN was stored');
  assertNoPinHash(res.body, [rows[0].pin, s.withPin.hash], 'PUT /api/cleaners/:id (pin)');
  assert.equal(res.body.has_pin, true);

  // Hiding it changed what is sent, not what is kept.
  const login = await (await getAgent())
    .post('/api/auth/cleaner-login')
    .send({ phone: s.withoutPin.phone, pin: '7302' });
  assert.equal(login.status, 200, login.body?.error);
});

test('POST /api/cleaners sends no PIN hash back', async () => {
  const s = await setup();
  const agent = await signedIn(s.admin);

  const res = await agent.post('/api/cleaners')
    .send({ name: 'Cleo', phone: '+27831112233', pin: '5555', property_ids: [s.property.id] })
    .expect(201);
  const { rows } = await pool.query('SELECT pin FROM cleaners WHERE id = $1', [res.body.id]);
  assert.ok(rows[0].pin, 'the PIN was stored');
  assertNoPinHash(res.body, [rows[0].pin], 'POST /api/cleaners');
  assert.equal(res.body.has_pin, true);
});

test('GET /api/cleaner-portal/me does not send a cleaner their own PIN hash', async () => {
  const s = await setup();
  const agent = await getAgent();
  await agent.post('/api/auth/cleaner-login').send({ phone: s.withPin.phone, pin: PIN }).expect(200);

  const res = await agent.get('/api/cleaner-portal/me').expect(200);
  assert.equal(res.body.id, s.withPin.id);
  assertNoPinHash(res.body, [s.withPin.hash], 'GET /api/cleaner-portal/me');
  assert.ok(Array.isArray(res.body.properties));
});

test('no other cleaner read a manager makes carries a PIN hash', async () => {
  const s = await setup();
  const agent = await signedIn(s.admin);
  const from = inDays(1);
  const to = inDays(14);
  const month = s.day.slice(0, 7);

  const assigned = await agent.post('/api/cleaners/jobs/assign')
    .send({ property_id: s.property.id, cleaner_id: s.withPin.id, cleaning_date: s.day });
  assert.ok(assigned.status < 300, assigned.body?.error);

  for (const url of [
    `/api/cleaners/calendar?from=${from}&to=${to}`,
    `/api/cleaners/${s.withPin.id}/calendar?from=${from}&to=${to}`,
    `/api/cleaners/${s.withPin.id}/jobs`,
    `/api/cleaners/pay-summary?month=${month}`,
    '/api/cleaners/payments',
  ]) {
    const res = await agent.get(url);
    assert.equal(res.status, 200, `${url}: ${res.body?.error}`);
    assertNoPinHash(res.body, [s.withPin.hash], url);
  }
});

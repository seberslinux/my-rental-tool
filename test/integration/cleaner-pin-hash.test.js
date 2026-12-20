const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const {
  seedUser, seedProperty, seedCleaner, linkCleanerToProperty, seedAvailability, loginAs,
} = require('../helpers/seed');
const { inDays, weekdayOf } = require('../helpers/dates');
const { pool } = require('../../src/db/database');

/**
 * A cleaner's PIN hash never leaves the server.
 *
 * `cleaners.pin` is a bcrypt hash of a 4-digit PIN. There are only ten
 * thousand PINs, so whoever holds the hash has the PIN within minutes,
 * and with it a session as that cleaner. The Cleaners page read
 * `SELECT * FROM cleaners`, so every manager who opened it received every
 * cleaner's hash, and saving a profile sent the new one straight back.
 *
 * The check walks the whole response, not one field: a `pin` key
 * anywhere fails, and so does anything shaped like a bcrypt hash under
 * another name.
 */

const PIN = '1234';
const BCRYPT = /\$2[aby]\$\d\d\$/;

function assertNoPin(body, where) {
  const walk = (v, path) => {
    if (typeof v === 'string') {
      assert.ok(!BCRYPT.test(v), `${where}: bcrypt hash at ${path}`);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${path}[${i}]`));
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        assert.notEqual(k, 'pin', `${where}: field "pin" at ${path}`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(body, '$');
}

async function cleanerWithPin(overrides = {}) {
  const cleaner = await seedCleaner(overrides);
  await pool.query('UPDATE cleaners SET pin = $1 WHERE id = $2', [
    bcrypt.hashSync(PIN, 4), cleaner.id,
  ]);
  return cleaner;
}

/** A signed-in admin or property manager, with a property and a cleaner on it. */
async function setup(role) {
  const user = await seedUser({ role });
  const property = await seedProperty({ owner: user });
  const cleaner = await cleanerWithPin();
  await linkCleanerToProperty(cleaner, property);
  const agent = await getAgent();
  await loginAs(agent, user);
  return { user, property, cleaner, agent };
}

// getApp first: it runs the migrations, so this file passes on an empty database.
test.before(async () => { await getApp(); await resetDb(); });
test.after(async () => { await closePool(); });

for (const role of ['admin', 'property_manager']) {
  test(`${role}: the cleaners list carries no PIN hash, only whether there is one`, async () => {
    await resetDb();
    const { cleaner, agent } = await setup(role);

    const res = await agent.get('/api/cleaners').expect(200);
    assertNoPin(res.body, 'GET /api/cleaners');

    const row = res.body.find((c) => c.id === cleaner.id);
    assert.ok(row, 'the cleaner is listed');
    // The page still has what it shows.
    assert.equal(row.name, cleaner.name);
    assert.equal(row.phone, cleaner.phone);
    assert.equal(row.has_pin, true);
  });

  test(`${role}: saving a cleaner, PIN included, answers without the hash`, async () => {
    await resetDb();
    const { cleaner, agent } = await setup(role);

    const renamed = await agent.put(`/api/cleaners/${cleaner.id}`)
      .send({ name: 'Renamed Cleaner' }).expect(200);
    assertNoPin(renamed.body, 'PUT /api/cleaners/:id');
    assert.equal(renamed.body.name, 'Renamed Cleaner');

    const repinned = await agent.put(`/api/cleaners/${cleaner.id}`)
      .send({ pin: '4321' }).expect(200);
    assertNoPin(repinned.body, 'PUT /api/cleaners/:id with a new PIN');
    assert.equal(repinned.body.has_pin, true);

    // The new PIN was still stored, and still works.
    const login = await getAgent();
    await login.post('/api/auth/cleaner-login')
      .send({ phone: cleaner.phone, pin: '4321' }).expect(200);
  });

  test(`${role}: the cleaners free on a date carry no PIN hash`, async () => {
    await resetDb();
    const { cleaner, property, agent } = await setup(role);
    const date = inDays(3);
    await seedAvailability(cleaner, weekdayOf(date), '08:00', '17:00');

    for (const q of [`date=${date}&property_id=${property.id}`, `date=${date}`]) {
      const res = await agent.get(`/api/cleaners/available-for-date?${q}`).expect(200);
      assertNoPin(res.body, `GET /api/cleaners/available-for-date?${q}`);
      assert.ok(res.body.some((c) => c.id === cleaner.id), 'the free cleaner is listed');
    }
  });
}

test('a cleaner\'s own profile does not carry their hash either', async () => {
  await resetDb();
  const cleaner = await cleanerWithPin();
  const agent = await getAgent();
  const login = await agent.post('/api/auth/cleaner-login')
    .send({ phone: cleaner.phone, pin: PIN }).expect(200);
  assertNoPin(login.body, 'POST /api/auth/cleaner-login');

  const me = await agent.get('/api/cleaner-portal/me').expect(200);
  assertNoPin(me.body, 'GET /api/cleaner-portal/me');
  assert.equal(me.body.id, cleaner.id);
});

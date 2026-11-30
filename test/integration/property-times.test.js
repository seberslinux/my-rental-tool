const test = require('node:test');
const assert = require('node:assert/strict');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, loginAs } = require('../helpers/seed');
const { pool } = require('../../src/db/database');

test.before(() => getApp());
test.beforeEach(() => resetDb());
test.after(() => closePool());

test('the property form saves check-in and check-out times as HH:MM', async () => {
  const admin = await seedUser({ role: 'admin' });
  const loft = await seedProperty({ owner: admin, name: 'The loft' });
  const agent = await getAgent();
  await loginAs(agent, admin);

  const { body } = await agent.put(`/api/properties/${loft.id}`).send({ check_in_time: '15:00', check_out_time: '11:00' }).expect(200);
  assert.equal(body.check_in_time, '15:00');
  assert.equal(body.check_out_time, '11:00');

  // Empty leaves the time as it is; a single-digit hour is padded.
  const kept = await agent.put(`/api/properties/${loft.id}`).send({ check_in_time: '', check_out_time: '9:30' }).expect(200);
  assert.equal(kept.body.check_in_time, '15:00');
  assert.equal(kept.body.check_out_time, '09:30');

  await agent.put(`/api/properties/${loft.id}`).send({ check_out_time: '25:00' }).expect(400);
  await agent.put(`/api/properties/${loft.id}`).send({ check_out_time: '11:00; DROP' }).expect(400);
  const row = (await pool.query('SELECT check_out_time FROM properties WHERE id = $1', [loft.id])).rows[0];
  assert.equal(row.check_out_time, '09:30', 'a refused time changes nothing');
});

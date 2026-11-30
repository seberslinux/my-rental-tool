const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { getApp, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty } = require('../helpers/seed');
const accounts = require('../../src/services/payment-accounts');
const paystack = require('../../src/services/paystack');
const { pool } = require('../../src/db/database');

let app;
const originalWebsite = process.env.WEBSITE_URL;
test.before(async () => { app = await getApp(); });
test.beforeEach(async () => {
  await resetDb();
  process.env.WEBSITE_URL = 'https://scarboroughgetaways.com';
  paystack.setFetch(() => Promise.resolve({ ok: true, status: 200, json: async () => ({ status: true, data: [] }) }));
});
test.after(async () => {
  paystack.setFetch(null);
  if (originalWebsite === undefined) delete process.env.WEBSITE_URL; else process.env.WEBSITE_URL = originalWebsite;
  await closePool();
});

async function liveLoft() {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin, name: 'The loft', max_guests: 3 });
  await accounts.connect(p.id, { secretKey: 'rk_live_loft', accountName: 'Francesca' });
  await pool.query("UPDATE properties SET public_booking = TRUE, booking_slug = 'the-loft' WHERE id = $1", [p.id]);
  return p;
}

test('only the website may show the booking page in its own page', async () => {
  await liveLoft();
  const res = await request(app).get('/book/the-loft?embed=1').expect(200);
  const csp = res.headers['content-security-policy'];
  assert.match(csp, /frame-ancestors 'self' https:\/\/scarboroughgetaways\.com https:\/\/www\.scarboroughgetaways\.com/);
  assert.doesNotMatch(csp, /\*/);
});

test('embedded, the page reports its height and opens Paystack as the whole page', async () => {
  await liveLoft();
  const embedded = (await request(app).get('/book/the-loft?embed=1').expect(200)).text;
  assert.match(embedded, /var embed = true/);
  assert.match(embedded, /sg-booking-height/);
  assert.match(embedded, /window\.top\.location\.href = url/);
  assert.match(embedded, /target="_top"/, 'a link to payment if the browser blocks leaving the frame');

  const own = (await request(app).get('/book/the-loft').expect(200)).text;
  assert.match(own, /var embed = false/, 'on its own the page behaves as before');
});

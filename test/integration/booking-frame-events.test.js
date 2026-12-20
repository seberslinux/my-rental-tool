/**
 * The booking frame tells the website when a guest picks dates and when
 * they go on to pay, for the website's analytics: only to the website's
 * own addresses, and nothing about who the guest is.
 */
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
}

test('the frame reports dates picked and the start of payment to the website only', async () => {
  await liveLoft();
  const page = (await request(app).get('/book/the-loft?embed=1').expect(200)).text;
  assert.match(page, /var site = \["https:\/\/scarboroughgetaways\.com","https:\/\/www\.scarboroughgetaways\.com"\]/);
  assert.match(page, /tell\('select_dates', \{ nights: quote\.nights \}\)/);
  assert.match(page, /tell\('begin_checkout', \{ nights: quote\.nights, value: [^}]*plan: plan \}\)/);
  assert.match(page, /postMessage\(msg, site\[i\]\)/, 'addressed to the website, not to any page');
  const tells = page.match(/tell\('[a-z_]+', \{[^}]*\}\)/g);
  assert.equal(tells.length, 2);
  for (const t of tells) assert.doesNotMatch(t, /first|last|email|phone|name/, 'nothing about the guest');
});

test('the frame stays quiet when the page is opened on its own, or no website is set', async () => {
  await liveLoft();
  const own = (await request(app).get('/book/the-loft').expect(200)).text;
  assert.match(own, /var embed = false/);
  assert.match(own, /if \(!embed\) return;/);

  delete process.env.WEBSITE_URL;
  const none = (await request(app).get('/book/the-loft?embed=1').expect(200)).text;
  assert.match(none, /var site = \[\]/, 'no website, no one to tell');
});

/**
 * Returning-guest discount codes: made by an admin, emailed in a link to
 * the booking page, taken off the website price, good for one booking.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, loginAs } = require('../helpers/seed');
const { inDays } = require('../helpers/dates');
const mock = require('../helpers/mock-smoobu');
const smoobu = require('../../src/services/smoobu');
const paystack = require('../../src/services/paystack');
const notifyModule = require('../../src/services/notify');
const accounts = require('../../src/services/payment-accounts');
const { pool } = require('../../src/db/database');

const KEY = 'sk_live_website';
let app;
let paystackCalls;
let reservations;
const originalNotify = notifyModule.notify;
const originalCreate = smoobu.createReservation;

function fakePaystack(url, opts) {
  const body = opts.body ? JSON.parse(opts.body) : null;
  paystackCalls.push({ url, body });
  let data = [];
  if (url.endsWith('/transaction/initialize')) data = { authorization_url: `https://checkout.paystack.test/${body.reference}`, reference: body.reference };
  else if (url.includes('/transaction/verify/')) {
    const ref = decodeURIComponent(url.split('/transaction/verify/')[1]);
    const init = paystackCalls.find((c) => c.url.endsWith('/transaction/initialize') && c.body.reference === ref);
    data = { status: 'success', amount: init.body.amount, currency: 'ZAR' };
  }
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ status: true, data }) });
}
const inits = () => paystackCalls.filter((c) => c.url.endsWith('/transaction/initialize'));

test.before(async () => { app = await getApp(); });
test.beforeEach(async () => {
  await resetDb();
  mock.reset();
  process.env.SMOOBU_DIRECT_CHANNEL_ID = '3697409';
  process.env.PUBLIC_BASE_URL = 'https://book.example.test';
  paystackCalls = [];
  paystack.setFetch(fakePaystack);
  reservations = [];
  smoobu.createReservation = async (f) => { reservations.push(f); return { id: 777 }; };
  notifyModule.notify = async () => {};
});
test.after(async () => {
  paystack.setFetch(null);
  notifyModule.notify = originalNotify;
  smoobu.createReservation = originalCreate;
  delete process.env.SMOOBU_DIRECT_CHANNEL_ID;
  delete process.env.PUBLIC_BASE_URL;
  await closePool();
});

/** The Loft on the website: R3,710 for two nights 45 days out. */
async function loftOnTheWebsite() {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin, name: 'The loft', max_guests: 3 });
  await pool.query('UPDATE properties SET guest_markup_airbnb = 20.5 WHERE id = $1', [p.id]);
  const l = (await pool.query(`INSERT INTO peer_listings (airbnb_id, name, property_id, is_own) VALUES ('loft-own', 'Scarborough Loft', $1, TRUE) RETURNING id`, [p.id])).rows[0];
  await pool.query(`INSERT INTO peer_cleaning_fees (listing_id, check_in, nights, fee) VALUES ($1, $2, 2, 500)`, [l.id, inDays(10)]);
  const rates = {};
  for (let i = 1; i <= 60; i++) rates[inDays(i)] = { price: 1500, available: 1, min_length_of_stay: 2 };
  mock.setDailyRates({ [p.smoobu_id]: rates });
  await accounts.connect(p.id, { secretKey: KEY, accountName: 'Francesca' });
  const agent = await getAgent();
  await loginAs(agent, admin);
  await agent.put(`/api/payment-links/website/${p.id}`).send({ enabled: true, slug: 'the-loft' }).expect(200);
  const code = (await agent.post('/api/payment-links/codes').send({ label: 'Anna Meyer' }).expect(201)).body;
  return { p, agent, admin, code };
}

const stay = (extra = {}) => ({ check_in: inDays(45), check_out: inDays(47), adults: 2, first_name: 'Anna', email: 'anna@example.com', agreed: true, ...extra });
const priceOf = async (code) => (await request(app).get(`/book/the-loft/price?check_in=${inDays(45)}&check_out=${inDays(47)}&adults=2${code ? `&code=${encodeURIComponent(code)}` : ''}`).expect(200)).body;

test('an admin makes a code: the guest\'s name, four characters, 10% for one booking within a year', async () => {
  const { code } = await loftOnTheWebsite();
  assert.match(code.code, /^ANNA-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(code.percent, 10);
  assert.equal(code.max_uses, 1);
  assert.equal(code.uses, 0);
  assert.equal(code.expires_on, inDays(365));
});

test('a code takes 10% off the website price, and the guest pays and is booked at that price', async () => {
  const { code } = await loftOnTheWebsite();
  const q = await priceOf(code.code.toLowerCase());
  assert.equal(q.before_code, 3710);
  assert.deepEqual(q.code, { code: code.code, percent: 10, amount: 371 });
  assert.equal(q.total, 3339);
  assert.equal(q.code_error, null);
  assert.equal(q.deposit.amount + q.deposit.balance, 3339, 'a deposit is worked out on the discounted price');

  const { body } = await request(app).post('/book/the-loft/reserve').send(stay({ code: code.code })).expect(200);
  assert.equal(inits()[0].body.amount, 333900);
  await request(app).get(`/pay/${body.token}/return`).expect(303);
  assert.equal(reservations[0].price, 3339);
  assert.match(reservations[0].notice, new RegExp(`Returning-guest code ${code.code}: R371 off`));
});

test('a code is good for one booking: once paid, it gives the usual price and says why', async () => {
  const { agent, code } = await loftOnTheWebsite();
  const { body } = await request(app).post('/book/the-loft/reserve').send(stay({ code: code.code })).expect(200);
  await request(app).get(`/pay/${body.token}/return`).expect(303);

  const again = await priceOf(code.code);
  assert.equal(again.total, 3710);
  assert.equal(again.code, null);
  assert.match(again.code_error, /already been used/);
  await request(app).post('/book/the-loft/reserve').send(stay({ code: code.code, email: 'other@example.com' })).expect(409, /already been used/);
  assert.equal((await agent.get('/api/payment-links/codes').expect(200)).body[0].uses, 1);
});

test('a code is held while its checkout is open, so it cannot be paid twice at once', async () => {
  const { code } = await loftOnTheWebsite();
  await request(app).post('/book/the-loft/reserve').send(stay({ code: code.code })).expect(200);
  await request(app).post('/book/the-loft/reserve').send(stay({ code: code.code })).expect(409, /already been used/);
  assert.equal(inits().length, 1, 'only the first checkout was started');
});

test('a code that is unknown, switched off or expired leaves the price as it is', async () => {
  const { agent, code } = await loftOnTheWebsite();
  const unknown = await priceOf('NOBODY-ABCD');
  assert.equal(unknown.total, 3710);
  assert.match(unknown.code_error, /not valid/);

  await agent.post(`/api/payment-links/codes/${code.id}/disable`).expect(200);
  assert.match((await priceOf(code.code)).code_error, /not valid/);

  const second = (await agent.post('/api/payment-links/codes').send({ label: 'Ben' }).expect(201)).body;
  await pool.query('UPDATE discount_codes SET expires_on = CURRENT_DATE - 1 WHERE id = $1', [second.id]);
  assert.match((await priceOf(second.code)).code_error, /expired/);
  // Without a code the guest sees nothing about codes at all.
  const plain = await priceOf(null);
  assert.equal(plain.code, null);
  assert.equal(plain.code_error, null);
});

test('the booking page carries a well-formed code from the link and nothing else', async () => {
  const { code } = await loftOnTheWebsite();
  assert.match((await request(app).get(`/book/the-loft?code=${code.code}`).expect(200)).text, new RegExp(`var code = "${code.code}"`));
  const bad = (await request(app).get('/book/the-loft?code=%3C%2Fscript%3E').expect(200)).text;
  assert.match(bad, /var code = null/);
  assert.doesNotMatch((await request(app).get('/book/the-loft').expect(200)).text, /discount code|Returning-guest discount, (?!' \+)/i);
  // A guest told their code by phone can type it in: a quiet "Have a code?" under the price, shown once dates are priced.
  assert.match((await request(app).get('/book/the-loft').expect(200)).text, /id="codebox"[^>]*>\s*<button[^>]*>Have a code\?<\/button>/);
});

test('only an admin can see or make codes', async () => {
  const { p } = await loftOnTheWebsite();
  const manager = await seedUser({ role: 'property_manager' });
  await pool.query('INSERT INTO user_properties (user_id, property_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [manager.id, p.id]).catch(() => {});
  const agent = await getAgent();
  await loginAs(agent, manager);
  await agent.get('/api/payment-links/codes').expect(403);
  await agent.post('/api/payment-links/codes').send({ label: 'X' }).expect(403);
  await request(app).get('/api/payment-links/codes').expect(401);
});

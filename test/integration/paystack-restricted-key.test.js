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

// A restricted key scoped to transactions read + write and balance read.
const KEY = 'rk_live_loft_bookings';
let app;
let calls;
let state;
let reservations;
const originalNotify = notifyModule.notify;

function fakePaystack(url, opts) {
  const body = opts.body ? JSON.parse(opts.body) : null;
  calls.push({ url, auth: opts.headers.Authorization, body });
  let data;
  if (url.endsWith('/transaction/initialize')) {
    data = { authorization_url: `https://checkout.paystack.test/${body.reference}`, reference: body.reference };
    state.amount = state.amount ?? body.amount;
  } else if (url.endsWith('/balance')) {
    data = [{ currency: 'ZAR', balance: 0 }];
  } else if (url.includes('/transaction/verify/')) {
    data = { status: state.status, amount: state.amount, currency: 'ZAR', paid_at: new Date().toISOString() };
  }
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ status: true, data }) });
}

test.before(async () => { app = await getApp(); });
test.beforeEach(async () => {
  await resetDb();
  mock.reset();
  process.env.SMOOBU_DIRECT_CHANNEL_ID = '3697409';
  calls = [];
  state = { status: 'success', amount: null };
  paystack.setFetch(fakePaystack);
  reservations = [];
  smoobu.createReservation = async (fields) => { reservations.push(fields); return { id: 800000 + reservations.length }; };
  notifyModule.notify = async () => {};
});
test.after(async () => {
  paystack.setFetch(null);
  notifyModule.notify = originalNotify;
  delete process.env.SMOOBU_DIRECT_CHANNEL_ID;
  await closePool();
});

test('restricted keys are test or live by their prefix; only secret keys check webhooks', () => {
  assert.equal(paystack.modeOf('rk_live_x'), 'live');
  assert.equal(paystack.modeOf('rk_test_x'), 'test');
  assert.equal(paystack.modeOf('sk_live_x'), 'live');
  assert.equal(paystack.modeOf('pk_live_x'), null, 'a public key is not enough');
  assert.equal(paystack.signsWebhooks('sk_live_x'), true);
  assert.equal(paystack.signsWebhooks('rk_live_x'), false);
});

async function loftWithLink() {
  const admin = await seedUser({ role: 'admin' });
  const loft = await seedProperty({ owner: admin, name: 'The loft' });
  const agent = await getAgent();
  await loginAs(agent, admin);
  const { body: saved } = await agent.put(`/api/payment-links/accounts/${loft.id}`).send({ secret_key: KEY, account_name: 'Francesca' }).expect(200);
  const rates = { [inDays(30)]: { price: 2000, available: 1, min_length_of_stay: 2 }, [inDays(31)]: { price: 2000, available: 1, min_length_of_stay: 2 } };
  mock.setDailyRates({ [loft.smoobu_id]: rates });
  const { body: link } = await agent.post('/api/payment-links').send({
    property_id: loft.id, check_in: inDays(30), check_out: inDays(32), adults: 2,
    first_name: 'Anna', last_name: 'Guest', email: 'anna@example.com', amount: 4800,
  }).expect(201);
  await request(app).post(`/pay/${link.token}/start`).expect(303);
  const reference = calls.find((c) => c.url.endsWith('/transaction/initialize')).body.reference;
  return { loft, saved, reference };
}

test('a restricted live key connects as live and pays with that key', async () => {
  const { loft, saved } = await loftWithLink();
  assert.equal(JSON.stringify(saved).includes(KEY), false, 'the key never leaves the server');
  assert.equal((await accounts.accounts([loft.id]))[0].mode, 'live');
  assert.ok(calls.filter((c) => c.url.endsWith('/transaction/initialize')).every((c) => c.auth === `Bearer ${KEY}`));
});

test('with a restricted key the webhook prompts a check with Paystack, and books only what Paystack confirms', async () => {
  const { reference } = await loftWithLink();
  const event = JSON.stringify({ event: 'charge.success', data: { reference } });

  // Paystack says not paid: a webhook (forged or early) books nothing.
  state.status = 'abandoned';
  await request(app).post('/paystack/webhook').set('Content-Type', 'application/json').send(event).expect(200);
  assert.equal(reservations.length, 0);
  assert.ok(calls.some((c) => c.url.includes('/transaction/verify/') && c.auth === `Bearer ${KEY}`), 'asked Paystack with the property key');

  // Paid in full: the webhook alone books it, once.
  state.status = 'success';
  await request(app).post('/paystack/webhook').set('Content-Type', 'application/json').send(event).expect(200);
  await request(app).post('/paystack/webhook').set('Content-Type', 'application/json').send(event).expect(200);
  assert.equal(reservations.length, 1);
});

test('with a restricted key a payment of the wrong amount is not booked', async () => {
  const { reference } = await loftWithLink();
  state.amount = 100; // R1, not R4,800
  const event = JSON.stringify({ event: 'charge.success', data: { reference } });
  await request(app).post('/paystack/webhook').set('Content-Type', 'application/json').send(event).expect(200);
  assert.equal(reservations.length, 0);
});

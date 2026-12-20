/**
 * A deposit on the website: half now, the balance 30 days before check-in,
 * reminders with the link in the Smoobu conversation, the owner told once
 * it is overdue.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedBooking, loginAs } = require('../helpers/seed');
const { inDays } = require('../helpers/dates');
const mock = require('../helpers/mock-smoobu');
const smoobu = require('../../src/services/smoobu');
const paystack = require('../../src/services/paystack');
const notifyModule = require('../../src/services/notify');
const accounts = require('../../src/services/payment-accounts');
const links = require('../../src/services/payment-links');
const { pool } = require('../../src/db/database');
const crypto = require('crypto');

const KEY = 'sk_live_website';
const DAY = 86400000;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
let app;
let paystackCalls;
let reservations;
let markedPaid;
let told;
const originalNotify = notifyModule.notify;
const originalMarkPaid = smoobu.markReservationPaid;

// Paystack: each checkout's amount, kept by reference, is what it says was paid.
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
const sign = (raw) => crypto.createHmac('sha512', KEY).update(raw).digest('hex');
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
  markedPaid = [];
  told = [];
  smoobu.createReservation = async (f) => { reservations.push(f); return { id: 777 }; };
  smoobu.markReservationPaid = async (id) => { markedPaid.push(id); return { status: 200 }; };
  notifyModule.notify = async (n) => { told.push(n); };
});
test.after(async () => {
  paystack.setFetch(null);
  notifyModule.notify = originalNotify;
  smoobu.markReservationPaid = originalMarkPaid;
  delete process.env.SMOOBU_DIRECT_CHANNEL_ID;
  delete process.env.PUBLIC_BASE_URL;
  await closePool();
});

/** The Loft on the website: R1,500 a night for the next 60 nights, R500 cleaning, 20.5% markup. */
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
  return { p, agent };
}

const guest = (checkIn, checkOut, extra = {}) => ({ check_in: checkIn, check_out: checkOut, adults: 2, first_name: 'Ana', email: 'ana@example.com', agreed: true, ...extra });

/** A deposit booking made and paid: R3,710 stay, R1,855 now, R1,855 later. */
async function depositBooked() {
  const { p, agent } = await loftOnTheWebsite();
  const { body } = await request(app).post('/book/the-loft/reserve').send(guest(inDays(45), inDays(47), { plan: 'deposit' })).expect(200);
  await request(app).get(`/pay/${body.token}/return`).expect(303);
  return { p, agent, token: body.token };
}

test('the deposit is half, whole rands, and only for a stay at least 40 days off', () => {
  const today = '2027-01-01';
  assert.deepEqual(links.depositTerms('2027-02-10', 3710, today), { percent: 50, deposit: 1855, balance: 1855, due: '2027-01-11' });
  assert.deepEqual(links.depositTerms('2027-02-10', 3715, today), { percent: 50, deposit: 1858, balance: 1857, due: '2027-01-11' });
  assert.equal(links.depositTerms('2027-02-09', 3710, today), null, '39 days off: paid in full');
});

test('the reminder stages: a week before, three days before, on the day, then overdue', () => {
  const due = '2027-03-10';
  assert.equal(links.reminderStage(due, '2027-03-02'), 0);
  assert.equal(links.reminderStage(due, '2027-03-03'), 1);
  assert.equal(links.reminderStage(due, '2027-03-07'), 2);
  assert.equal(links.reminderStage(due, '2027-03-10'), 3);
  assert.equal(links.reminderStage(due, '2027-03-11'), 4);
});

test('the booking page offers a deposit only when the stay is far enough off', async () => {
  await loftOnTheWebsite();
  const far = (await request(app).get(`/book/the-loft/price?check_in=${inDays(45)}&check_out=${inDays(47)}&adults=2`).expect(200)).body;
  assert.equal(far.total, 3710);
  assert.deepEqual(far.deposit, { amount: 1855, balance: 1855, due: inDays(15), percent: 50 });
  const near = (await request(app).get(`/book/the-loft/price?check_in=${inDays(5)}&check_out=${inDays(7)}&adults=2`).expect(200)).body;
  assert.equal(near.deposit, null);

  await request(app).post('/book/the-loft/reserve').send(guest(inDays(5), inDays(7), { plan: 'deposit' })).expect(400, /too soon for a deposit/);
  assert.equal(inits().length, 0, 'no checkout started');
  assert.match((await request(app).get('/book/the-loft')).text, /name="plan"|data-plan/, 'the page can show the choice');
});

test('a deposit books the stay in Smoobu with the total open and the deposit paid', async () => {
  const { agent, token } = await depositBooked();
  assert.equal(inits()[0].body.amount, 185500, 'the deposit, not the stay');
  assert.equal(inits()[0].body.metadata.payment, 'deposit');

  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].price, 3710);
  assert.equal(reservations[0].prepayment, 1855);
  assert.match(reservations[0].notice, /Deposit R1[\s,]?855 paid/);
  assert.match(reservations[0].notice, new RegExp(`due by ${inDays(15)}`));
  assert.match(reservations[0].notice, new RegExp(`https://book\\.example\\.test/pay/${token}`));
  assert.match(told[0].body, /deposit/);

  const { body } = await agent.get('/api/payment-links').expect(200);
  assert.equal(body.links[0].status, 'booked');
  assert.equal(body.links[0].balance_open, true);
  assert.equal(body.links[0].balance, 1855);

  const page = await request(app).get(`/pay/${token}`).expect(200);
  assert.match(page.text, /Deposit paid/);
  assert.match(page.text, /Pay the balance/);
});

test('a booking paid in full stays as it was', async () => {
  await loftOnTheWebsite();
  const { body } = await request(app).post('/book/the-loft/reserve').send(guest(inDays(45), inDays(47))).expect(200);
  await request(app).get(`/pay/${body.token}/return`).expect(303);
  assert.equal(inits()[0].body.amount, 371000);
  assert.equal(reservations[0].prepayment, null);
  assert.match(reservations[0].notice, /Paid in full/);
  assert.doesNotMatch((await request(app).get(`/pay/${body.token}`)).text, /balance/i);
});

test('the guest pays the balance from their page: once, and Smoobu is marked paid', async () => {
  const { agent, token } = await depositBooked();
  const start = await request(app).post(`/pay/${token}/balance`).expect(303);
  assert.match(start.headers.location, /^https:\/\/checkout\.paystack\.test\/db/);
  assert.equal(inits()[1].body.amount, 185500);
  assert.equal(inits()[1].body.metadata.payment, 'balance');
  const again = await request(app).post(`/pay/${token}/balance`).expect(303);
  assert.equal(again.headers.location, start.headers.location, 'coming back reuses the same checkout');
  assert.equal(inits().length, 2);

  told = [];
  await request(app).get(`/pay/${token}/return`).expect(303);
  await request(app).get(`/pay/${token}/return`).expect(303);
  assert.deepEqual(markedPaid, [777], 'marked paid in Smoobu once');
  assert.equal(told.filter((n) => /Balance paid/.test(n.title)).length, 1);

  const page = await request(app).get(`/pay/${token}`).expect(200);
  assert.match(page.text, /Paid in full/);
  assert.doesNotMatch(page.text, /Pay the balance/);
  await request(app).post(`/pay/${token}/balance`).expect(303, /e=There%20is%20no%20balance/);
  const { body } = await agent.get('/api/payment-links').expect(200);
  assert.equal(body.links[0].balance_open, false);
});

test('Paystack\'s webhook settles the balance too, and an unsigned one is refused', async () => {
  const { token } = await depositBooked();
  const start = await request(app).post(`/pay/${token}/balance`).expect(303);
  const reference = start.headers.location.split('/').pop();
  const event = JSON.stringify({ event: 'charge.success', data: { reference } });
  await request(app).post('/paystack/webhook').set('Content-Type', 'application/json')
    .set('x-paystack-signature', 'not-the-signature').send(event).expect(401);
  assert.deepEqual(markedPaid, []);
  await request(app).post('/paystack/webhook').set('Content-Type', 'application/json')
    .set('x-paystack-signature', sign(event)).send(event).expect(200);
  assert.deepEqual(markedPaid, [777]);
});

test('a balance Smoobu will not mark paid is still recorded, and the owner is told to do it', async () => {
  const { token } = await depositBooked();
  smoobu.markReservationPaid = async () => { throw new Error('Failed validation'); };
  await request(app).post(`/pay/${token}/balance`).expect(303);
  told = [];
  await request(app).get(`/pay/${token}/return`).expect(303);
  assert.match(told[0].body, /mark it paid there/);
  assert.match((await request(app).get(`/pay/${token}`)).text, /Paid in full/);
});

test('reminders: one message per stage, with the link; then the owner is told it is overdue', async () => {
  const { token } = await depositBooked();
  const due = inDays(15);
  told = [];

  assert.deepEqual(await links.remindBalances({ today: addDays(due, -8) }), [], 'more than a week off: nothing');
  assert.equal((await links.remindBalances({ today: addDays(due, -7) })).length, 1);
  assert.equal((await links.remindBalances({ today: addDays(due, -7) })).length, 0, 'not twice the same day');
  assert.equal(mock.calls.sendMessageToGuest.length, 1);
  const first = mock.calls.sendMessageToGuest[0];
  assert.equal(first.reservationId, 777);
  assert.match(first.subject, /Balance for your stay at The loft/);
  assert.match(first.messageBody, /^Hi Ana,/);
  assert.match(first.messageBody, /R1[\s,]?855/);
  assert.match(first.messageBody, new RegExp(`https://book\\.example\\.test/pay/${token}`));

  await links.remindBalances({ today: addDays(due, -3) });
  await links.remindBalances({ today: due });
  assert.equal(mock.calls.sendMessageToGuest.length, 3);
  assert.match(mock.calls.sendMessageToGuest[2].messageBody, /is due today/);

  await links.remindBalances({ today: addDays(due, 1) });
  await links.remindBalances({ today: addDays(due, 2) });
  assert.equal(mock.calls.sendMessageToGuest.length, 3, 'nothing more to the guest once overdue');
  assert.equal(told.filter((n) => /Balance overdue/.test(n.title)).length, 1, 'the owner is told once');
});

test('a reminder skipped stage is not sent late, and nothing goes once the balance is paid', async () => {
  const { token } = await depositBooked();
  const due = inDays(15);
  await links.remindBalances({ today: addDays(due, -2) });
  assert.equal(mock.calls.sendMessageToGuest.length, 1, 'only the latest stage, not the missed week-before one');

  await request(app).post(`/pay/${token}/balance`).expect(303);
  await request(app).get(`/pay/${token}/return`).expect(303);
  await links.remindBalances({ today: due });
  assert.equal(mock.calls.sendMessageToGuest.length, 1);
});

test('no reminder for a booking cancelled in Smoobu', async () => {
  const { p } = await depositBooked();
  await seedBooking({ property: p, smoobu_id: 777, status: 'cancelled', check_in: inDays(45), check_out: inDays(47) });
  await links.remindBalances({ today: inDays(15) });
  assert.equal(mock.calls.sendMessageToGuest.length, 0);
});

test('a reminder Smoobu refuses is reported to the owner, not retried', async () => {
  await depositBooked();
  mock.makeFail({ name: 'sendMessageToGuest', error: new Error('Smoobu is down') });
  told = [];
  await links.remindBalances({ today: inDays(8) });
  assert.equal(told.filter((n) => /Balance reminder not sent/.test(n.title)).length, 1);
  await links.remindBalances({ today: inDays(8) });
  assert.equal(told.filter((n) => /Balance reminder not sent/.test(n.title)).length, 1, 'once, not every run');
});

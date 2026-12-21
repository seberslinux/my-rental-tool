const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedBooking, seedCleaner, linkCleanerToProperty, loginAs } = require('../helpers/seed');
const { inDays, todayISO } = require('../helpers/dates');
const mock = require('../helpers/mock-smoobu');
const paystack = require('../../src/services/paystack');
const notifyModule = require('../../src/services/notify');
const accounts = require('../../src/services/payment-accounts');
const { pool } = require('../../src/db/database');

/**
 * Changing a booking: a longer stay, its details, cancelling it.
 *
 * Every Smoobu write goes to the mock. A stay runs from day 30 to day 32;
 * the nights after it are priced and free unless a test says otherwise.
 */

const SECRET = 'sk_test_stay_extensions';
let app;
let notes;
let paystackState;
const originalNotify = notifyModule.notify;

function fakePaystack(url, opts) {
  const body = opts.body ? JSON.parse(opts.body) : null;
  let data;
  if (url.endsWith('/transaction/initialize')) {
    data = { authorization_url: `https://checkout.paystack.test/${body.reference}`, reference: body.reference };
    paystackState.amount = body.amount;
    paystackState.reference = body.reference;
  } else if (url.endsWith('/balance')) {
    data = [{ currency: 'ZAR', balance: 0 }];
  } else if (url.includes('/transaction/verify/')) {
    data = { status: 'success', amount: paystackState.amount, currency: 'ZAR', paid_at: new Date().toISOString() };
  }
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ status: true, data }) });
}

test.before(async () => { app = await getApp(); });
test.beforeEach(async () => {
  await resetDb();
  mock.reset();
  process.env.SMOOBU_DIRECT_CHANNEL_ID = '3697409';
  paystackState = {};
  paystack.setFetch(fakePaystack);
  notes = [];
  notifyModule.notify = async (n) => { notes.push(n); };
});
test.after(async () => {
  paystack.setFetch(null);
  notifyModule.notify = originalNotify;
  delete process.env.SMOOBU_DIRECT_CHANNEL_ID;
  await closePool();
});

/** A property with a cleaning fee on file and nights priced from day 30. */
async function lodge(owner, { prices = [2000, 2000, 2400, 2600, 2600], taken = [], account = true } = {}) {
  const p = await seedProperty({ owner, name: 'Hill Top Lodge' });
  if (account) await accounts.connect(p.id, { secretKey: SECRET, accountName: 'Joint account' });
  await pool.query('UPDATE properties SET guest_markup_airbnb = 20.5 WHERE id = $1', [p.id]);
  const listing = (await pool.query(
    `INSERT INTO peer_listings (airbnb_id, name, property_id, is_own) VALUES ($1, 'The Hill Top Lodge', $2, TRUE) RETURNING id`,
    [String(p.id * 1000 + 7), p.id]
  )).rows[0];
  await pool.query('INSERT INTO peer_cleaning_fees (listing_id, check_in, nights, fee) VALUES ($1, $2, 2, 500)', [listing.id, inDays(10)]);
  const rates = {};
  prices.forEach((price, i) => {
    const date = inDays(30 + i);
    rates[date] = { price, available: taken.includes(date) ? 0 : 1, min_length_of_stay: 2 };
  });
  mock.setDailyRates({ [p.smoobu_id]: rates });
  return p;
}

/** A stay, with the guest details Smoobu's payload would carry (the seed helper stores none). */
async function stayOf(property, { raw_payload: raw, ...overrides } = {}) {
  const b = await seedBooking({
    property, smoobu_id: 5001, guest_name: 'Anna Guest', check_in: inDays(30), check_out: inDays(32), platform: 'Airbnb', ...overrides,
  });
  const payload = raw || JSON.stringify({ firstname: 'Anna', lastname: 'Guest', email: 'anna@example.com', phone: '082 000 0000', adults: 2, children: 1 });
  await pool.query('UPDATE bookings SET raw_payload = $2::jsonb WHERE smoobu_id = $1', [b.smoobu_id, payload]);
  return b;
}

async function signedIn(role = 'admin') {
  const user = await seedUser({ role });
  const agent = await getAgent();
  await loginAs(agent, user);
  return { user, agent };
}

async function cleanOn(property, booking, date) {
  const cleaner = await seedCleaner({ name: 'Bea' });
  await linkCleanerToProperty(cleaner, property);
  const { rows } = await pool.query(
    `INSERT INTO cleaning_jobs (property_id, cleaner_id, booking_id, cleaning_date, start_time, end_time, status)
     VALUES ($1, $2, $3, $4, '10:00', '13:00', 'confirmed') RETURNING id`,
    [property.id, cleaner.id, booking.smoobu_id, date]
  );
  return { cleaner, jobId: rows[0].id };
}

const extensions = async () => (await pool.query('SELECT * FROM booking_extensions')).rows;

// --- the quote -------------------------------------------------------------

test('a quote for staying on prices the extra nights alone, with no cleaning fee and no minimum stay', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p);

  const { body } = await agent.post('/api/bookings/5001/extension/quote').send({ check_out: inDays(33) }).expect(200);
  assert.equal(body.extra_nights, 1);
  assert.equal(body.from, inDays(32));
  assert.equal(body.new_check_out, inDays(33));
  assert.equal(body.available, true, 'one night is fine though Smoobu\'s minimum is two');
  assert.equal(body.cleaning, 0);
  // 2400 × 1.205 = 2892, to the nearest ten, and 10% below it.
  assert.equal(body.airbnb_total, 2890);
  assert.equal(body.amount, 2600);
  assert.equal(body.guest_has_email, true);
  assert.equal(body.booking.guest, 'Anna');
  assert.ok(!JSON.stringify(body).includes('anna@example.com'), 'the quote does not carry the guest\'s contact details');
});

test('a quote says which nights are taken', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user, { taken: [inDays(33)] });
  await stayOf(p);
  const { body } = await agent.post('/api/bookings/5001/extension/quote').send({ check_out: inDays(34) }).expect(200);
  assert.equal(body.available, false);
  assert.deepEqual(body.taken, [inDays(33)]);
});

test('the new check-out must be after the current one', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p);
  const res = await agent.post('/api/bookings/5001/extension/quote').send({ check_out: inDays(32) }).expect(400);
  assert.match(res.body.error, /must be later/);
});

test('a block and a cancelled booking cannot be extended', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p, { smoobu_id: 5002, platform: 'Blocked channel' });
  await stayOf(p, { smoobu_id: 5003, status: 'cancelled' });
  await agent.post('/api/bookings/5002/extension/quote').send({ check_out: inDays(33) }).expect(400);
  await agent.post('/api/bookings/5003/extension/quote').send({ check_out: inDays(33) }).expect(409);
});

// --- booked at once ----------------------------------------------------------

test('extending a stay the guest paid for directly books the extra nights in Smoobu and moves the clean', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  const b = await stayOf(p);
  const { cleaner, jobId } = await cleanOn(p, b, inDays(32));

  const { body } = await agent.post('/api/bookings/5001/extension')
    .send({ check_out: inDays(34), pay: 'paid', amount: 4500, note: 'EFT received' }).expect(201);
  assert.equal(body.mode, 'booked');
  assert.equal(body.paid, true);
  assert.equal(body.check_in, inDays(32));
  assert.equal(body.check_out, inDays(34));

  assert.equal(mock.calls.createReservation.length, 1);
  const sent = mock.calls.createReservation[0];
  assert.equal(sent.apartmentId, p.smoobu_id);
  assert.equal(sent.channelId, 3697409);
  assert.equal(sent.arrivalDate, inDays(32), 'it starts the day the stay was going to end');
  assert.equal(sent.departureDate, inDays(34));
  assert.equal(sent.price, 4500);
  assert.equal(sent.paid, true);
  assert.equal(sent.firstName, 'Anna');
  assert.equal(sent.email, 'anna@example.com');
  assert.equal(sent.adults, 2);
  assert.equal(sent.children, 1);
  assert.match(sent.notice, /Extension of booking 5001\. Paid directly to the host\. EFT received/);

  const rows = await extensions();
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].parent_smoobu_id), 5001);
  assert.equal(Number(rows[0].extension_smoobu_id), body.booking_id);
  assert.equal(rows[0].created_by, user.id);

  const jobs = (await pool.query('SELECT id FROM cleaning_jobs WHERE id = $1', [jobId])).rows;
  assert.equal(jobs.length, 0, 'the clean on the old last day is off');
  const told = (await pool.query("SELECT body FROM notifications WHERE event = 'job_cancelled' AND cleaner_id = $1", [cleaner.id])).rows[0];
  assert.ok(told, 'the cleaner is told');
  assert.match(told.body, /staying on/);
  assert.doesNotMatch(told.body, /cancelled/);
});

test('a clean arranged by hand, with no booking on it, moves too', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  const b = await stayOf(p);
  const { jobId } = await cleanOn(p, b, inDays(32));
  await pool.query('UPDATE cleaning_jobs SET booking_id = NULL WHERE id = $1', [jobId]);
  // Another day's clean at the same place has nothing to do with this stay.
  const other = await pool.query(
    `INSERT INTO cleaning_jobs (property_id, cleaning_date, start_time, end_time, status)
     VALUES ($1, $2, '10:00', '13:00', 'pending') RETURNING id`, [p.id, inDays(20)]);

  await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(34), pay: 'paid' }).expect(201);

  assert.equal((await pool.query('SELECT id FROM cleaning_jobs WHERE id = $1', [jobId])).rows.length, 0);
  assert.equal((await pool.query('SELECT id FROM cleaning_jobs WHERE id = $1', [other.rows[0].id])).rows.length, 1);
});

test('"will pay later" books the nights as not yet paid', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p);
  const { body } = await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(33), pay: 'unpaid' }).expect(201);
  assert.equal(body.paid, false);
  assert.equal(body.amount, 2600, 'the amount defaults to the quote');
  assert.equal(mock.calls.createReservation[0].paid, false);
  assert.match(mock.calls.createReservation[0].notice, /Not yet paid/);
});

test('nights somebody else has are not booked', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user, { taken: [inDays(32)] });
  await stayOf(p);
  const res = await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(33), pay: 'paid' }).expect(409);
  assert.match(res.body.error, /Not available/);
  assert.equal(mock.calls.createReservation.length, 0);
  assert.equal((await extensions()).length, 0);
});

test('when Smoobu refuses, nothing is recorded and the clean stays', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  const b = await stayOf(p);
  const { jobId } = await cleanOn(p, b, inDays(32));
  mock.makeFail(Object.assign(new Error('Request failed'), { response: { data: { detail: 'Failed validation' } } }), 'createReservation');

  const res = await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(33), pay: 'paid' }).expect(502);
  assert.match(res.body.error, /Smoobu refused: Failed validation/);
  assert.equal((await extensions()).length, 0);
  assert.equal((await pool.query('SELECT id FROM cleaning_jobs WHERE id = $1', [jobId])).rows.length, 1);
});

test('a stay already extended is extended from its last booking, not its first', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p);
  const first = (await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(33), pay: 'paid' }).expect(201)).body;
  const res = await agent.post('/api/bookings/5001/extension/quote').send({ check_out: inDays(34) }).expect(409);
  assert.match(res.body.error, new RegExp(`extend booking ${first.booking_id} instead`));
});

// --- a payment link -----------------------------------------------------------

test('a payment link for the extra nights books and joins them once it is paid', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  const b = await stayOf(p);
  const { jobId } = await cleanOn(p, b, inDays(32));

  const { body } = await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(34) }).expect(201);
  assert.equal(body.mode, 'link');
  assert.match(body.url, new RegExp(`/pay/${body.link.token}$`));
  assert.equal(body.link.check_in, inDays(32));
  assert.equal(body.link.check_out, inDays(34));
  // (2400 + 2600) with the 20.5% markup, each night rounded up, no cleaning: 2892 + 3133 = 6025 → 6030, less 10%.
  assert.equal(body.link.amount, 5430);
  assert.equal(Number(body.link.extends_smoobu_id), 5001);
  assert.equal(mock.calls.createReservation.length, 0, 'nothing is booked until it is paid');
  assert.equal((await pool.query('SELECT id FROM cleaning_jobs WHERE id = $1', [jobId])).rows.length, 1, 'and the clean stays until then');

  await request(app).post(`/pay/${body.link.token}/start`).expect(303);
  await request(app).get(`/pay/${body.link.token}/return?reference=${paystackState.reference}`).expect(303);

  assert.equal(mock.calls.createReservation.length, 1);
  const sent = mock.calls.createReservation[0];
  assert.equal(sent.arrivalDate, inDays(32));
  assert.match(sent.notice, /^Extension of booking 5001\. Paid in full via Paystack/);
  const rows = await extensions();
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].parent_smoobu_id), 5001);
  assert.equal((await pool.query('SELECT id FROM cleaning_jobs WHERE id = $1', [jobId])).rows.length, 0);
});

test('a payment link needs an email: asked for when the booking has none, and used when given', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p, { raw_payload: JSON.stringify({ firstname: 'Anna', adults: 2 }) });
  const quote = (await agent.post('/api/bookings/5001/extension/quote').send({ check_out: inDays(33) }).expect(200)).body;
  assert.equal(quote.guest_has_email, false);
  const refused = await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(33) }).expect(400);
  assert.match(refused.body.error, /email/);
  const ok = await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(33), email: 'anna@new.example' }).expect(201);
  assert.equal(ok.body.link.email, 'anna@new.example');
});

// --- one stay, to everybody else ---------------------------------------------------

test('Home shows an extended stay as one stay: no departure in the middle of it', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await seedBooking({ property: p, smoobu_id: 6001, guest_name: 'Anna Guest', check_in: inDays(1), check_out: inDays(3), platform: 'Airbnb' });
  await seedBooking({ property: p, smoobu_id: 6002, guest_name: 'Anna Guest', check_in: inDays(3), check_out: inDays(5), platform: 'Direct booking' });

  const apart = (await agent.get('/api/dashboard/today').expect(200)).body;
  const before = JSON.stringify(apart);
  assert.ok(before.includes('out:6001'), 'unjoined, the first booking reads as a departure');

  await pool.query('INSERT INTO booking_extensions (extension_smoobu_id, parent_smoobu_id) VALUES (6002, 6001)');
  const after = JSON.stringify((await agent.get('/api/dashboard/today').expect(200)).body);
  assert.ok(!after.includes('out:6001'), 'joined, nobody leaves on the day in the middle');
  assert.ok(!after.includes('in:6001'), 'and the arrival is the one stay\'s, under the booking that ends it');
  assert.ok(after.includes('out:6002'), 'the departure is the stay\'s real last day');
});

test('the cleaning calendar and the upcoming checkouts skip the day in the middle too', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await seedBooking({ property: p, smoobu_id: 6001, guest_name: 'Anna Guest', check_in: todayISO(), check_out: inDays(1), platform: 'Airbnb' });
  await seedBooking({ property: p, smoobu_id: 6002, guest_name: 'Anna Guest', check_in: inDays(1), check_out: inDays(2), platform: 'Direct booking' });
  const calendar = async () => (await agent.get(`/api/cleaners/calendar?from=${todayISO()}&to=${inDays(3)}`).expect(200)).body;
  const leaving = async () => (await agent.get('/api/dashboard/stats').expect(200)).body.upcoming_checkouts.map((b) => Number(b.smoobu_id));
  const mid = (cal) => (cal.days || cal)[inDays(1)] || { checkouts: [], checkins: [] };

  assert.equal(mid(await calendar()).checkouts.length, 1, 'unjoined, the first booking checks out');
  assert.deepEqual(await leaving(), [6001, 6002]);

  await pool.query('INSERT INTO booking_extensions (extension_smoobu_id, parent_smoobu_id) VALUES (6002, 6001)');
  const cal = await calendar();
  assert.equal(mid(cal).checkouts.length, 0, 'joined, nobody leaves that day');
  assert.equal(mid(cal).checkins.length, 0, 'and nobody arrives');
  assert.equal(((cal.days || cal)[inDays(2)] || { checkouts: [] }).checkouts.length, 1, 'the stay ends on its real last day');
  assert.deepEqual(await leaving(), [6002]);
});

test('a booking that has been extended is not given a checkout clean of its own', async () => {
  const { assignCleanerForCheckout } = require('../../src/services/cleaner-assignment');
  const admin = await seedUser({ role: 'admin' });
  const p = await lodge(admin);
  const b = await stayOf(p);
  await pool.query('INSERT INTO booking_extensions (extension_smoobu_id, parent_smoobu_id) VALUES (5999, 5001)');
  assert.equal(await assignCleanerForCheckout(b), null);
  assert.equal((await pool.query('SELECT id FROM cleaning_jobs WHERE property_id = $1', [p.id])).rows.length, 0);
});

// --- details ------------------------------------------------------------------------

test('a direct booking\'s details change in Smoobu, and only what was asked', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p, { platform: 'Direct booking' });

  const { body } = await agent.put('/api/bookings/5001').send({ adults: 3, children: 0, arrival_time: '16:30', paid: true, note: 'Late arrival' }).expect(200);
  assert.deepEqual(body.changed.sort(), ['adults', 'arrival_time', 'children', 'note', 'paid']);
  assert.equal(mock.calls.updateReservation.length, 1);
  assert.equal(mock.calls.updateReservation[0].reservationId, 5001);
  assert.deepEqual(mock.calls.updateReservation[0].fields, { adults: 3, children: 0, arrivalTime: '16:30', priceStatus: 1, notice: 'Late arrival' });
});

test('dates are not something a booking can be changed to', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p, { platform: 'Direct booking' });
  const res = await agent.put('/api/bookings/5001').send({ check_out: inDays(40), departureDate: inDays(40) }).expect(400);
  assert.match(res.body.error, /Nothing to change/);
  assert.equal(mock.calls.updateReservation.length, 0);
});

test('bad details are refused before Smoobu hears of them', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p, { platform: 'Direct booking' });
  await agent.put('/api/bookings/5001').send({ adults: 0 }).expect(400);
  await agent.put('/api/bookings/5001').send({ email: 'not-an-email' }).expect(400);
  await agent.put('/api/bookings/5001').send({ arrival_time: '4pm' }).expect(400);
  await agent.put('/api/bookings/5001').send({ price: -5 }).expect(400);
  assert.equal(mock.calls.updateReservation.length, 0);
});

test('a channel\'s booking is neither edited nor cancelled here', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p, { platform: 'Airbnb' });
  const edit = await agent.put('/api/bookings/5001').send({ adults: 3 }).expect(409);
  assert.match(edit.body.error, /came through Airbnb/);
  const cancel = await agent.post('/api/bookings/5001/cancel').expect(409);
  assert.match(cancel.body.error, /cancel it there/);
  assert.equal(mock.calls.updateReservation.length, 0);
  assert.equal(mock.calls.cancelReservation.length, 0);
});

// --- cancelling ----------------------------------------------------------------------

test('cancelling a direct booking cancels it in Smoobu, here, and for the cleaner', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  const b = await stayOf(p, { platform: 'Direct booking' });
  const { jobId } = await cleanOn(p, b, inDays(32));

  const { body } = await agent.post('/api/bookings/5001/cancel').expect(200);
  assert.equal(body.cancelled, true);
  assert.equal(body.paid_through_link, null);
  assert.deepEqual(mock.calls.cancelReservation, [{ reservationId: 5001 }]);
  assert.equal((await pool.query('SELECT status FROM bookings WHERE smoobu_id = 5001')).rows[0].status, 'cancelled');
  assert.equal((await pool.query('SELECT id FROM cleaning_jobs WHERE id = $1', [jobId])).rows.length, 0);

  const again = await agent.post('/api/bookings/5001/cancel').expect(409);
  assert.match(again.body.error, /already cancelled/);
  assert.equal(mock.calls.cancelReservation.length, 1);
});

test('cancelling says what the guest paid through a link, and that it is not refunded', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p, { platform: 'Direct booking' });
  await pool.query(
    `INSERT INTO payment_links (token, property_id, check_in, check_out, first_name, email, amount_cents, status, expires_at, smoobu_reservation_id)
     VALUES ('tok-paid', $1, $2, $3, 'Anna', 'anna@example.com', 588000, 'booked', NOW() + interval '1 day', 5001)`,
    [p.id, inDays(30), inDays(32)]
  );
  const { body } = await agent.post('/api/bookings/5001/cancel').expect(200);
  assert.equal(body.paid_through_link, 5880);
  assert.match(body.refund, /Not refunded/);
});

test('a stay with an extension is cancelled from the end: the extension first', async () => {
  const { user, agent } = await signedIn();
  const p = await lodge(user);
  await stayOf(p, { platform: 'Direct booking' });
  const ext = (await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(33), pay: 'paid' }).expect(201)).body;
  // The extension as the webhook would have stored it.
  await seedBooking({ property: p, smoobu_id: ext.booking_id, guest_name: 'Anna Guest', check_in: inDays(32), check_out: inDays(33), platform: 'Direct booking' });

  const refused = await agent.post('/api/bookings/5001/cancel').expect(409);
  assert.match(refused.body.error, new RegExp(`extended by booking ${ext.booking_id}`));

  await agent.post(`/api/bookings/${ext.booking_id}/cancel`).expect(200);
  // With the extension off, the first booking stands alone again.
  await agent.post('/api/bookings/5001/extension/quote').send({ check_out: inDays(33) }).expect(200);
  await agent.post('/api/bookings/5001/cancel').expect(200);
});

// --- who may -----------------------------------------------------------------------------

test('a property manager cannot touch a booking at a property they do not manage', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await lodge(admin);
  await stayOf(p, { platform: 'Direct booking' });
  const { agent } = await signedIn('property_manager');

  await agent.post('/api/bookings/5001/extension/quote').send({ check_out: inDays(33) }).expect(404);
  await agent.post('/api/bookings/5001/extension').send({ check_out: inDays(33), pay: 'paid' }).expect(404);
  await agent.put('/api/bookings/5001').send({ adults: 3 }).expect(404);
  await agent.post('/api/bookings/5001/cancel').expect(404);
  assert.equal(mock.calls.createReservation.length + mock.calls.updateReservation.length + mock.calls.cancelReservation.length, 0);
});

test('nobody signed out changes a booking', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await lodge(admin);
  await stayOf(p, { platform: 'Direct booking' });
  await request(app).post('/api/bookings/5001/cancel').expect(401);
  await request(app).post('/api/bookings/5001/extension').send({ check_out: inDays(33), pay: 'paid' }).expect(401);
  assert.equal(mock.calls.cancelReservation.length, 0);
});

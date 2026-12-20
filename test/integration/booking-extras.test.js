/**
 * The guest's phone and WhatsApp number on the booking sheet, and where
 * the guest came from: from Smoobu, the website form, or the host.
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
const { whatsappNumber } = require('../../src/services/booking-extras');
const { pool } = require('../../src/db/database');

let app;
const originalNotify = notifyModule.notify;
const originalCreate = smoobu.createReservation;

function fakePaystack(url, opts) {
  const body = opts.body ? JSON.parse(opts.body) : null;
  const data = url.endsWith('/transaction/initialize')
    ? { authorization_url: `https://checkout.paystack.test/${body.reference}`, reference: body.reference } : [];
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ status: true, data }) });
}

test.before(async () => { app = await getApp(); });
test.beforeEach(async () => {
  await resetDb();
  mock.reset();
  paystack.setFetch(fakePaystack);
  smoobu.createReservation = async () => ({ id: 777 });
  notifyModule.notify = async () => {};
});
test.after(async () => {
  paystack.setFetch(null);
  smoobu.createReservation = originalCreate;
  notifyModule.notify = originalNotify;
  await closePool();
});

async function stay(p, { smoobuId, platform = 'Airbnb', phone = '' }) {
  await seedBooking({ property: p, smoobu_id: smoobuId, platform, guest_name: 'Sam Guest', check_in: inDays(10), check_out: inDays(12) });
  await pool.query(`UPDATE bookings SET raw_payload = $1 WHERE smoobu_id = $2`, [JSON.stringify({ phone }), smoobuId]);
}

const sheet = async (agent, smoobuId) => {
  const { body } = await agent.get('/api/bookings').expect(200);
  return body.bookings.find((b) => Number(b.smoobu_id) === smoobuId);
};

test('a phone number becomes something WhatsApp can open', () => {
  assert.equal(whatsappNumber('082 123 4567'), '27821234567', 'a South African number written locally');
  assert.equal(whatsappNumber('+44 7700 900123'), '447700900123');
  assert.equal(whatsappNumber('0049 (151) 2345-6789'), '4915123456789');
  assert.equal(whatsappNumber('+27-82-123-4567'), '27821234567');
  assert.equal(whatsappNumber(''), null);
  assert.equal(whatsappNumber('call me'), null);
  assert.equal(whatsappNumber('12345'), null, 'too short to be a number');
});

test("a channel stay: Smoobu's phone, and the channel as where the guest came from", async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin });
  await stay(p, { smoobuId: 601, phone: '+49 151 2345 6789' });
  await stay(p, { smoobuId: 602, platform: 'Booking.com' });
  const agent = await getAgent();
  await loginAs(agent, admin);

  const a = await sheet(agent, 601);
  assert.deepEqual([a.guest_phone, a.whatsapp, a.lead_source, a.lead_source_set], ['+49 151 2345 6789', '4915123456789', 'Airbnb', false]);
  const b = await sheet(agent, 602);
  assert.deepEqual([b.guest_phone, b.whatsapp, b.lead_source], [null, null, 'Booking.com']);
});

test('the host adds a phone and a lead source; clearing them brings back the automatic ones', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin });
  await stay(p, { smoobuId: 603, platform: 'Booking.com' });
  const agent = await getAgent();
  await loginAs(agent, admin);

  await agent.put('/api/bookings/603/extras').send({ phone: 'not a number' }).expect(400, /country code/);
  await agent.put('/api/bookings/603/extras').send({ lead_source: 'Carrier pigeon' }).expect(400);

  let r = await agent.put('/api/bookings/603/extras').send({ phone: '082 123 4567' }).expect(200);
  assert.deepEqual([r.body.guest_phone, r.body.whatsapp, r.body.lead_source], ['082 123 4567', '27821234567', 'Booking.com']);
  r = await agent.put('/api/bookings/603/extras').send({ lead_source: 'Instagram' }).expect(200);
  assert.deepEqual([r.body.guest_phone, r.body.lead_source, r.body.lead_source_set], ['082 123 4567', 'Instagram', true], 'saving one keeps the other');

  const s = await sheet(agent, 603);
  assert.deepEqual([s.whatsapp, s.lead_source], ['27821234567', 'Instagram']);

  r = await agent.put('/api/bookings/603/extras').send({ phone: '', lead_source: '' }).expect(200);
  assert.deepEqual([r.body.guest_phone, r.body.lead_source, r.body.lead_source_set], [null, 'Booking.com', false]);
});

test("another manager cannot change a stay that isn't theirs", async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin });
  await stay(p, { smoobuId: 604 });
  const other = await seedUser({ role: 'property_manager' });
  await seedProperty({ owner: other, name: 'Elsewhere' });
  const agent = await getAgent();
  await loginAs(agent, other);
  await agent.put('/api/bookings/604/extras').send({ phone: '082 123 4567' }).expect(403);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM booking_extras')).rows[0].n, 0);
});

test('a website guest says how they heard of us, and it shows as where they came from', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin, name: 'The loft', max_guests: 3 });
  const rates = {};
  for (let i = 1; i <= 60; i++) rates[inDays(i)] = { price: 1500, available: 1, min_length_of_stay: 2 };
  mock.setDailyRates({ [p.smoobu_id]: rates });
  await accounts.connect(p.id, { secretKey: 'sk_live_website', accountName: 'Francesca' });
  const agent = await getAgent();
  await loginAs(agent, admin);
  await agent.put(`/api/payment-links/website/${p.id}`).send({ enabled: true, slug: 'the-loft' }).expect(200);

  assert.match((await request(app).get('/book/the-loft')).text, /How did you hear about us\?/);

  const guest = { check_in: inDays(5), check_out: inDays(7), adults: 2, first_name: 'Ana', email: 'ana@example.com', phone: '082 555 1234', agreed: true };
  await request(app).post('/book/the-loft/reserve').send({ ...guest, heard_from: 'Instagram' }).expect(200);
  await request(app).post('/book/the-loft/reserve').send({ ...guest, check_in: inDays(15), check_out: inDays(17), heard_from: '<script>' }).expect(200);
  const saved = (await pool.query('SELECT heard_from FROM payment_links ORDER BY id')).rows.map((r) => r.heard_from);
  assert.deepEqual(saved, ['Instagram', null], 'only answers from the list are kept');

  // The stay, once it is in Smoobu and synced back: phone and answer from the link.
  const link = (await pool.query('SELECT id FROM payment_links ORDER BY id LIMIT 1')).rows[0];
  await pool.query(`UPDATE payment_links SET status = 'booked', smoobu_reservation_id = 777 WHERE id = $1`, [link.id]);
  await stay(p, { smoobuId: 777, platform: 'Direct booking' });
  const s = await sheet(agent, 777);
  assert.deepEqual([s.guest_phone, s.whatsapp, s.lead_source], ['082 555 1234', '27825551234', 'Website · Instagram']);
});

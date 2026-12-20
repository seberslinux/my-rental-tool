const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const request = require('supertest');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedBooking } = require('../helpers/seed');
const { inDays } = require('../helpers/dates');
const mockSmoobu = require('../helpers/mock-smoobu');
const { pool } = require('../../src/db/database');

/**
 * Claude reading and answering guests through the MCP connector.
 *
 * Every send goes to the mock Smoobu. Nothing in this file can reach a
 * real guest.
 */

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const LOFT_BOOKING = 910001;
const LODGE_BOOKING = 910002;
let app;

test.before(async () => { app = await getApp(); });
test.beforeEach(async () => { await resetDb(); mockSmoobu.reset(); });
test.after(() => closePool());

/** Claude's sign-in as `user`: an access token. */
async function connect(user) {
  const client = (await request(app).post('/register').send({
    client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  }).expect(201)).body;
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const auth = await request(app).get('/authorize').query({
    response_type: 'code', client_id: client.client_id, redirect_uri: CALLBACK,
    code_challenge: challenge, code_challenge_method: 'S256', state: 's',
  }).expect(302);
  const consent = auth.headers.location;
  const requestId = new URL(consent, 'http://x').searchParams.get('request');
  const browser = await getAgent();
  await browser.post('/oauth/consent/login').type('form').send({ request: requestId, email: user.email, password: user._plaintextPassword }).expect(303);
  const csrf = (await browser.get(consent).expect(200)).text.match(/name="csrf" value="([^"]+)"/)[1];
  const back = await browser.post('/oauth/consent').type('form').send({ request: requestId, csrf, decision: 'allow' }).expect(302);
  const code = new URL(back.headers.location).searchParams.get('code');
  const tokens = (await request(app).post('/token').type('form').send({
    grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: CALLBACK,
  }).expect(200)).body;
  return tokens.access_token;
}

async function rpc(token, method, params = {}) {
  return request(app).post('/mcp').set('Authorization', `Bearer ${token}`)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method, params });
}

async function callTool(token, name, args = {}) {
  const res = await rpc(token, 'tools/call', { name, arguments: args });
  assert.equal(res.status, 200, res.text);
  const r = res.body.result;
  return { error: r.isError ? r.content[0].text : null, data: r.isError ? null : JSON.parse(r.content[0].text) };
}

/**
 * An owner with two properties and a manager of one of them. The loft's
 * guest wrote last; at the lodge, you did.
 */
async function setup() {
  const admin = await seedUser({ role: 'admin' });
  const loft = await seedProperty({ owner: admin, name: 'The loft', smoobu_id: 3300001 });
  const lodge = await seedProperty({ owner: admin, name: 'Hill Top Lodge', smoobu_id: 3300002 });
  const manager = await seedUser({ role: 'property_manager' });
  await pool.query(`INSERT INTO user_properties (user_id, property_id, role) VALUES ($1, $2, 'manager')`, [manager.id, loft.id]);

  await seedBooking({
    property: loft, smoobu_id: LOFT_BOOKING, guest_name: 'Sam Guestson',
    check_in: inDays(18), check_out: inDays(20), platform: 'Booking.com', num_guests: 2,
  });
  await pool.query('UPDATE bookings SET children = 1 WHERE smoobu_id = $1', [LOFT_BOOKING]);
  await seedBooking({
    property: lodge, smoobu_id: LODGE_BOOKING, guest_name: 'Kim Otherguest',
    check_in: inDays(30), check_out: inDays(33), platform: 'Airbnb',
  });

  mockSmoobu.setMessages({
    [LOFT_BOOKING]: [
      { id: 12, type: 1, subject: '', message: '', messageHtml: '<p>Hi! What time can we <b>check in</b>?</p>', createdAt: '2026-11-10 09:14:00' },
      { id: 11, type: 2, subject: 'Welcome', message: 'Looking forward to having you.', createdAt: '2026-11-09 18:00:00' },
    ],
    [LODGE_BOOKING]: [
      { id: 21, type: 1, message: 'Is there parking?', createdAt: '2026-11-01 08:00:00' },
      { id: 22, type: 2, message: 'Yes, in the driveway.', createdAt: '2026-11-01 09:00:00' },
    ],
  });
  mockSmoobu.setThreads([
    {
      booking: { id: LOFT_BOOKING, guest_name: 'Sam Guestson' },
      apartment: { id: 3300001, name: 'Smoobu loft name' },
      latest_message: { id: 12, type: 1, text_content: '', html_content: '<p>Hi! What time can we check in?</p>', created_at: '2026-11-10 09:14:00' },
    },
    {
      booking: { id: LODGE_BOOKING, guest_name: 'Kim Otherguest' },
      apartment: { id: 3300002, name: 'Smoobu lodge name' },
      latest_message: { id: 22, type: 2, text_content: 'Yes, in the driveway.', created_at: '2026-11-01 09:00:00' },
    },
  ]);
  return { admin, manager, loft, lodge };
}

test('the three message tools are offered, and the reply tool asks for the user\'s yes first', async () => {
  const { admin } = await setup();
  const token = await connect(admin);
  const tools = (await rpc(token, 'tools/list')).body.result.tools;
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const name of ['list_conversations', 'read_conversation', 'reply_to_guest']) assert.ok(byName[name], name);

  const reply = byName.reply_to_guest;
  assert.match(reply.description, /show the user the exact text/i);
  assert.match(reply.description, /only once they have said yes/i);
  assert.equal(reply.annotations.readOnlyHint, false);
  assert.equal(byName.list_conversations.annotations.readOnlyHint, true);
  assert.equal(byName.read_conversation.annotations.readOnlyHint, true);
});

test('list_conversations: stay, channel, last words and who is waiting, first names only', async () => {
  const { admin, loft } = await setup();
  const token = await connect(admin);
  const { error, data } = await callTool(token, 'list_conversations');
  assert.equal(error, null);
  assert.equal(data.count, 2);

  const [first, second] = data.conversations;
  assert.equal(first.booking_id, LOFT_BOOKING, 'newest activity first');
  assert.equal(first.guest, 'Sam');
  assert.equal(first.property_id, loft.id);
  assert.equal(first.property, 'The loft', 'named the way this app names it');
  assert.equal(first.check_in, inDays(18));
  assert.equal(first.check_out, inDays(20));
  assert.equal(first.channel, 'Booking.com');
  assert.equal(first.last_message, 'Hi! What time can we check in?');
  assert.equal(first.last_at, '2026-11-10 09:14:00');
  assert.equal(first.last_from, 'guest');
  assert.equal(first.needs_reply, true);

  assert.equal(second.booking_id, LODGE_BOOKING);
  assert.equal(second.last_from, 'you');
  assert.equal(second.needs_reply, false);

  const text = JSON.stringify(data);
  assert.equal(text.includes('Guestson') || text.includes('Otherguest'), false, 'no surnames');

  const waiting = await callTool(token, 'list_conversations', { needs_reply: true });
  assert.deepEqual(waiting.data.conversations.map((c) => c.booking_id), [LOFT_BOOKING]);
  const lodgeOnly = await callTool(token, 'list_conversations', { property_id: (await pool.query("SELECT id FROM properties WHERE name = 'Hill Top Lodge'")).rows[0].id });
  assert.deepEqual(lodgeOnly.data.conversations.map((c) => c.booking_id), [LODGE_BOOKING]);
});

test('list_conversations: with no direction from Smoobu, the webhook\'s record says the guest wrote last', async () => {
  const { admin, loft } = await setup();
  mockSmoobu.setThreads([{
    booking: { id: LOFT_BOOKING, guest_name: 'Sam Guestson' },
    apartment: { id: 3300001 },
    latest_message: { id: 12, text_content: 'Hi! What time can we check in?', created_at: '2026-11-10 09:14:00' },
  }]);
  const token = await connect(admin);
  assert.equal((await callTool(token, 'list_conversations')).data.conversations[0].last_from, null, 'nothing says, so it is not guessed');

  await pool.query(
    `INSERT INTO guest_message_state (booking_smoobu_id, property_id, last_guest_message_id, last_guest_at) VALUES ($1, $2, 12, NOW())`,
    [LOFT_BOOKING, loft.id]
  );
  const { data } = await callTool(token, 'list_conversations');
  assert.equal(data.conversations[0].last_from, 'guest');
  assert.equal(data.conversations[0].needs_reply, true);
});

test('a property manager lists, reads and answers only their own properties\' guests', async () => {
  const { manager } = await setup();
  const token = await connect(manager);

  const { data } = await callTool(token, 'list_conversations');
  assert.deepEqual(data.conversations.map((c) => c.booking_id), [LOFT_BOOKING]);

  const read = await callTool(token, 'read_conversation', { booking_id: LODGE_BOOKING });
  assert.ok(read.error, 'another property\'s conversation is refused');
  assert.equal(read.data, null);

  const reply = await callTool(token, 'reply_to_guest', { booking_id: LODGE_BOOKING, text: 'Hello' });
  assert.ok(reply.error);
  assert.equal(mockSmoobu.calls.sendMessageToGuest.length, 0, 'nothing sent');
});

test('read_conversation: the whole thread oldest first with the booking, and the app badge left alone', async () => {
  const { admin, loft } = await setup();
  await pool.query(
    `INSERT INTO guest_message_state (booking_smoobu_id, property_id, last_guest_message_id, last_guest_at) VALUES ($1, $2, 12, NOW())`,
    [LOFT_BOOKING, loft.id]
  );
  const token = await connect(admin);
  const { error, data } = await callTool(token, 'read_conversation', { booking_id: LOFT_BOOKING });
  assert.equal(error, null);

  assert.deepEqual(data.messages.map((m) => [m.id, m.from]), [[11, 'you'], [12, 'guest']]);
  assert.equal(data.messages[1].text, 'Hi! What time can we check in?', 'HTML reduced to text');
  assert.equal(data.needs_reply, true);
  assert.deepEqual(
    (({ booking_id, property_id, property, guest, check_in, check_out, channel, adults, children }) => ({ booking_id, property_id, property, guest, check_in, check_out, channel, adults, children }))(data.booking),
    { booking_id: LOFT_BOOKING, property_id: loft.id, property: 'The loft', guest: 'Sam', check_in: inDays(18), check_out: inDays(20), channel: 'Booking.com', adults: 2, children: 1 }
  );
  assert.equal(JSON.stringify(data).includes('Guestson'), false, 'first name only');

  const { rows: [st] } = await pool.query('SELECT read_through_id FROM guest_message_state WHERE booking_smoobu_id = $1', [LOFT_BOOKING]);
  assert.equal(st.read_through_id, null, 'Claude reading it does not clear the app\'s unread badge');
  const listed = await callTool(token, 'list_conversations');
  assert.equal(listed.data.conversations.find((c) => c.booking_id === LOFT_BOOKING).unread, true);
});

test('read_conversation: a booking this app has never seen cannot be opened', async () => {
  const { admin } = await setup();
  const token = await connect(admin);
  const { error } = await callTool(token, 'read_conversation', { booking_id: 999999 });
  assert.match(error, /No booking like that here/);
});

test('reply_to_guest: sent through Smoobu\'s send-to-guest path, and the thread comes back as Smoobu holds it', async () => {
  const { admin } = await setup();
  const token = await connect(admin);
  const { error, data } = await callTool(token, 'reply_to_guest', { booking_id: LOFT_BOOKING, text: '  Check-in is from 14:00. See you soon!  ' });
  assert.equal(error, null);

  assert.equal(mockSmoobu.calls.sendMessageToGuest.length, 1);
  assert.equal(mockSmoobu.calls.sendGuestMessage.length, 0, 'never the read path');
  const sent = mockSmoobu.calls.sendMessageToGuest[0];
  assert.equal(Number(sent.reservationId), LOFT_BOOKING);
  assert.equal(sent.messageBody, 'Check-in is from 14:00. See you soon!', 'the approved words, trimmed');

  assert.equal(data.sent, true);
  assert.equal(data.booking.booking_id, LOFT_BOOKING);
  const reply = data.messages.find((m) => m.text === 'Check-in is from 14:00. See you soon!');
  assert.ok(reply, 'the reply is in the thread Smoobu now holds');
  assert.equal(reply.from, 'you');
});

test('reply_to_guest: an empty or overlong message is refused before anything is sent', async () => {
  const { admin } = await setup();
  const token = await connect(admin);
  assert.ok((await callTool(token, 'reply_to_guest', { booking_id: LOFT_BOOKING, text: '   ' })).error);
  assert.ok((await callTool(token, 'reply_to_guest', { booking_id: LOFT_BOOKING, text: 'x'.repeat(2001) })).error);
  assert.equal(mockSmoobu.calls.sendMessageToGuest.length, 0);
});

test('reply_to_guest: when Smoobu refuses, Claude is told it was not sent', async () => {
  const { admin } = await setup();
  const token = await connect(admin);
  mockSmoobu.makeFail(Object.assign(new Error('Smoobu says no'), { response: { status: 500 } }), 'sendMessageToGuest');
  const { error } = await callTool(token, 'reply_to_guest', { booking_id: LOFT_BOOKING, text: 'Hello' });
  assert.match(error, /has not been sent/);
  assert.equal(mockSmoobu.calls.sendMessageToGuest.length, 0);
});

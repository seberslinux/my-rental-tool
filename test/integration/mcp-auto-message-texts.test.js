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
 * Changing the texts Smoobu's automated messages insert (custom
 * placeholders), through the MCP connector. Every Smoobu call goes to
 * the mock; nothing here reaches a real guest or a real template.
 */

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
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

const LOFT_APT = 5500001;
const LODGE_APT = 5500002;
const LODGE_BOOKING = 950002;

/**
 * An owner with two properties and a manager of the loft. Smoobu holds an
 * account-wide text, one per property and one for a lodge booking.
 */
async function setup() {
  const admin = await seedUser({ role: 'admin' });
  const loft = await seedProperty({ owner: admin, name: 'The loft', smoobu_id: LOFT_APT });
  const lodge = await seedProperty({ owner: admin, name: 'Hill Top Lodge', smoobu_id: LODGE_APT });
  const manager = await seedUser({ role: 'property_manager' });
  await pool.query(`INSERT INTO user_properties (user_id, property_id, role) VALUES ($1, $2, 'manager')`, [manager.id, loft.id]);
  await seedBooking({ property: lodge, smoobu_id: LODGE_BOOKING, check_in: inDays(10), check_out: inDays(12) });
  mockSmoobu.setPlaceholders([
    { id: 1, key: 'checkout_time', defaultValue: '10:00', type: null, foreignId: null },
    { id: 2, key: 'wifi_password', defaultValue: 'old-loft-wifi', type: 2, foreignId: LOFT_APT },
    { id: 3, key: 'wifi_password', defaultValue: 'old-lodge-wifi', type: 2, foreignId: LODGE_APT },
    { id: 4, key: 'gate_code', defaultValue: '1111', type: 1, foreignId: LODGE_BOOKING },
    { id: 5, key: 'wifi_password', defaultValue: 'someone-elses', type: 2, foreignId: 9999999 },
  ], { 2: [{ id: 50, locale: 'de', value: 'altes-wlan' }] });
  return { admin, manager, loft, lodge };
}

test('the three tools are offered, and changing a text asks for the user\'s yes', async () => {
  const { admin } = await setup();
  const tools = (await rpc(await connect(admin), 'tools/list')).body.result.tools;
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const name of ['list_auto_message_texts', 'set_auto_message_text', 'add_auto_message_text']) assert.ok(byName[name], name);
  assert.match(byName.set_auto_message_text.description, /exact new text/);
  assert.match(byName.set_auto_message_text.description, /said yes/);
  assert.match(byName.list_auto_message_texts.description, /cannot read or change a template/);
  assert.equal(byName.list_auto_message_texts.annotations.readOnlyHint, true);
});

test('the owner sees every text of theirs, where it applies, with its translations', async () => {
  const { admin, loft, lodge } = await setup();
  const { error, data } = await callTool(await connect(admin), 'list_auto_message_texts');
  assert.equal(error, null);
  const byId = Object.fromEntries(data.placeholders.map((p) => [p.id, p]));
  assert.deepEqual(Object.keys(byId).map(Number).sort(), [1, 2, 3, 4], 'an apartment this app does not know is left out');
  assert.equal(byId[1].applies_to, 'account');
  assert.equal(byId[1].editable, true);
  assert.equal(byId[2].property_id, loft.id);
  assert.deepEqual(byId[2].translations, [{ id: 50, locale: 'de', value: 'altes-wlan' }]);
  assert.equal(byId[3].property, 'Hill Top Lodge');
  assert.equal(byId[4].applies_to, 'booking');
  assert.equal(byId[4].property_id, lodge.id);
  assert.equal(byId[4].check_in, inDays(10));
});

test('a property manager sees their property\'s texts and the account\'s, and may change only their own', async () => {
  const { manager } = await setup();
  const token = await connect(manager);
  const { data } = await callTool(token, 'list_auto_message_texts');
  const byId = Object.fromEntries(data.placeholders.map((p) => [p.id, p]));
  assert.deepEqual(Object.keys(byId).map(Number).sort(), [1, 2]);
  assert.equal(byId[1].editable, false, 'account-wide reaches the lodge too');
  assert.equal(byId[2].editable, true);

  assert.match((await callTool(token, 'set_auto_message_text', { id: 3, value: 'mine now' })).error, /Access denied/);
  assert.match((await callTool(token, 'set_auto_message_text', { id: 4, value: '2222' })).error, /Access denied/);
  assert.match((await callTool(token, 'set_auto_message_text', { id: 1, value: '11:00' })).error, /every property/);
  assert.match((await callTool(token, 'add_auto_message_text', { key: 'parking', value: 'Bay 4' })).error, /every property/);
  assert.equal(mockSmoobu.calls.updateCustomPlaceholder.length, 0);
  assert.equal(mockSmoobu.calls.createCustomPlaceholder.length, 0);

  const ok = await callTool(token, 'set_auto_message_text', { id: 2, value: 'new-loft-wifi' });
  assert.equal(ok.error, null);
  assert.equal(mockSmoobu.calls.updateCustomPlaceholder.length, 1);
});

test('changing the default text sends the placeholder whole, as Smoobu holds it', async () => {
  const { admin } = await setup();
  const { error, data } = await callTool(await connect(admin), 'set_auto_message_text', { id: 2, value: 'new-loft-wifi' });
  assert.equal(error, null);
  assert.equal(data.saved, true);
  assert.deepEqual(mockSmoobu.calls.updateCustomPlaceholder, [
    { id: 2, key: 'wifi_password', defaultValue: 'new-loft-wifi', type: 2, foreignId: LOFT_APT },
  ]);
  assert.equal(mockSmoobu.calls.setPlaceholderTranslation.length, 0);
});

test('a language\'s text: the existing translation is updated, a new language is added', async () => {
  const { admin } = await setup();
  const token = await connect(admin);
  await callTool(token, 'set_auto_message_text', { id: 2, value: 'neues-wlan', locale: 'de' });
  await callTool(token, 'set_auto_message_text', { id: 2, value: 'nouveau-wifi', locale: 'fr' });
  assert.deepEqual(mockSmoobu.calls.setPlaceholderTranslation.map(({ translationId, locale, value }) => [translationId, locale, value]),
    [[50, 'de', 'neues-wlan'], [null, 'fr', 'nouveau-wifi']]);
  assert.equal(mockSmoobu.calls.updateCustomPlaceholder.length, 0, 'the default is left alone');
});

test('adding a text: for a property, refused when it already exists there', async () => {
  const { admin, loft } = await setup();
  const token = await connect(admin);
  const added = await callTool(token, 'add_auto_message_text', { key: 'parking', value: 'Bay 4', property_id: loft.id });
  assert.equal(added.error, null);
  assert.equal(added.data.created, true);
  assert.deepEqual(mockSmoobu.calls.createCustomPlaceholder, [{ key: 'parking', defaultValue: 'Bay 4', type: 2, foreignId: LOFT_APT }]);

  const twice = await callTool(token, 'add_auto_message_text', { key: 'wifi_password', value: 'x', property_id: loft.id });
  assert.match(twice.error, /already exists/);
  assert.equal(mockSmoobu.calls.createCustomPlaceholder.length, 1);
});

test('when Smoobu refuses, Claude is told nothing changed', async () => {
  const { admin } = await setup();
  mockSmoobu.makeFail(Object.assign(new Error('no'), { response: { status: 500 } }), 'updateCustomPlaceholder');
  const { error } = await callTool(await connect(admin), 'set_auto_message_text', { id: 2, value: 'x' });
  assert.match(error, /Nothing was changed/);
});

test('an unknown placeholder, and a cleaner cannot reach the route', async () => {
  const { admin } = await setup();
  assert.match((await callTool(await connect(admin), 'set_auto_message_text', { id: 77, value: 'x' })).error, /No placeholder/);
  const cleaner = await seedUser({ role: 'cleaner' });
  const agent = await getAgent();
  await agent.post('/api/auth/login').send({ email: cleaner.email, password: cleaner._plaintextPassword });
  const res = await agent.put('/api/auto-message-texts/2').send({ value: 'x' });
  assert.ok(res.status >= 400);
  assert.equal(mockSmoobu.calls.updateCustomPlaceholder.length, 0);
});

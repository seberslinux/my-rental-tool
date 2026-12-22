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
 * Claude's pricing and day-to-day tools, through the MCP connector.
 *
 * Every Smoobu write goes to the mock.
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

/** An owner with two properties, and a manager of the first only. */
async function setup() {
  const admin = await seedUser({ role: 'admin' });
  const loft = await seedProperty({ owner: admin, name: 'The loft', smoobu_id: 4400001 });
  const lodge = await seedProperty({ owner: admin, name: 'Hill Top Lodge', smoobu_id: 4400002 });
  const manager = await seedUser({ role: 'property_manager' });
  await pool.query(`INSERT INTO user_properties (user_id, property_id, role) VALUES ($1, $2, 'manager')`, [manager.id, loft.id]);
  return { admin, manager, loft, lodge };
}

// --- what is offered --------------------------------------------------------

test('the new tools are offered, and every one that changes live prices asks first', async () => {
  const { admin } = await setup();
  const tools = (await rpc(await connect(admin), 'tools/list')).body.result.tools;
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  const added = [
    'get_auto_pricing', 'set_auto_pricing', 'run_auto_pricing', 'get_pricing_rules', 'preview_pricing_rules',
    'save_pricing_rules', 'apply_pricing_rules', 'get_today', 'list_maintenance', 'log_maintenance',
    'update_maintenance', 'list_supplies', 'add_supplies', 'mark_supply_purchased', 'get_inventory', 'channel_health',
  ];
  for (const name of added) assert.ok(byName[name], name);
  for (const name of ['set_auto_pricing', 'run_auto_pricing', 'apply_pricing_rules', 'save_pricing_rules']) {
    assert.match(byName[name].description, /(yes|confirm)/i, `${name} asks first`);
    assert.equal(byName[name].annotations.readOnlyHint, false);
  }
  for (const name of ['get_auto_pricing', 'get_pricing_rules', 'preview_pricing_rules', 'get_today', 'list_maintenance', 'list_supplies', 'get_inventory']) {
    assert.equal(byName[name].annotations.readOnlyHint, true, `${name} is read-only`);
  }
});

// --- today --------------------------------------------------------------------

test('get_today: arrivals with the guest\'s first name only', async () => {
  const { admin, loft } = await setup();
  await seedBooking({ property: loft, check_in: inDays(2), check_out: inDays(5), guest_name: 'Ana Silva' });
  const { error, data } = await callTool(await connect(admin), 'get_today');
  assert.equal(error, null);
  const arrival = data.upcoming.find((b) => b.kind === 'in');
  assert.ok(arrival, 'the arrival is on the board');
  assert.equal(arrival.guest, 'Ana');
  assert.equal(JSON.stringify(data).includes('Silva'), false, 'no surname anywhere');
});

test('get_today: a property manager sees only their own property', async () => {
  const { manager, lodge } = await setup();
  await seedBooking({ property: lodge, check_in: inDays(2), check_out: inDays(5), guest_name: 'Kim Other' });
  const { data } = await callTool(await connect(manager), 'get_today');
  assert.equal(JSON.stringify(data).includes('Hill Top Lodge'), false);
  assert.equal((data.upcoming || []).some((b) => b.property_id === lodge.id), false);
});

// --- maintenance ---------------------------------------------------------------

test('maintenance: log, list, then resolve', async () => {
  const { admin, loft } = await setup();
  const token = await connect(admin);
  const logged = await callTool(token, 'log_maintenance', { property_id: loft.id, title: 'Geyser leaking', priority: 'urgent' });
  assert.equal(logged.error, null);
  assert.equal(logged.data.status, 'open');
  assert.equal(logged.data.priority, 'urgent');

  const open = await callTool(token, 'list_maintenance', { status: 'open' });
  assert.deepEqual(open.data.issues.map((i) => i.title), ['Geyser leaking']);

  const done = await callTool(token, 'update_maintenance', { id: logged.data.id, status: 'resolved', cost: 850 });
  assert.equal(done.error, null);
  assert.equal(done.data.status, 'resolved');
  assert.ok(done.data.resolved_date, 'resolved today');
  assert.equal(Number(done.data.cost), 850);
  assert.equal((await callTool(token, 'list_maintenance', { status: 'open' })).data.count, 0);
});

test('maintenance: a property manager cannot log on, or see, another property', async () => {
  const { admin, manager, lodge } = await setup();
  await callTool(await connect(admin), 'log_maintenance', { property_id: lodge.id, title: 'Lodge gate' });
  const token = await connect(manager);
  assert.equal((await callTool(token, 'list_maintenance')).data.count, 0);
  assert.ok((await callTool(token, 'log_maintenance', { property_id: lodge.id, title: 'Not mine' })).error);
});

// --- supplies -------------------------------------------------------------------

test('supplies: one item per line, then ticked off', async () => {
  const { admin, loft } = await setup();
  const token = await connect(admin);
  const added = await callTool(token, 'add_supplies', { property_id: loft.id, items: 'Coffee\nBin liners' });
  assert.equal(added.data.added, 2);

  const needed = await callTool(token, 'list_supplies');
  assert.deepEqual(needed.data.items.map((i) => i.item_name).sort(), ['Bin liners', 'Coffee']);

  const coffee = needed.data.items.find((i) => i.item_name === 'Coffee');
  assert.equal((await callTool(token, 'mark_supply_purchased', { id: coffee.id })).error, null);
  assert.deepEqual((await callTool(token, 'list_supplies')).data.items.map((i) => i.item_name), ['Bin liners']);
  assert.deepEqual((await callTool(token, 'list_supplies', { status: 'purchased' })).data.items.map((i) => i.item_name), ['Coffee']);
});

// --- automatic pricing ----------------------------------------------------------

test('set_auto_pricing: keeps what is not given, and the app\'s rules still apply', async () => {
  const { admin, loft } = await setup();
  const token = await connect(admin);

  const noFloor = await callTool(token, 'set_auto_pricing', { property_id: loft.id, mode: 'balanced' });
  assert.match(noFloor.error, /lowest price/i, 'cannot switch on without a floor');

  const on = await callTool(token, 'set_auto_pricing', { property_id: loft.id, mode: 'balanced', floor: 1500, ceiling: 4000 });
  assert.equal(on.error, null);
  assert.equal(on.data.settings.mode, 'balanced');

  const tighter = await callTool(token, 'set_auto_pricing', { property_id: loft.id, max_step: 10 });
  assert.equal(tighter.error, null);
  assert.equal(tighter.data.settings.mode, 'balanced', 'mode kept');
  assert.equal(tighter.data.settings.floor, 1500, 'floor kept');
  assert.equal(tighter.data.settings.ceiling, 4000, 'ceiling kept');
  assert.equal(tighter.data.settings.max_step, 10);

  const low = await callTool(token, 'set_auto_pricing', { property_id: loft.id, ceiling: 1000 });
  assert.match(low.error, /highest price/i);

  const read = await callTool(token, 'get_auto_pricing', { property_id: loft.id, nights: 5 });
  assert.equal(read.error, null);
  assert.equal(read.data.settings.max_step, 10);
  assert.ok(read.data.nights.length <= 5);
});

test('automatic pricing: another property\'s settings are out of reach', async () => {
  const { manager, lodge } = await setup();
  const token = await connect(manager);
  assert.ok((await callTool(token, 'get_auto_pricing', { property_id: lodge.id })).error);
  assert.ok((await callTool(token, 'set_auto_pricing', { property_id: lodge.id, mode: 'off' })).error);
  assert.ok((await callTool(token, 'run_auto_pricing', { property_id: lodge.id })).error);
});

test('run_auto_pricing: refused while automatic pricing is off', async () => {
  const { admin, loft } = await setup();
  const { error } = await callTool(await connect(admin), 'run_auto_pricing', { property_id: loft.id });
  assert.match(error, /off/i);
  assert.equal(mockSmoobu.calls.setRatesForDates.length, 0);
});

// --- rate plan --------------------------------------------------------------------

test('rate plan: saved category by category, previewed, then applied exactly as previewed', async () => {
  const { admin, loft } = await setup();
  const token = await connect(admin);

  await callTool(token, 'save_pricing_rules', {
    property_id: loft.id,
    plan: {
      long_weekend: { price: 4200, min_stay: 3 }, public_holiday: { price: 3800, min_stay: 2 },
      school_holiday: { price: 3600, min_stay: 5 }, weekday: { price: 2400, min_stay: 2 },
    },
  });
  const merged = await callTool(token, 'save_pricing_rules', { property_id: loft.id, plan: { weekend: { price: 3200, min_stay: 2 } } });
  assert.equal(merged.error, null);
  assert.equal(merged.data.plan.weekday.price, 2400, 'a category left out keeps its rule');
  assert.equal(merged.data.plan.weekend.price, 3200);

  const rules = await callTool(token, 'get_pricing_rules', { property_id: loft.id });
  assert.equal(rules.data.plan.weekend.price, 3200);
  assert.ok(Array.isArray(rules.data.strategies.catalogue));

  const from = inDays(2);
  const to = inDays(9);
  const preview = await callTool(token, 'preview_pricing_rules', { property_id: loft.id, from, to });
  assert.equal(preview.error, null);
  assert.ok(preview.data.nights >= 7);
  assert.equal(preview.data.rows.length, preview.data.changing, 'changing nights only, by default');
  assert.ok(preview.data.rows.every((r) => r.views === undefined), 'trimmed');
  assert.equal(mockSmoobu.calls.setRatesForDates.length, 0, 'a preview sends nothing');

  const applied = await callTool(token, 'apply_pricing_rules', { property_id: loft.id, from, to });
  assert.equal(applied.error, null);
  assert.equal(applied.data.applied, preview.data.changing);
  assert.ok(mockSmoobu.calls.setRatesForDates.length > 0);
});

test('rate plan: a manager cannot preview or apply another property\'s plan', async () => {
  const { manager, lodge } = await setup();
  const token = await connect(manager);
  assert.ok((await callTool(token, 'preview_pricing_rules', { property_id: lodge.id, from: inDays(2), to: inDays(5) })).error);
  assert.ok((await callTool(token, 'apply_pricing_rules', { property_id: lodge.id, from: inDays(2), to: inDays(5) })).error);
  assert.equal(mockSmoobu.calls.setRatesForDates.length, 0);
});

// --- inventory and channel health ----------------------------------------------------

test('get_inventory and channel_health answer', async () => {
  const { admin, loft } = await setup();
  await pool.query(`INSERT INTO inventory_checklists (property_id, item_name, category, expected_quantity) VALUES ($1, 'Bath towel', 'Linen', 4)`, [loft.id]);
  const token = await connect(admin);
  const inv = await callTool(token, 'get_inventory', { property_id: loft.id });
  assert.equal(inv.error, null);
  assert.deepEqual(inv.data.map((i) => [i.item_name, i.expected_quantity]), [['Bath towel', 4]]);

  const health = await callTool(token, 'channel_health');
  assert.equal(health.error, null);
});

// --- changing a booking -----------------------------------------------------

/** A stay at the loft from day 30 to 32, with the two nights after it priced and free. */
async function stayAtTheLoft(loft, overrides = {}) {
  const b = await seedBooking({
    property: loft, smoobu_id: 7001, guest_name: 'Anna Guest', check_in: inDays(30), check_out: inDays(32), platform: 'Airbnb', ...overrides,
  });
  await pool.query(
    'UPDATE bookings SET raw_payload = $2::jsonb WHERE smoobu_id = $1',
    [b.smoobu_id, JSON.stringify({ firstname: 'Anna', lastname: 'Guest', email: 'anna@example.com', phone: '082 000 0000', adults: 2 })]
  );
  mockSmoobu.setDailyRates({ [loft.smoobu_id]: {
    [inDays(32)]: { price: 2000, available: 1, min_length_of_stay: 2 },
    [inDays(33)]: { price: 2000, available: 1, min_length_of_stay: 2 },
  } });
  return b;
}

test('the booking tools are offered, the ones that write say to ask first, and cancelling is marked destructive', async () => {
  const { admin } = await setup();
  const tools = (await rpc(await connect(admin), 'tools/list')).body.result.tools;
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const name of ['quote_extension', 'extend_stay', 'update_booking', 'cancel_booking']) assert.ok(byName[name], `${name} is offered`);
  assert.equal(byName.quote_extension.annotations.readOnlyHint, true);
  for (const name of ['extend_stay', 'update_booking']) {
    assert.equal(byName[name].annotations.readOnlyHint, false);
    assert.match(byName[name].description, /[Cc]onfirm .* with the user before calling/);
  }
  assert.equal(byName.cancel_booking.annotations.destructiveHint, true);
  assert.match(byName.cancel_booking.description, /Only call it when the user has said/);
});

test('list_bookings gives the booking_id the booking tools take', async () => {
  const { admin, loft } = await setup();
  await stayAtTheLoft(loft);
  const { data } = await callTool(await connect(admin), 'list_bookings', {});
  assert.equal(data.bookings[0].booking_id, 7001);
});

test('a stay is quoted and extended through the tools, without the guest\'s contact details coming back', async () => {
  const { admin, loft } = await setup();
  await stayAtTheLoft(loft);
  process.env.SMOOBU_DIRECT_CHANNEL_ID = '3697409';
  const token = await connect(admin);
  try {
    const quote = await callTool(token, 'quote_extension', { booking_id: 7001, new_check_out: inDays(33) });
    assert.equal(quote.error, null);
    assert.equal(quote.data.extra_nights, 1);
    assert.equal(quote.data.available, true);
    assert.equal(quote.data.cleaning, 0);
    assert.equal(mockSmoobu.calls.createReservation.length, 0, 'a quote books nothing');

    const link = await callTool(token, 'extend_stay', { booking_id: 7001, new_check_out: inDays(33) });
    assert.equal(link.error, null);
    assert.equal(link.data.mode, 'link');
    assert.match(link.data.link.url, /\/pay\/[\w-]+$/);
    assert.ok(!JSON.stringify(link.data).includes('anna@example.com'), 'the link comes back without the guest\'s email');
    assert.equal(mockSmoobu.calls.createReservation.length, 0, 'a link books nothing until it is paid');

    const booked = await callTool(token, 'extend_stay', { booking_id: 7001, new_check_out: inDays(34), pay: 'paid', amount: 4000 });
    assert.equal(booked.error, null);
    assert.equal(booked.data.mode, 'booked');
    assert.equal(mockSmoobu.calls.createReservation.length, 1);
    assert.equal(mockSmoobu.calls.createReservation[0].arrivalDate, inDays(32));
    assert.equal(mockSmoobu.calls.createReservation[0].departureDate, inDays(34));
  } finally {
    delete process.env.SMOOBU_DIRECT_CHANNEL_ID;
  }
});

test('the tools refuse to edit or cancel a channel\'s booking, and say where to do it', async () => {
  const { admin, loft } = await setup();
  await stayAtTheLoft(loft);
  const token = await connect(admin);
  const edit = await callTool(token, 'update_booking', { booking_id: 7001, adults: 3 });
  assert.match(edit.error, /came through Airbnb; change it there/);
  const cancel = await callTool(token, 'cancel_booking', { booking_id: 7001 });
  assert.match(cancel.error, /came through Airbnb; cancel it there/);
  assert.equal(mockSmoobu.calls.updateReservation.length + mockSmoobu.calls.cancelReservation.length, 0);
});

test('a direct booking is changed and cancelled through the tools', async () => {
  const { admin, loft } = await setup();
  await stayAtTheLoft(loft, { platform: 'Direct booking' });
  const token = await connect(admin);
  const edit = await callTool(token, 'update_booking', { booking_id: 7001, adults: 4, arrival_time: '17:00' });
  assert.equal(edit.error, null);
  assert.deepEqual(mockSmoobu.calls.updateReservation[0].fields, { adults: 4, arrivalTime: '17:00' });
  const cancel = await callTool(token, 'cancel_booking', { booking_id: 7001 });
  assert.equal(cancel.error, null);
  assert.equal(cancel.data.cancelled, true);
  assert.deepEqual(mockSmoobu.calls.cancelReservation, [{ reservationId: 7001 }]);
});

test('a manager cannot change a booking at a property that is not theirs', async () => {
  const { manager, lodge } = await setup();
  await seedBooking({ property: lodge, smoobu_id: 7002, check_in: inDays(30), check_out: inDays(32), platform: 'Direct booking' });
  const token = await connect(manager);
  for (const [name, args] of [
    ['quote_extension', { booking_id: 7002, new_check_out: inDays(33) }],
    ['extend_stay', { booking_id: 7002, new_check_out: inDays(33), pay: 'paid' }],
    ['update_booking', { booking_id: 7002, adults: 3 }],
    ['cancel_booking', { booking_id: 7002 }],
  ]) {
    assert.match((await callTool(token, name, args)).error, /No booking like that here/, name);
  }
  assert.equal(mockSmoobu.calls.createReservation.length + mockSmoobu.calls.updateReservation.length + mockSmoobu.calls.cancelReservation.length, 0);
});

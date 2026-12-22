const test = require('node:test');
const assert = require('node:assert/strict');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedBooking, loginAs } = require('../helpers/seed');
const mock = require('../helpers/mock-smoobu');
const { pool } = require('../../src/db/database');
const ai = require('../../src/services/ai-assist');
const { inDays, todayISO } = require('../helpers/dates');

let asked;
let answer;
test.before(() => getApp());
test.beforeEach(async () => {
  await resetDb();
  mock.reset();
  asked = [];
  answer = 'Steady going.\n\nThere is nothing from last year to compare with yet.';
  ai.setClientForTests({ beta: { messages: { create: async (p) => { asked.push(p); return { stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] }; } } } });
});
test.after(async () => { ai.setClientForTests(null); await closePool(); });

async function setup() {
  const user = await seedUser({ role: 'property_manager' });
  const lodge = await seedProperty({ owner: user, name: 'Lodge' });
  const other = await seedProperty({ owner: await seedUser({ role: 'property_manager' }), name: 'Not Yours' });
  const agent = await getAgent();
  await loginAs(agent, user);
  return { agent, lodge, other };
}

async function withGap(property) {
  await seedBooking({ property, guest_name: 'Sam Guestson', check_in: inDays(3), check_out: inDays(6) });
  await seedBooking({ property, check_in: inDays(7), check_out: inDays(9) });
  await pool.query('INSERT INTO daily_rates (property_id, date, price, min_stay, available) VALUES ($1,$2,3000,2,1)', [property.id, inDays(6)]);
}
const live = (property, info) => mock.setDailyRates({ [property.smoobu_id]: { [inDays(6)]: info } });

test('Home finds the night nobody can book', async () => {
  const { agent, lodge } = await setup();
  await withGap(lodge);
  const { body } = await agent.get('/api/home/outlook').expect(200);
  assert.equal(body.outlook.suggestions[0].kind, 'short_stay');
  assert.equal(body.outlook.suggestions[0].gaps[0].date, inDays(6));
  assert.equal(body.summary.by, 'rules');
  assert.equal(asked.length, 0, 'opening Home does not wait for Claude');
});

test('allowing one night sends the price Smoobu has now, not our older copy', async () => {
  const { agent, lodge } = await setup();
  await withGap(lodge);
  live(lodge, { price: 3450, min_length_of_stay: 2, available: 1 });
  const { body } = await agent.post('/api/home/short-stays').send({ gaps: [{ property_id: lodge.id, date: inDays(6), nights: 1 }] }).expect(200);
  assert.equal(body.changed.length, 1);
  const { rows } = await pool.query('SELECT price, min_stay FROM daily_rates WHERE property_id = $1', [lodge.id]);
  assert.deepEqual([rows[0].price, rows[0].min_stay], [3450, 1]);
  const after = await agent.get('/api/home/outlook').expect(200);
  assert.deepEqual(after.body.outlook.suggestions, []);
});

test('a night sold in the meantime is left alone', async () => {
  const { agent, lodge } = await setup();
  await withGap(lodge);
  live(lodge, { price: 3000, min_length_of_stay: 2, available: 0 });
  const { body } = await agent.post('/api/home/short-stays').send({ gaps: [{ property_id: lodge.id, date: inDays(6), nights: 1 }] }).expect(200);
  assert.deepEqual([body.changed.length, body.skipped.length], [0, 1]);
});

test("somebody else's house cannot be changed or hidden", async () => {
  const { agent, other } = await setup();
  await agent.post('/api/home/short-stays').send({ gaps: [{ property_id: other.id, date: inDays(6), nights: 1 }] }).expect(403);
  await agent.post('/api/home/dismiss').send({ keys: [`short:${other.id}:${inDays(6)}`] }).expect(403);
  await agent.post('/api/home/dismiss').send({ keys: ['unstaffed:1:2027-01-01'] }).expect(400);
});

test('a hidden suggestion stays hidden', async () => {
  const { agent, lodge } = await setup();
  await withGap(lodge);
  await agent.post('/api/home/dismiss').send({ keys: [`short:${lodge.id}:${inDays(6)}`] }).expect(200);
  const { body } = await agent.get('/api/home/outlook').expect(200);
  assert.deepEqual(body.outlook.suggestions, []);
});

test('Claude is asked once a day, sees no guests, and an invented figure is not shown', async () => {
  const { agent, lodge } = await setup();
  await withGap(lodge);
  const one = await agent.post('/api/home/outlook/summary').send({}).expect(200);
  assert.equal(one.body.summary.by, 'claude');
  assert.doesNotMatch(asked[0].messages[0].content, /Sam|Guestson|Not Yours/);
  await agent.post('/api/home/outlook/summary').send({}).expect(200);
  assert.equal(asked.length, 1);
  assert.equal((await agent.get('/api/home/outlook')).body.summary.headline, 'Steady going.');

  await pool.query('DELETE FROM home_summaries');
  answer = 'Up 987%.\n\nIncome is up 987% on last year.';
  const { writeForToday, write } = require('../../src/services/home-summary');
  assert.equal(await writeForToday(), 0, 'nobody has opened it, nothing is written');
  assert.equal((await write([lodge.id], { force: true })).by, 'rules');
});

test('only guests who want an answer are waiting, until one is settled', async () => {
  const { agent, lodge } = await setup();
  const a = await seedBooking({ property: lodge, guest_name: 'Louise', check_in: todayISO(), check_out: inDays(2) });
  const b = await seedBooking({ property: lodge, guest_name: 'Tom', check_in: inDays(3), check_out: inDays(5) });
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const thread = (bk, id, text, type = 1) => ({ apartment: { id: lodge.smoobu_id }, booking: { id: Number(bk.smoobu_id), guest_name: bk.guest_name }, latest_message: { id, type, text_content: text, created_at: now } });
  mock.setThreads([thread(a, 11, 'Is there wood for the braai?'), thread(b, 12, 'Thank you, see you soon!')]);
  const get = async () => (await agent.get('/api/home/waiting').expect(200)).body.waiting.map((w) => w.guest_name);
  assert.deepEqual(await get(), ['Louise']);
  await agent.post(`/api/home/waiting/${a.smoobu_id}/settled`).send({ message_id: 11 }).expect(200);
  assert.deepEqual(await get(), []);
  mock.setThreads([thread(a, 13, 'And where is the lighter?')]);
  assert.deepEqual(await get(), ['Louise'], 'a new question starts afresh');
});

test('Business shows the year for your houses only, and leaves out what it cannot compare', async () => {
  const { agent, lodge, other } = await setup();
  await seedBooking({ property: lodge, check_in: todayISO(), check_out: inDays(1), total_price: 5000 });
  await seedBooking({ property: other, check_in: todayISO(), check_out: inDays(1), total_price: 90000 });
  const { standing } = (await agent.get('/api/home/business').expect(200)).body;
  assert.ok(standing.kept_this_year > 0 && standing.kept_this_year <= 5000, String(standing.kept_this_year));
  assert.deepEqual([standing.income, standing.month, standing.rating, standing.similar], [null, null, null, []]);
  assert.ok(standing.last_year.every((m) => m.last_year === null && m.ended_pct === null));
  const theirs = (await agent.get(`/api/home/business?property_id=${other.id}`).expect(200)).body;
  assert.equal(theirs.standing, null);
});

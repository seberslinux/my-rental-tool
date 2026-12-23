const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, loginAs } = require('../helpers/seed');
const { daysAgo } = require('../helpers/dates');
const { pool } = require('../../src/db/database');
const { esc } = require('../../src/routes/pay');

/** The guest's thank-you page, and which reviews the website shows. */

let app;
const WORDS = 'A wonderful stay, the view over the bay at sunset was even better than the photos.';
const PAGE = '/book/the-loft/thanks';

test.before(async () => { app = await getApp(); });
test.after(async () => { delete process.env.WEBSITE_URL; await closePool(); });

async function setup() {
  await resetDb();
  process.env.WEBSITE_URL = 'https://getaways.example';
  const owner = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner, name: 'The loft' });
  await pool.query(`UPDATE properties SET public_booking = TRUE, booking_slug = 'the-loft' WHERE id = $1`, [p.id]);
  const agent = await getAgent();
  await loginAs(agent, owner);
  return { p, agent };
}
const write = (body = {}) => request(app).post(PAGE).send({ name: 'Anna', rating: 5, comment: WORDS, may_publish: true, ...body });
const waiting = async (agent) => (await agent.get('/api/analytics/guest-reviews').expect(200)).body;
const reviews = async (agent) => (await agent.get('/api/analytics/reviews').expect(200)).body;
const { bySlug } = require('../../src/services/website-booking');
const { forWebsite } = require('../../src/services/public-reviews');
const names = async (p) => (await forWebsite(p.id, { limit: 3 })).reviews.map((r) => r.name);
let ext = 0;
const listed = async (p, name, date, more = {}) => (await pool.query(
  `INSERT INTO reviews (property_id, platform, guest_name, rating, comment, review_date, external_id, language) VALUES ($1, 'Airbnb', $2, $3, $4, $5, $6, $7) RETURNING id`,
  [p.id, name, more.rating || 5, more.comment === undefined ? WORDS : more.comment, date, `x${++ext}`, more.language || 'en'])).rows[0].id;

test('the page opens in both languages, and only for a house on the website', async () => {
  const { p } = await setup();
  const en = await request(app).get(PAGE).expect(200);
  assert.match(en.text, /<html lang="en">[\s\S]*Thank you for staying with us/);
  assert.ok(en.text.includes(esc('https://wa.me/?text=')) && en.text.includes('utm_source%3Drecommended'));
  assert.doesNotMatch(en.text, /discount|% off/i, 'the past-guest offer is never advertised');
  const de = await request(app).get(PAGE).set('Accept-Language', 'de-DE,de;q=0.9,en;q=0.5').expect(200);
  assert.match(de.text, /<html lang="de">[\s\S]*Empfehlt uns weiter/);
  assert.match((await request(app).get(`${PAGE}?lang=en`).set('Accept-Language', 'de').expect(200)).text, /Recommend us/);
  assert.equal(await bySlug('the-loft'), null, 'no payment account is needed for it');
  await pool.query('UPDATE properties SET public_booking = FALSE WHERE id = $1', [p.id]);
  await request(app).get(PAGE).expect(404);
  await write().expect(404);
});

test('a house name cannot break the page', async () => {
  const { p } = await setup();
  await pool.query(`UPDATE properties SET name = '</script><script>alert(1)</script>' WHERE id = $1`, [p.id]);
  assert.ok(!(await request(app).get(PAGE).expect(200)).text.includes('<script>alert(1)'));
});

test('what a guest writes waits for the host and counts nowhere before', async () => {
  const { p, agent } = await setup();
  await write({ rating: 6 }).expect(400);
  await write({ comment: '  ' }).expect(400);
  await write({ name: '' }).expect(400);
  await write().expect(201);
  const { waiting: list, pages } = await waiting(agent);
  assert.deepEqual(list.map((g) => [g.name, g.rating, g.may_publish]), [['Anna', 5, true]]);
  assert.deepEqual(pages, [{ property_id: p.id, name: 'The loft', path: PAGE }]);
  assert.deepEqual(await reviews(agent), []);
  assert.deepEqual(await names(p), []);
  const told = (await pool.query(`SELECT event FROM notifications`)).rows;
  assert.deepEqual(told, [{ event: 'guest_review' }]);
});

test('publish, keep private and delete', async () => {
  const { p, agent } = await setup();
  await write({ name: 'Publish me', comment: 'Kurz und gut', language: 'de' }).expect(201);
  await write({ name: 'Private' }).expect(201);
  await write({ name: 'No', may_publish: 'yes' }).expect(201);
  await write({ name: 'Spam' }).expect(201);
  const [pub, priv, no, spam] = (await waiting(agent)).waiting.map((g) => g.id);
  const choose = (id, action) => agent.post(`/api/analytics/guest-reviews/${id}`).send({ action });
  await choose(pub, 'publish').expect(200);
  await choose(priv, 'private').expect(200);
  await choose(no, 'publish').expect(409);
  await choose(no, 'private').expect(200);
  await choose(spam, 'delete').expect(200);
  await choose(spam, 'delete').expect(404);
  await choose(1, 'eat').expect(400);
  assert.deepEqual((await waiting(agent)).waiting, []);

  assert.deepEqual(await names(p), ['Publish'], 'only the one that was published, short and German as it is');
  const all = await reviews(agent);
  assert.deepEqual(all.map((r) => r.guest_name).sort(), ['No', 'Private', 'Publish me']);
  const without = all.find((r) => r.guest_name === 'No');
  await agent.put(`/api/analytics/reviews/${without.id}/website`).send({ show: true }).expect(409);
});

test('the host picks which reviews the website shows', async () => {
  const { p, agent } = await setup();
  const old = await listed(p, 'Old', daysAgo(400), { rating: 4, language: 'de' });
  const [a, , , d] = [await listed(p, 'A', daysAgo(1)), await listed(p, 'B', daysAgo(2)), await listed(p, 'C', daysAgo(3)), await listed(p, 'D', daysAgo(4))];
  const empty = await listed(p, 'Empty', daysAgo(5), { comment: '' });
  const set = (id, show) => agent.put(`/api/analytics/reviews/${id}/website`).send({ show });
  assert.deepEqual(await names(p), ['A', 'B', 'C']);
  await set(a, false).expect(200);
  assert.deepEqual(await names(p), ['B', 'C', 'D']);
  await set(old, true).expect(200);
  assert.deepEqual(await names(p), ['Old', 'B', 'C']);
  const on = (await reviews(agent)).filter((r) => r.on_website).map((r) => r.guest_name).sort();
  assert.deepEqual(on, ['B', 'C', 'Old'], 'the app says what the website shows');
  await set(empty, true).expect(409);

  const lodge = await seedProperty({ name: 'Lodge' });
  await pool.query(`UPDATE properties SET public_booking = TRUE, booking_slug = 'lodge' WHERE id = $1`, [lodge.id]);
  await listed(lodge, 'First', daysAgo(1));
  await listed(lodge, 'Second', daysAgo(2));
  assert.deepEqual((await reviews(agent)).filter((r) => r.on_website && r.property_id === lodge.id).map((r) => r.guest_name), ['First'], 'two are too few for its own page');
  await set(d, 'yes').expect(400);
  await set(999999, true).expect(404);
  const { body } = await agent.get('/api/analytics/reviews');
  assert.ok(body.every((r) => r.has_website));
});

test('a to-do from a review is added once and stays with its house', async () => {
  const { p, agent } = await setup();
  const other = await seedProperty({ name: 'Lodge' });
  const id = await listed(p, 'Tim', daysAgo(3), { rating: 4 });
  await agent.post('/api/maintenance').send({ property_id: other.id, title: 'Shower', review_id: id }).expect(400);
  await agent.post('/api/maintenance').send({ property_id: p.id, title: 'Shower', review_id: id }).expect(201);
  assert.equal((await reviews(agent))[0].in_todo, true);
});

test('another manager sees and changes nothing', async () => {
  const { p, agent } = await setup();
  await write().expect(201);
  const [g] = (await waiting(agent)).waiting;
  const id = await listed(p, 'A', daysAgo(1));
  const other = await getAgent();
  await loginAs(other, await seedUser({ role: 'property_manager' }));
  const seen = await waiting(other);
  assert.deepEqual([seen.waiting, seen.pages], [[], []]);
  await other.post(`/api/analytics/guest-reviews/${g.id}`).send({ action: 'delete' }).expect(403);
  await other.put(`/api/analytics/reviews/${id}/website`).send({ show: false }).expect(403);
  await request(app).get('/api/analytics/guest-reviews').expect(401);
});

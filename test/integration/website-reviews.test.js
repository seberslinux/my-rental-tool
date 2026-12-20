/**
 * The website's reviews: the latest five-star ones of a house on the
 * website, first names only, readable length, English.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { getApp, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty } = require('../helpers/seed');
const { daysAgo } = require('../helpers/dates');
const paystack = require('../../src/services/paystack');
const accounts = require('../../src/services/payment-accounts');
const { firstName } = require('../../src/services/public-reviews');
const { pool } = require('../../src/db/database');

let app;
const LONG_ENOUGH = 'A wonderful stay, the view over the bay at sunset was even better than the photos.';

test.before(async () => { app = await getApp(); });
test.beforeEach(async () => {
  await resetDb();
  process.env.WEBSITE_URL = 'https://scarboroughgetaways.example';
  paystack.setFetch(async () => ({ ok: true, status: 200, json: async () => ({ status: true, data: [] }) }));
});
test.after(async () => {
  paystack.setFetch(null);
  delete process.env.WEBSITE_URL;
  await closePool();
});

async function loftOnTheWebsite() {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin, name: 'The loft' });
  await pool.query(`UPDATE properties SET public_booking = TRUE, booking_slug = 'the-loft' WHERE id = $1`, [p.id]);
  await accounts.connect(p.id, { secretKey: 'sk_live_reviews', accountName: 'Francesca' });
  return p;
}

let ext = 0;
const review = (p, { name = 'Samantha', rating = 5, comment = LONG_ENOUGH, date = daysAgo(10), language = 'en', platform = 'Airbnb' } = {}) =>
  pool.query(`INSERT INTO reviews (property_id, platform, guest_name, rating, comment, review_date, external_id, language) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [p.id, platform, name, rating, comment, date, `r${++ext}`, language]);

test('a first name, never a surname', () => {
  assert.equal(firstName('Mary-Jane Smith'), 'Mary-Jane');
  assert.equal(firstName('  Ziyanda  '), 'Ziyanda');
  assert.equal(firstName("O'Brien."), "O'Brien");
  assert.equal(firstName(''), '');
});

test('the latest five-star reviews, newest first, only English ones of a readable length', async () => {
  const p = await loftOnTheWebsite();
  await review(p, { name: 'Older', date: daysAgo(40) });
  await review(p, { name: 'Newest Person', date: daysAgo(2) });
  await review(p, { name: 'Three', rating: 3, date: daysAgo(1) });
  await review(p, { name: 'Short', comment: 'Great!', date: daysAgo(1) });
  await review(p, { name: 'Long', comment: LONG_ENOUGH.repeat(8), date: daysAgo(1) });
  await review(p, { name: 'Deutsch', language: 'de', date: daysAgo(1) });

  const { body } = await request(app).get('/book/the-loft/reviews').expect(200);
  assert.deepEqual(body.reviews.map((r) => r.name), ['Newest', 'Older']);
  assert.deepEqual(Object.keys(body.reviews[0]).sort(), ['date', 'name', 'platform', 'rating', 'text'], 'nothing else of the booking');
  assert.match(body.reviews[0].date, /^[A-Z][a-z]+ \d{4}$/);
  assert.deepEqual(body.totals, [{ platform: 'Airbnb', reviews: 6, five_star: 5, average: 4.67 }]);
  assert.equal(body.latest_review, daysAgo(1));
});

test('the limit holds, and the website may read it from its own origin', async () => {
  const p = await loftOnTheWebsite();
  for (let i = 1; i <= 15; i++) await review(p, { date: daysAgo(i) });
  const res = await request(app).get('/book/the-loft/reviews?limit=50').set('Origin', 'https://www.scarboroughgetaways.example').expect(200);
  assert.equal(res.body.reviews.length, 12);
  assert.equal(res.headers['access-control-allow-origin'], 'https://www.scarboroughgetaways.example');
  assert.match(res.headers['cache-control'], /max-age=3600/);
  assert.equal((await request(app).get('/book/the-loft/reviews?limit=2')).body.reviews.length, 2);

  const other = await request(app).get('/book/the-loft/reviews').set('Origin', 'https://elsewhere.example').expect(200);
  assert.equal(other.headers['access-control-allow-origin'], undefined);
});

test('a house not on the website has no reviews feed', async () => {
  const p = await loftOnTheWebsite();
  await review(p);
  await pool.query('UPDATE properties SET public_booking = FALSE WHERE id = $1', [p.id]);
  await request(app).get('/book/the-loft/reviews').expect(404);
});

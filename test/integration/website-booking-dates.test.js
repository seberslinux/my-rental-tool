/**
 * The website's check-in / check-out bar hands its dates to the booking
 * page (?check_in=&check_out=). A good range is preselected so the guest
 * need not pick it again; anything else leaves the page as it was.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { getApp, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty } = require('../helpers/seed');
const { inDays, daysAgo, todayISO } = require('../helpers/dates');
const accounts = require('../../src/services/payment-accounts');
const paystack = require('../../src/services/paystack');
const { pool } = require('../../src/db/database');

let app;
test.before(async () => { app = await getApp(); });
test.beforeEach(async () => {
  await resetDb();
  paystack.setFetch(() => Promise.resolve({ ok: true, status: 200, json: async () => ({ status: true, data: [] }) }));
});
test.after(async () => {
  paystack.setFetch(null);
  await closePool();
});

async function liveLoft() {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin, name: 'The loft', max_guests: 3 });
  await accounts.connect(p.id, { secretKey: 'rk_live_loft', accountName: 'Francesca' });
  await pool.query("UPDATE properties SET public_booking = TRUE, booking_slug = 'the-loft' WHERE id = $1", [p.id]);
  return p;
}

/** The dates the page's script starts from, as the server wrote them. */
function presetIn(html) {
  const m = html.match(/var preset = (.*);/);
  assert.ok(m, 'the page carries a preset for its script');
  return JSON.parse(m[1]);
}

test('the dates from the website bar are preselected on the booking page', async () => {
  await liveLoft();
  const checkIn = inDays(10), checkOut = inDays(13);
  const html = (await request(app).get(`/book/the-loft?embed=1&check_in=${checkIn}&check_out=${checkOut}`).expect(200)).text;
  assert.deepEqual(presetIn(html), { in: checkIn, out: checkOut });
  assert.match(html, /inDate = preset\.in; outDate = preset\.out;/, 'the script picks them as the guest would have');
  assert.match(html, /price\(\);/, 'and asks for the price at once');
});

test('a malformed, past or backwards range is ignored and the page renders as usual', async () => {
  await liveLoft();
  const plain = (await request(app).get('/book/the-loft').expect(200)).text;
  assert.equal(presetIn(plain), null);

  const cases = {
    'not a date': `check_in=next-week&check_out=${inDays(3)}`,
    'impossible day': `check_in=${inDays(10).slice(0, 4)}-02-31&check_out=${inDays(400)}`,
    'script in a parameter': `check_in=${encodeURIComponent('</script><script>alert(1)</script>')}&check_out=${inDays(3)}`,
    'check-out before check-in': `check_in=${inDays(13)}&check_out=${inDays(10)}`,
    'same day': `check_in=${inDays(10)}&check_out=${inDays(10)}`,
    'in the past': `check_in=${daysAgo(5)}&check_out=${daysAgo(2)}`,
    'only a check-in': `check_in=${inDays(10)}`,
    'repeated parameter': `check_in=${inDays(10)}&check_in=${inDays(11)}&check_out=${inDays(13)}`,
  };
  for (const [name, qs] of Object.entries(cases)) {
    const html = (await request(app).get(`/book/the-loft?${qs}`).expect(200)).text;
    assert.equal(presetIn(html), null, name);
    assert.doesNotMatch(html, /<script>alert/, name);
    assert.match(html, /id="grid"/, `${name}: the calendar is still there`);
  }
});

test('a stay starting today is kept for the calendar to judge', async () => {
  await liveLoft();
  const html = (await request(app).get(`/book/the-loft?check_in=${todayISO()}&check_out=${inDays(2)}`).expect(200)).text;
  assert.deepEqual(presetIn(html), { in: todayISO(), out: inDays(2) });
});

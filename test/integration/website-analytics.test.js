/**
 * The website's visitor counter: no cookies, no IP addresses, visitors
 * counted once a day, where they came from, and which bookings that brought.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, seedBooking, loginAs } = require('../helpers/seed');
const { inDays, daysAgo, todayISO } = require('../helpers/dates');
const mock = require('../helpers/mock-smoobu');
const smoobu = require('../../src/services/smoobu');
const paystack = require('../../src/services/paystack');
const notifyModule = require('../../src/services/notify');
const accounts = require('../../src/services/payment-accounts');
const { classify, deviceOf, languageOf, countryOf } = require('../../src/services/site-analytics');
const { pool } = require('../../src/db/database');

let app;
const originalNotify = notifyModule.notify;
const originalCreate = smoobu.createReservation;
const originalWebsite = process.env.WEBSITE_URL;
const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36';

test.before(async () => { app = await getApp(); });
test.beforeEach(async () => {
  await resetDb();
  mock.reset();
  process.env.WEBSITE_URL = 'https://scarboroughgetaways.com';
  paystack.setFetch((url, opts) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    const data = url.endsWith('/transaction/initialize') ? { authorization_url: `https://checkout.paystack.test/${body.reference}`, reference: body.reference } : [];
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ status: true, data }) });
  });
  smoobu.createReservation = async () => ({ id: 777 });
  notifyModule.notify = async () => {};
});
test.after(async () => {
  paystack.setFetch(null);
  smoobu.createReservation = originalCreate;
  notifyModule.notify = originalNotify;
  if (originalWebsite === undefined) delete process.env.WEBSITE_URL; else process.env.WEBSITE_URL = originalWebsite;
  await closePool();
});

/** What the website's script sends: a text/plain beacon from one visitor (IP + browser). */
const visit = (ip, ua, body) => request(app).post('/book/visit')
  .set('X-Forwarded-For', ip).set('User-Agent', ua).set('Origin', 'https://scarboroughgetaways.com')
  .set('Content-Type', 'text/plain').send(JSON.stringify(body));

const events = async () => (await pool.query('SELECT kind, path, source, medium, campaign, visitor FROM site_events ORDER BY id')).rows;

test('where a visit came from', () => {
  assert.deepEqual(classify({ referrer: 'https://l.instagram.com/?u=x' }), { source: 'Instagram', medium: null, campaign: null });
  assert.equal(classify({ referrer: 'https://www.google.co.za/' }).source, 'Google');
  assert.equal(classify({ referrer: 'https://m.facebook.com/' }).source, 'Facebook');
  assert.equal(classify({ referrer: 'https://www.airbnb.co.za/rooms/1' }).source, 'Airbnb');
  assert.equal(classify({ referrer: 'https://someblog.example/post' }).source, 'someblog.example');
  assert.equal(classify({}).source, 'Direct', 'no referrer: typed in, a bookmark or an app');
  assert.deepEqual(classify({ referrer: 'https://www.google.com/', utm_source: 'ig', utm_medium: 'story', utm_campaign: 'summer' }),
    { source: 'Instagram', medium: 'story', campaign: 'summer' }, "the link's own tag wins over the referrer");
  assert.deepEqual(classify({ gclid: 1 }), { source: 'Google', medium: 'paid', campaign: null });
  assert.equal(classify({ referrer: 'https://www.scarboroughgetaways.com/' }), null, 'our own pages are not a source');
});

test('the website reports visits; bots and anything unknown are not counted; nothing identifies the visitor', async () => {
  await visit('41.0.0.1', SAFARI, { k: 'pageview', p: '/', r: 'https://l.instagram.com/' })
    .expect(204).expect('Access-Control-Allow-Origin', 'https://scarboroughgetaways.com');
  await visit('41.0.0.1', SAFARI, { k: 'pageview', p: '/the-scarborough-loft/', r: 'https://scarboroughgetaways.com/' }).expect(204);
  await visit('41.0.0.1', SAFARI, { k: 'book_click', p: '/the-scarborough-loft/' }).expect(204);
  await visit('66.249.66.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)', { k: 'pageview', p: '/' }).expect(204);
  await visit('41.0.0.2', CHROME, { k: 'delete_everything', p: '/' }).expect(204);
  await request(app).post('/book/visit').set('Content-Type', 'text/plain').send('not json').expect(204);

  const rows = await events();
  assert.deepEqual(rows.map((r) => [r.kind, r.path, r.source]), [
    ['pageview', '/', 'Instagram'],
    ['pageview', '/the-scarborough-loft/', null],
    ['book_click', '/the-scarborough-loft/', null],
  ]);
  assert.equal(new Set(rows.map((r) => r.visitor)).size, 1, 'one visitor, the same across pages');
  assert.match(rows[0].visitor, /^[0-9a-f]{24}$/);

  const columns = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'site_events'")).rows.map((r) => r.column_name);
  assert.ok(!columns.some((c) => /ip|agent|ua$/.test(c)), 'no IP address or browser string is kept');
});

test("yesterday's salt is the last one kept, so old visitors cannot be traced", async () => {
  await pool.query(`INSERT INTO site_salts (day, salt) VALUES ($1, 'old'), ($2, 'yesterday')`, [daysAgo(3), daysAgo(1)]);
  await visit('41.0.0.1', SAFARI, { k: 'pageview', p: '/' }).expect(204);
  const days = (await pool.query("SELECT to_char(day, 'YYYY-MM-DD') AS d FROM site_salts ORDER BY day")).rows.map((r) => r.d);
  assert.deepEqual(days, [daysAgo(1), todayISO()]);
});

test('a website booking remembers where its visit came from; the report adds it all up', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin, name: 'The loft', max_guests: 3 });
  const rates = {};
  for (let i = 1; i <= 60; i++) rates[inDays(i)] = { price: 1500, available: 1, min_length_of_stay: 2 };
  mock.setDailyRates({ [p.smoobu_id]: rates });
  await accounts.connect(p.id, { secretKey: 'sk_live_website', accountName: 'Francesca' });
  const agent = await getAgent();
  await loginAs(agent, admin);
  await agent.put(`/api/payment-links/website/${p.id}`).send({ enabled: true, slug: 'the-loft' }).expect(200);

  // Ana from an Instagram story, Ben from Google, Cy typed the address in.
  await visit('41.0.0.1', SAFARI, { k: 'pageview', p: '/the-scarborough-loft/', r: 'https://l.instagram.com/', us: 'ig', uc: 'summer' });
  await visit('41.0.0.1', SAFARI, { k: 'book_click', p: '/the-scarborough-loft/' });
  await visit('41.0.0.1', SAFARI, { k: 'select_dates', h: 'the-loft', p: '/book/the-loft' });
  await visit('41.0.0.1', SAFARI, { k: 'begin_checkout', h: 'the-loft', p: '/book/the-loft' });
  await visit('41.0.0.2', CHROME, { k: 'pageview', p: '/', r: 'https://www.google.com/' });
  await visit('41.0.0.2', CHROME, { k: 'pageview', p: '/hill-top-lodge/', r: 'https://scarboroughgetaways.com/' });
  await visit('41.0.0.2', CHROME, { k: 'whatsapp_click', p: '/hill-top-lodge/' });
  await visit('41.0.0.3', CHROME, { k: 'pageview', p: '/' });

  // Ana books from the same phone; Dee books from somewhere we never saw.
  const guest = { check_in: inDays(5), check_out: inDays(7), adults: 2, first_name: 'Ana', email: 'ana@example.com', agreed: true };
  await request(app).post('/book/the-loft/reserve').set('X-Forwarded-For', '41.0.0.1').set('User-Agent', SAFARI).send(guest).expect(200);
  await request(app).post('/book/the-loft/reserve').set('X-Forwarded-For', '41.0.0.9').set('User-Agent', CHROME)
    .send({ ...guest, first_name: 'Dee', email: 'dee@example.com', check_in: inDays(15), check_out: inDays(17) }).expect(200);
  const links = (await pool.query('SELECT first_name, visit_source FROM payment_links ORDER BY id')).rows;
  assert.deepEqual(links.map((l) => [l.first_name, l.visit_source]), [['Ana', 'Instagram'], ['Dee', null]]);

  // Both pay; Ana's lands in Smoobu as 777.
  await pool.query(`UPDATE payment_links SET status = 'booked', paid_at = NOW(), smoobu_reservation_id = CASE WHEN first_name = 'Ana' THEN 777 END`);
  await seedBooking({ property: p, smoobu_id: 777, platform: 'Direct booking', guest_name: 'Ana', check_in: inDays(5), check_out: inDays(7) });
  const ana = (await agent.get('/api/bookings').expect(200)).body.bookings.find((b) => Number(b.smoobu_id) === 777);
  assert.equal(ana.lead_source, 'Website · Instagram', 'shown on the booking sheet');

  const { body: r } = await agent.get('/api/website-analytics?days=7').expect(200);
  assert.deepEqual(
    [r.totals.visitors, r.totals.pageviews, r.totals.book_clicks, r.totals.picked_dates, r.totals.started_payment, r.totals.enquiries, r.totals.bookings],
    [3, 4, 1, 1, 1, 1, 2]);
  assert.ok(r.totals.booked_value > 0);
  assert.equal(r.totals.conversion, 66.7, '2 bookings from 3 visitors');
  assert.equal(r.days.length, 7);
  assert.equal(r.days[6].day, todayISO());
  assert.equal(r.days[6].visitors, 3);
  assert.deepEqual(r.sources.map((s) => [s.source, s.visitors, s.book_clicks, s.bookings]).sort(),
    [['Direct', 1, 0, 0], ['Google', 1, 0, 0], ['Instagram', 1, 1, 1]]);
  assert.equal(r.unmatched_bookings, 1, "Dee's booking, whose visit we never saw");
  assert.deepEqual(r.pages[0], { path: '/', views: 2, visitors: 2 });
  assert.deepEqual(r.campaigns, [{ source: 'Instagram', campaign: 'summer', visitors: 1, book_clicks: 1 }]);
  assert.equal(r.website_url, 'https://scarboroughgetaways.com');
  assert.deepEqual(r.booking_pages.map((p) => p.path), ['/book/the-loft'], 'only houses that take bookings can be linked to');
});

test('device, language and country are read from the request, not from anything stored about the person', () => {
  assert.equal(deviceOf(SAFARI), 'phone');
  assert.equal(deviceOf(CHROME), 'desktop');
  assert.equal(deviceOf('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/140.0 Safari/537.36'), 'tablet');
  assert.equal(deviceOf('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'), 'tablet');
  assert.equal(languageOf('en-ZA,en;q=0.9,af;q=0.8'), 'en');
  assert.equal(languageOf('de'), 'de');
  assert.equal(languageOf('*'), null);
  assert.equal(languageOf(undefined), null);
  assert.equal(countryOf('41.0.0.1'), 'ZA');
  assert.equal(countryOf('::ffff:8.8.8.8'), 'US');
  assert.equal(countryOf('127.0.0.1'), null, 'a private address has no country');
  assert.equal(countryOf('not an address'), null);
});

test('the report splits visitors by device, country and language', async () => {
  const admin = await seedUser({ role: 'admin' });
  const agent = await getAgent();
  await loginAs(agent, admin);

  // Ana: a phone in South Africa, in English, who looks at dates. Bert: a computer in the US, in German.
  await visit('41.0.0.1', SAFARI, { k: 'pageview', p: '/' }).set('Accept-Language', 'en-ZA,en;q=0.9');
  await visit('41.0.0.1', SAFARI, { k: 'pageview', p: '/the-scarborough-loft/' }).set('Accept-Language', 'en-ZA,en;q=0.9');
  await visit('41.0.0.1', SAFARI, { k: 'book_click', p: '/the-scarborough-loft/' }).set('Accept-Language', 'en-ZA,en;q=0.9');
  await visit('8.8.8.8', CHROME, { k: 'pageview', p: '/' }).set('Accept-Language', 'de-DE,de;q=0.9,en;q=0.8');
  // A visit counted before any of this was recorded.
  await pool.query(`INSERT INTO site_events (day, kind, path, visitor, source) VALUES (CURRENT_DATE, 'pageview', '/', 'earlier', 'Direct')`);

  const stored = (await pool.query(`SELECT device, lang, country FROM site_events WHERE visitor <> 'earlier' ORDER BY id`)).rows;
  assert.deepEqual(stored[0], { device: 'phone', lang: 'en', country: 'ZA' });
  assert.deepEqual(stored[3], { device: 'desktop', lang: 'de', country: 'US' });
  const columns = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'site_events'`)).rows.map((c) => c.column_name);
  assert.ok(!columns.some((c) => /ip|address|agent/.test(c)), 'no address and no browser string is kept');

  const { body: r } = await agent.get('/api/website-analytics?days=7').expect(200);
  const rows = (g) => g.map((x) => [x.key, x.visitors, x.book_clicks]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  assert.deepEqual(rows(r.devices), [['desktop', 1, 0], [null, 1, 0], ['phone', 1, 1]]);
  assert.deepEqual(rows(r.countries), [[null, 1, 0], ['US', 1, 0], ['ZA', 1, 1]]);
  assert.deepEqual(rows(r.languages), [['de', 1, 0], ['en', 1, 1], [null, 1, 0]]);
});

test('only admins see the Website page', async () => {
  const manager = await seedUser({ role: 'property_manager' });
  const agent = await getAgent();
  await loginAs(agent, manager);
  await agent.get('/api/website-analytics').expect(403);
  await request(app).get('/api/website-analytics').expect(401);
});

test('the booking page counts dates picked and payment started, and its own visits only when opened on its own', async () => {
  const admin = await seedUser({ role: 'admin' });
  const p = await seedProperty({ owner: admin, name: 'The loft', max_guests: 3 });
  await accounts.connect(p.id, { secretKey: 'rk_live_loft', accountName: 'Francesca' });
  await pool.query("UPDATE properties SET public_booking = TRUE, booking_slug = 'the-loft' WHERE id = $1", [p.id]);
  const page = (await request(app).get('/book/the-loft').expect(200)).text;
  assert.match(page, /count\('select_dates'\)/);
  assert.match(page, /count\('begin_checkout'\); toCheckout/);
  assert.match(page, /if \(!embed\) \{\s*var qs = new URLSearchParams/);
  assert.match(page, /sendBeacon\('\/book\/visit'/);
  assert.doesNotMatch(page.slice(page.indexOf('function count'), page.indexOf('function count') + 600), /first_name|email|phone/, 'nothing about the guest');
});

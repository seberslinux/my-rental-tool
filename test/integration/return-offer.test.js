/**
 * The next-booking offer: one shared discount code and a text per house,
 * written to Smoobu as the [return_offer] placeholder. Every Smoobu call
 * goes to the mock; nothing here reaches a real guest or a real template.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { getApp, getAgent, resetDb, closePool } = require('../helpers/harness');
const { seedUser, seedProperty, loginAs } = require('../helpers/seed');
const mock = require('../helpers/mock-smoobu');
const codes = require('../../src/services/discount-codes');
const { pool } = require('../../src/db/database');

const LOFT_APT = 5500001;
const LODGE_APT = 5500002;
let app;
const before = process.env.PUBLIC_BASE_URL;

test.before(async () => { app = await getApp(); process.env.PUBLIC_BASE_URL = 'https://book.example.test'; });
test.beforeEach(async () => { await resetDb(); mock.reset(); });
test.after(async () => { if (before == null) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = before; await closePool(); });

async function setup() {
  const admin = await seedUser({ role: 'admin' });
  const loft = await seedProperty({ owner: admin, name: 'Scarborough Loft', smoobu_id: LOFT_APT });
  const lodge = await seedProperty({ owner: admin, name: 'Hilltop Lodge', smoobu_id: LODGE_APT });
  const cottage = await seedProperty({ owner: admin, name: 'Not on the website', smoobu_id: 5500003 });
  await pool.query("UPDATE properties SET public_booking = TRUE, booking_slug = 'the-loft' WHERE id = $1", [loft.id]);
  await pool.query("UPDATE properties SET public_booking = TRUE, booking_slug = 'hill-top-lodge' WHERE id = $1", [lodge.id]);
  // Smoobu already holds the lodge's placeholder, and one of somebody else's.
  mock.setPlaceholders([
    { id: 7, key: 'return_offer', defaultValue: 'old words', type: 2, foreignId: LODGE_APT },
    { id: 8, key: 'wifi_password', defaultValue: 'abc', type: 2, foreignId: LOFT_APT },
  ]);
  const agent = await getAgent();
  await loginAs(agent, admin);
  return { agent, admin, loft, lodge, cottage };
}

test('before anything is set: no offer, the standard wording, nothing sent to Smoobu', async () => {
  const { agent } = await setup();
  const { body } = await agent.get('/api/payment-links/return-offer').expect(200);
  assert.equal(body.offer, null);
  assert.equal(body.placeholder, '[return_offer]');
  assert.match(body.default_text, /\{link\}/);
  assert.deepEqual(body.houses.map((h) => [h.name, h.message]), [['Hilltop Lodge', null], ['Scarborough Loft', null]]);
  assert.equal(mock.calls.createCustomPlaceholder.length + mock.calls.updateCustomPlaceholder.length, 0);
});

test('setting the offer makes one shared code and writes each house its own link', async () => {
  const { agent } = await setup();
  const { body } = await agent.post('/api/payment-links/return-offer').send({ percent: 12 }).expect(200);
  const code = body.offer.code.code;
  assert.match(code, /^WELCOME-[A-Z0-9]{4}$/);
  assert.equal(body.offer.code.max_uses, 100);
  assert.deepEqual(body.failed, []);

  // The lodge's text placeholder existed and is updated; everything else is created. The third house is left alone.
  assert.equal(mock.calls.updateCustomPlaceholder.length, 1);
  assert.equal(mock.calls.updateCustomPlaceholder[0].id, 7);
  assert.equal(mock.calls.createCustomPlaceholder.length, 5, 'the whole text for the loft, and the link and the code for both');
  const made = mock.calls.createCustomPlaceholder.find((c) => c.key === 'return_offer');

  // The link and the code are also there by themselves, for a template that words the offer itself.
  const part = (key, apt) => mock.calls.createCustomPlaceholder.find((c) => c.key === key && c.foreignId === apt).defaultValue;
  assert.equal(part('return_offer_link', LOFT_APT), `https://book.example.test/book/the-loft?code=${code}`);
  assert.match(part('return_offer_link', LODGE_APT), /book\/hill-top-lodge\?code=/);
  assert.equal(part('return_offer_code', LOFT_APT), code);
  assert.deepEqual(body.parts, { link: '[return_offer_link]', code: '[return_offer_code]' });
  assert.deepEqual([made.key, made.type, made.foreignId], ['return_offer', 2, LOFT_APT]);
  assert.match(made.defaultValue, new RegExp(`https://book\\.example\\.test/book/the-loft\\?code=${code}`));
  assert.match(made.defaultValue, /Scarborough Loft/);
  assert.match(made.defaultValue, /12% off/);
  assert.match(mock.calls.updateCustomPlaceholder[0].defaultValue, /book\/hill-top-lodge\?code=/);
  assert.doesNotMatch(made.defaultValue, /\{[a-z]+\}/, 'nothing left unfilled');

  // The code works on the booking page like any other.
  assert.deepEqual(await codes.check(code), { id: (await codes.check(code)).id, code, percent: 12 });
});

test('new wording keeps the code; a new percentage or "replace" retires it', async () => {
  const { agent } = await setup();
  const first = (await agent.post('/api/payment-links/return-offer').send({ percent: 10 }).expect(200)).body.offer.code.code;
  const reworded = (await agent.post('/api/payment-links/return-offer')
    .send({ percent: 10, text: 'Come back to {house}: {link}' }).expect(200)).body;
  assert.equal(reworded.offer.code.code, first, 'same code, so links guests already hold keep working');
  assert.equal(reworded.houses.find((h) => h.name === 'Scarborough Loft').message, `Come back to Scarborough Loft: https://book.example.test/book/the-loft?code=${first}`);

  const raised = (await agent.post('/api/payment-links/return-offer').send({ percent: 15, text: 'Come back to {house}: {link}' }).expect(200)).body.offer.code.code;
  assert.notEqual(raised, first);
  assert.ok((await codes.check(first)).error, 'the old code no longer works');

  const replaced = (await agent.post('/api/payment-links/return-offer').send({ percent: 15, new_code: true }).expect(200)).body.offer.code.code;
  assert.notEqual(replaced, raised);
  assert.ok((await codes.check(raised)).error);
  assert.equal((await codes.check(replaced)).percent, 15);
});

test('a text with no link or code, or a silly percentage, is refused before Smoobu hears of it', async () => {
  const { agent } = await setup();
  await agent.post('/api/payment-links/return-offer').send({ percent: 10, text: 'Do come back.' }).expect(400);
  await agent.post('/api/payment-links/return-offer').send({ percent: 80 }).expect(400);
  assert.equal(mock.calls.createCustomPlaceholder.length + mock.calls.updateCustomPlaceholder.length, 0);
});

test('a house Smoobu refuses is named, and the other still gets the text', async () => {
  const { agent } = await setup();
  // The lodge's text placeholder exists, so it is the one update; that is what Smoobu refuses here.
  mock.makeFail(Object.assign(new Error('boom'), { response: { status: 500 } }), 'updateCustomPlaceholder');
  const { body } = await agent.post('/api/payment-links/return-offer').send({ percent: 10 }).expect(200);
  assert.deepEqual(body.failed, ['Hilltop Lodge']);
  assert.ok(mock.calls.createCustomPlaceholder.some((c) => c.key === 'return_offer'), 'the loft was still written');
  assert.deepEqual(body.houses.map((h) => [h.name, h.in_smoobu]), [['Hilltop Lodge', false], ['Scarborough Loft', true]]);
});

test('only an admin may read or set the offer', async () => {
  await setup();
  const manager = await seedUser({ role: 'property_manager' });
  const agent = await getAgent();
  await loginAs(agent, manager);
  await agent.get('/api/payment-links/return-offer').expect(403);
  await agent.post('/api/payment-links/return-offer').send({ percent: 10 }).expect(403);
});

test('line breaks in the text never glue the link to the next word', () => {
  const { render } = require('../../src/services/return-offer');
  const out = render('Come back:\n{link}\nThe link applies {code}.', {
    percent: 10, code: 'WELCOME-AB12', link: 'https://book.example.test/book/the-loft?code=WELCOME-AB12', house: 'Scarborough Loft',
  });
  assert.equal(out, 'Come back: https://book.example.test/book/the-loft?code=WELCOME-AB12 The link applies WELCOME-AB12.');
});

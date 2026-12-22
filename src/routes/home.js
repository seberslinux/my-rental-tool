/**
 * Home, beyond the day itself: guests waiting for an answer, how the
 * business is doing, and what is worth changing.
 *
 * Kept apart from /dashboard/today on purpose. Waiting guests come from
 * Smoobu and the comparison reads a year of bookings, and neither may
 * hold up the list of who arrives today.
 */

const express = require('express');
const router = express.Router();
const { getAll, getOne, run } = require('../db/database');
const { scopeProperties, denyIfOutOfScope } = require('../middleware/auth');
const { getApiKeyForUser, getApiKeyForProperty } = require('../services/api-key-resolver');
const smoobu = require('../services/smoobu');
const { ratesForApartment, normalizeRate } = require('../services/rate-sync');
const { threads, waitingForAnswer, settle } = require('../services/guest-messages');
const { outlook, business } = require('../services/outlook');
const summary = require('../services/home-summary');
const ai = require('../services/ai-assist');

router.use(scopeProperties);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const nextDay = (s, n = 1) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

async function myProperties(req, only = 0) {
  const scoped = req.accessiblePropertyIds;
  const rows = await getAll('SELECT id, name, smoobu_id FROM properties WHERE ($1::int[] IS NULL OR id = ANY($1::int[])) ORDER BY name', [scoped || null]);
  return only ? rows.filter((p) => p.id === only) : rows;
}

/** Guests whose last message still wants an answer. */
router.get('/waiting', async (req, res) => {
  try {
    const properties = await myProperties(req, Number(req.query.property_id) || 0);
    // The newest page is plenty: anything older has scrolled past two weeks.
    const list = await threads(properties, await getApiKeyForUser(req.user.id), { maxPages: 1 });
    res.json({ waiting: await waitingForAnswer(list) });
  } catch (err) {
    console.error('Home: guest messages failed —', err.response?.status || '', err.message);
    res.status(502).json({ error: 'Could not reach Smoobu for your messages.' });
  }
});

/** "No answer needed": off Home until the guest writes again. */
router.post('/waiting/:bookingId/settled', async (req, res) => {
  const id = Number(req.params.bookingId);
  const messageId = Number(req.body && req.body.message_id);
  if (!Number.isInteger(id) || !Number.isInteger(messageId) || messageId <= 0) return res.status(400).json({ error: 'That is not a message' });
  const booking = await getOne('SELECT property_id FROM bookings WHERE smoobu_id = $1', [id]);
  if (!booking) return res.status(404).json({ error: 'No booking like that here' });
  if (denyIfOutOfScope(req, res, booking.property_id)) return;
  await settle(id, messageId, booking.property_id);
  res.json({ ok: true });
});

router.get('/outlook', async (req, res) => {
  try {
    const only = Number(req.query.property_id) || 0;
    const ids = (await myProperties(req, only)).map((p) => p.id);
    if (!ids.length) return res.json({ outlook: null, summary: null });
    const o = await outlook(ids);
    // One house on its own is worded by rule; Claude writes about them all.
    const have = only ? null : await summary.stored(ids, o.today);
    if (have) await summary.seen(ids);
    res.json({ outlook: o, summary: have || summary.byRule(o), write: !only && !have && ai.available() });
  } catch (err) {
    console.error('Home: outlook failed —', err.message);
    res.status(500).json({ error: 'Could not work out how you are doing' });
  }
});

/** The figures on the Business page. */
router.get('/business', async (req, res) => {
  try {
    const ids = (await myProperties(req, Number(req.query.property_id) || 0)).map((p) => p.id);
    res.json({ standing: ids.length ? await business(ids) : null });
  } catch (err) {
    console.error('Business page failed —', err.message);
    res.status(500).json({ error: 'Could not work out how you are doing' });
  }
});

/** Today's summary from Claude, written now if this is the first visit. */
router.post('/outlook/summary', async (req, res) => {
  const ids = (await myProperties(req)).map((p) => p.id);
  if (!ids.length) return res.status(404).json({ error: 'No property to write about' });
  try {
    res.json({ summary: await summary.write(ids) });
  } catch (err) {
    if (err instanceof ai.AiError) return res.status(err.status).json({ error: err.message });
    console.error('Home summary failed:', err.message);
    res.status(500).json({ error: 'Could not write the summary' });
  }
});

/** Put a suggestion away. Every key names its property, which is checked. */
router.post('/dismiss', async (req, res) => {
  const keys = Array.isArray(req.body && req.body.keys) ? req.body.keys.map(String).slice(0, 50) : [];
  const parts = keys.map((k) => /^(?:short|price):(\d+):\d{4}-\d{2}-\d{2}$/.exec(k));
  if (!keys.length || parts.some((m) => !m)) return res.status(400).json({ error: 'That cannot be put away' });
  for (const id of new Set(parts.map((m) => Number(m[1])))) if (denyIfOutOfScope(req, res, id)) return;
  for (const key of keys) {
    await run(
      `INSERT INTO dismissed_needs (key, severity, dismissed_by) VALUES ($1, 'attention', $2)
       ON CONFLICT (key) DO UPDATE SET dismissed_by = EXCLUDED.dismissed_by, dismissed_at = NOW()`,
      [key, req.user ? req.user.id : null]
    );
  }
  res.json({ ok: true });
});

/**
 * Let short gaps be booked: the minimum stay on those nights becomes the
 * length of the gap. The price is not touched.
 *
 * Smoobu wants a price with every change, so each night's current one is
 * read from Smoobu first and sent back as it was. Our own copy can be a
 * few hours old, and writing that would quietly undo a price changed
 * since. A night sold in the meantime is left alone and reported.
 */
router.post('/short-stays', async (req, res) => {
  const gaps = Array.isArray(req.body && req.body.gaps) ? req.body.gaps.slice(0, 30) : [];
  const ok = (g) => g && Number.isInteger(g.property_id) && DAY.test(String(g.date)) && Number.isInteger(g.nights) && g.nights >= 1 && g.nights <= 6;
  if (!gaps.length || !gaps.every(ok)) return res.status(400).json({ error: 'Choose at least one night' });
  const ids = [...new Set(gaps.map((g) => g.property_id))];
  for (const id of ids) if (denyIfOutOfScope(req, res, id)) return;

  const changed = [], skipped = [];
  let failed = null;
  for (const g of gaps) {
    const property = await getOne('SELECT id, name, smoobu_id FROM properties WHERE id = $1', [g.property_id]);
    if (!property) return res.status(404).json({ error: 'Property not found' });
    const nights = Array.from({ length: g.nights }, (_, i) => nextDay(g.date, i));
    const where = { property_id: property.id, property: property.name, date: g.date, nights: g.nights };
    try {
      const apiKey = await getApiKeyForProperty(property.id);
      const live = ratesForApartment(await smoobu.getRates(property.smoobu_id, nights[0], nights[nights.length - 1], apiKey), property.smoobu_id);
      const now = nights.map((n) => (live[n] ? normalizeRate(live[n]) : null));
      if (now.some((r) => !r || !r.available || !(r.price > 0))) { skipped.push(where); continue; }
      for (let i = 0; i < nights.length; i++) {
        await smoobu.setRatesForDates(property.smoobu_id, [nights[i]], now[i].price, apiKey, g.nights);
        await run(
          `INSERT INTO daily_rates (property_id, date, price, min_stay, fetched_at) VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (property_id, date) DO UPDATE SET price = EXCLUDED.price, min_stay = EXCLUDED.min_stay, fetched_at = NOW()`,
          [property.id, nights[i], now[i].price, g.nights]
        );
      }
      changed.push(where);
    } catch (err) {
      console.error('Short stays: Smoobu failed —', err.response?.status || '', err.message);
      failed = where;
      break;
    }
  }
  if (failed && !changed.length) return res.status(502).json({ error: 'Smoobu did not take the change. Try again in a moment.', changed, skipped });
  res.json({ ok: !failed, changed, skipped, error: failed ? 'Smoobu stopped part way. The rest is unchanged.' : null });
});

module.exports = router;

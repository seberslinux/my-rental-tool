/**
 * The changeable words in Smoobu's automated guest messages.
 *
 * Smoobu sends the automated messages (booking confirmation, the day
 * before arrival, day 2, after checkout) from its own templates, and its
 * API can neither read nor change a template. What it can change is a
 * custom placeholder — a named value a template inserts, such as the
 * Wi-Fi password or the key box code — kept for the whole account, one
 * apartment or one booking, with a translation per language if wanted.
 * Changing one changes every automated message that uses it from then on.
 *
 * Scoped like everything else: an apartment's placeholder belongs to
 * whoever may see that property, a booking's to whoever may see the
 * booking's property. An account-wide one reaches every property, so
 * only an account that sees every property may change it.
 */

const express = require('express');
const router = express.Router();
const { getAll } = require('../db/database');
const { scopeProperties, isPropertyInScope, requireRole } = require('../middleware/auth');
const { getApiKeyForUser } = require('../services/api-key-resolver');
const smoobu = require('../services/smoobu');

const BOOKING = 1;
const APARTMENT = 2;
/** Long enough for directions to the key box. */
const MAX_LENGTH = 2000;
const KEY = /^[A-Za-z][A-Za-z0-9_]{1,49}$/;
const LOCALE = /^[a-z]{2}(_[A-Z]{2})?$/;

router.use(scopeProperties);

function unreachable(res, err) {
  console.error('Auto message texts: Smoobu failed —', err.response?.status || '', err.message);
  return res.status(502).json({ error: 'Could not reach Smoobu. Try again in a moment.' });
}

/** Smoobu's ids for what this account may see, mapped to this app's properties. */
async function lookups(req) {
  const scoped = req.accessiblePropertyIds;
  const properties = await getAll(
    scoped === null ? 'SELECT id, name, smoobu_id FROM properties' : 'SELECT id, name, smoobu_id FROM properties WHERE id = ANY($1)',
    scoped === null ? [] : [scoped]
  );
  return { byApartment: new Map(properties.map((p) => [String(p.smoobu_id), p])) };
}

async function bookingProperties(ids) {
  if (ids.length === 0) return new Map();
  const rows = await getAll(
    `SELECT b.smoobu_id, b.property_id, b.check_in, b.check_out, p.name AS property
       FROM bookings b JOIN properties p ON p.id = b.property_id WHERE b.smoobu_id = ANY($1)`,
    [ids.map(Number)]
  );
  return new Map(rows.map((r) => [String(r.smoobu_id), r]));
}

/**
 * One placeholder as this app gives it, or null when this account may not
 * see it.
 */
function describe(ph, req, { byApartment }, bookings) {
  const type = ph.type == null ? null : Number(ph.type);
  const base = { id: Number(ph.id), key: ph.key, value: ph.defaultValue ?? '' };
  if (type === APARTMENT) {
    const property = byApartment.get(String(ph.foreignId));
    if (!property) return null;
    return { ...base, applies_to: 'property', property_id: property.id, property: property.name, editable: true };
  }
  if (type === BOOKING) {
    const b = bookings.get(String(ph.foreignId));
    if (!b || !isPropertyInScope(req, b.property_id)) return null;
    return {
      ...base, applies_to: 'booking', booking_id: Number(ph.foreignId), property_id: b.property_id, property: b.property,
      check_in: String(b.check_in).slice(0, 10), check_out: String(b.check_out).slice(0, 10), editable: true,
    };
  }
  return { ...base, applies_to: 'account', editable: req.accessiblePropertyIds === null };
}

async function visible(req, apiKey) {
  const all = await smoobu.getCustomPlaceholders(apiKey);
  const bookingIds = all.filter((p) => Number(p.type) === BOOKING && p.foreignId != null).map((p) => p.foreignId);
  const [maps, bookings] = await Promise.all([lookups(req), bookingProperties(bookingIds)]);
  return { all, maps, bookings };
}

/** Every placeholder this account may see, with its translations. */
router.get('/', async (req, res) => {
  try {
    const apiKey = await getApiKeyForUser(req.user.id);
    const { all, maps, bookings } = await visible(req, apiKey);
    const only = Number(req.query.property_id) || 0;
    const list = all.map((p) => describe(p, req, maps, bookings)).filter(Boolean)
      .filter((p) => !only || p.applies_to === 'account' || p.property_id === only);
    for (const p of list) {
      p.translations = (await smoobu.getPlaceholderTranslations(p.id, apiKey))
        .map((t) => ({ id: Number(t.id), locale: t.locale, value: t.value }));
    }
    res.json({ placeholders: list });
  } catch (err) {
    unreachable(res, err);
  }
});

function checkValue(value) {
  if (typeof value !== 'string') return 'Give the text';
  if (value.length > MAX_LENGTH) return `Keep it under ${MAX_LENGTH} characters`;
  return null;
}

/**
 * Change a placeholder's text: its default, or one language's.
 *
 * Read back from Smoobu first, so the key and what it belongs to are sent
 * as Smoobu holds them — its update takes the whole placeholder — and so
 * the scope is judged on what it really is rather than on what was sent.
 */
router.put('/:id', requireRole('admin', 'property_manager'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'That is not a placeholder' });
  const { value, locale } = req.body || {};
  const bad = checkValue(value);
  if (bad) return res.status(400).json({ error: bad });
  if (locale != null && !LOCALE.test(String(locale))) return res.status(400).json({ error: 'A language is a code like en or de' });

  let apiKey, ph;
  try {
    apiKey = await getApiKeyForUser(req.user.id);
    ph = await smoobu.getCustomPlaceholder(id, apiKey);
  } catch (err) {
    if (err.response?.status === 404) return res.status(404).json({ error: 'No placeholder like that' });
    return unreachable(res, err);
  }
  if (!ph || ph.id == null) return res.status(404).json({ error: 'No placeholder like that' });

  const maps = await lookups(req);
  const bookings = await bookingProperties(Number(ph.type) === BOOKING && ph.foreignId != null ? [ph.foreignId] : []);
  const seen = describe(ph, req, maps, bookings);
  if (!seen) return res.status(403).json({ error: 'Access denied to this placeholder' });
  if (!seen.editable) return res.status(403).json({ error: 'Only an account that sees every property may change an account-wide text' });

  try {
    if (locale) {
      const translations = await smoobu.getPlaceholderTranslations(id, apiKey);
      const existing = translations.find((t) => t.locale === locale);
      await smoobu.setPlaceholderTranslation(id, existing ? existing.id : null, { locale, value }, apiKey);
    } else {
      await smoobu.updateCustomPlaceholder(id, {
        key: ph.key, defaultValue: value,
        type: ph.type == null ? null : Number(ph.type), foreignId: ph.foreignId == null ? null : Number(ph.foreignId),
      }, apiKey);
    }
  } catch (err) {
    console.error('Auto message texts: update failed —', err.response?.status || '', err.message);
    return res.status(502).json({ error: 'Smoobu did not take that change. Nothing was changed.' });
  }
  res.json({ saved: true, id, key: ph.key, locale: locale || null, value });
});

/**
 * A new placeholder, for a property or the whole account.
 *
 * It does nothing until a template in Smoobu uses its key, which is done
 * in Smoobu itself.
 */
router.post('/', requireRole('admin', 'property_manager'), async (req, res) => {
  const { key, value, property_id: propertyId } = req.body || {};
  if (!KEY.test(String(key || ''))) {
    return res.status(400).json({ error: 'A key is 2–50 letters, digits or _ and starts with a letter' });
  }
  const bad = checkValue(value);
  if (bad) return res.status(400).json({ error: bad });

  let type = null, foreignId = null;
  if (propertyId != null) {
    const { byApartment } = await lookups(req);
    const property = [...byApartment.values()].find((p) => p.id === Number(propertyId));
    if (!property) return res.status(403).json({ error: 'Access denied to this property' });
    if (!property.smoobu_id) return res.status(400).json({ error: 'That property is not linked to Smoobu' });
    type = APARTMENT;
    foreignId = Number(property.smoobu_id);
  } else if (req.accessiblePropertyIds !== null) {
    return res.status(403).json({ error: 'Only an account that sees every property may add an account-wide text' });
  }

  try {
    const apiKey = await getApiKeyForUser(req.user.id);
    const existing = await smoobu.getCustomPlaceholders(apiKey);
    const clash = existing.find((p) => p.key === key && (p.type == null ? null : Number(p.type)) === type
      && (p.foreignId == null ? null : Number(p.foreignId)) === foreignId);
    if (clash) return res.status(409).json({ error: `${key} already exists there (id ${clash.id}); change it instead` });
    const created = await smoobu.createCustomPlaceholder({ key, defaultValue: value, type, foreignId }, apiKey);
    res.status(201).json({ created: true, id: created && created.detail && created.detail.id, key, value, property_id: propertyId ?? null });
  } catch (err) {
    console.error('Auto message texts: create failed —', err.response?.status || '', err.message);
    res.status(502).json({ error: 'Smoobu did not take that. Nothing was added.' });
  }
});

module.exports = router;

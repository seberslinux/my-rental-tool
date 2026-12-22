/**
 * The next-booking offer in Smoobu's automated messages.
 *
 * Smoobu sends the after-checkout and review messages from its own
 * templates, which its API cannot read or change. What it can change is
 * a custom placeholder a template inserts. This keeps one, `return_offer`,
 * per house: a sentence or two inviting the guest back, with that house's
 * direct booking link and a discount code already in it.
 *
 * The owner puts [return_offer] into a Smoobu template once. After that
 * the wording, the percentage and the code are changed from here, and
 * every message sent from then on carries the new text.
 *
 * The code is one shared code, good for many bookings, because an
 * apartment's placeholder is the same for every guest of that house. It
 * can be replaced at any time; the old one then stops working.
 *
 * Smoobu drops line breaks inside a placeholder, so `return_offer` can
 * only ever be one paragraph. For a message worded and laid out in the
 * Smoobu template itself, the link and the code are also written as
 * their own placeholders, `return_offer_link` and `return_offer_code`.
 *
 * Nothing here sends a message. It only changes what Smoobu will insert.
 */

const { getAll, getOne, run } = require('../db/database');
const codes = require('./discount-codes');
const smoobu = require('./smoobu');
const { bookingBaseUrl } = require('../middleware/booking-host');

const KEY = 'return_offer';
const LINK_KEY = 'return_offer_link';
const CODE_KEY = 'return_offer_code';
const APARTMENT = 2;
const MAX_USES = 100;
const DAYS = 365;
const MAX_TEXT = 1200;
const DEFAULT_TEXT = 'If you would like to come back to {house}, book directly with us and take {percent}% off your next stay: {link} (the link applies your code {code} for you).';
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/**
 * The text a guest of one house reads. Smoobu drops line breaks inside a
 * placeholder, which glued the link to the next word and broke it, so line
 * breaks become spaces here and the app shows what the guest really gets.
 */
function render(text, { percent, code, link, house }) {
  return String(text)
    .replace(/\{percent\}/g, String(percent))
    .replace(/\{code\}/g, code)
    .replace(/\{link\}/g, link)
    .replace(/\{house\}/g, house)
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .trim();
}

function linkFor(slug, code) {
  const base = bookingBaseUrl();
  return `${base || ''}/book/${slug}?code=${encodeURIComponent(code)}`;
}

/** Houses that take bookings on the website and are linked to Smoobu. */
async function houses(propertyIds = null) {
  return getAll(
    `SELECT id, name, booking_slug AS slug, smoobu_id FROM properties
      WHERE public_booking AND booking_slug IS NOT NULL AND smoobu_id IS NOT NULL
        AND ($1::int[] IS NULL OR id = ANY($1::int[])) ORDER BY name`,
    [propertyIds]
  );
}

/** The code is usable when it is on, in date and not used up. */
const usable = (c) => Boolean(c && c.active && c.uses < c.max_uses && c.expires_on >= new Date().toISOString().slice(0, 10));

/** The offer as it stands, with what each house's message would say. */
async function current(propertyIds = null) {
  const row = await getOne('SELECT code_id, percent, text, applied, updated_at FROM return_offer WHERE id = 1');
  const code = row && row.code_id ? await codes.byId(row.code_id) : null;
  const list = await houses(propertyIds);
  const text = row ? row.text : DEFAULT_TEXT;
  const applied = (row && (typeof row.applied === 'string' ? JSON.parse(row.applied) : row.applied)) || {};
  return {
    key: KEY,
    placeholder: `[${KEY}]`,
    parts: { link: `[${LINK_KEY}]`, code: `[${CODE_KEY}]` },
    default_text: DEFAULT_TEXT,
    offer: row ? {
      percent: row.percent, text, updated_at: row.updated_at,
      code: code ? { code: code.code, uses: code.uses, max_uses: code.max_uses, expires_on: code.expires_on, usable: usable(code) } : null,
    } : null,
    houses: list.map((h) => ({
      property_id: h.id, name: h.name,
      in_smoobu: Boolean(applied[h.id] && applied[h.id].ok),
      message: code ? render(text, { percent: row.percent, code: code.code, link: linkFor(h.slug, code.code), house: h.name }) : null,
    })),
  };
}

/**
 * Set the offer and write it to Smoobu for every house.
 *
 * A new code is made the first time, when the percentage changes, when
 * the old code can no longer be used, or when asked for; the old one is
 * switched off so that only one shared code is ever live.
 */
async function apply({ percent, text, newCode = false, userId = null, apiKey }) {
  const pct = Number(percent);
  if (!Number.isInteger(pct) || pct < 1 || pct > 50) throw fail('The discount must be 1 to 50%');
  const body = String(text == null || String(text).trim() === '' ? DEFAULT_TEXT : text).trim();
  if (body.length > MAX_TEXT) throw fail(`Keep the text under ${MAX_TEXT} characters`);
  if (!body.includes('{link}') && !body.includes('{code}')) throw fail('The text needs {link} or {code}, or the guest has no way to use the offer');
  if (!bookingBaseUrl() && body.includes('{link}')) throw fail('The booking address is not set (PUBLIC_BASE_URL), so a link cannot be made', 500);

  const list = await houses();
  if (!list.length) throw fail('No house takes bookings on the website yet. Switch one on first.');

  const row = await getOne('SELECT code_id, percent FROM return_offer WHERE id = 1');
  let code = row && row.code_id ? await codes.byId(row.code_id) : null;
  if (newCode || !usable(code) || code.percent !== pct) {
    const old = code;
    code = await codes.create({ label: 'Welcome back offer', percent: pct, maxUses: MAX_USES, days: DAYS, createdBy: userId });
    if (old && old.active) await codes.disable(old.id);
  }

  // Smoobu first, one house at a time: a house it refuses is reported,
  // and the others still get the new text.
  const existing = await smoobu.getCustomPlaceholders(apiKey);
  const applied = {};
  for (const h of list) {
    const link = linkFor(h.slug, code.code);
    const values = [
      [KEY, render(body, { percent: pct, code: code.code, link, house: h.name })],
      [LINK_KEY, link],
      [CODE_KEY, code.code],
    ];
    applied[h.id] = { ok: true };
    for (const [key, value] of values) {
      const ph = existing.find((p) => p.key === key && Number(p.type) === APARTMENT && Number(p.foreignId) === Number(h.smoobu_id));
      const data = { key, defaultValue: value, type: APARTMENT, foreignId: Number(h.smoobu_id) };
      try {
        if (ph) await smoobu.updateCustomPlaceholder(Number(ph.id), data, apiKey);
        else await smoobu.createCustomPlaceholder(data, apiKey);
      } catch (err) {
        console.error('Return offer: Smoobu refused', key, 'for', h.name, '—', err.response?.status || '', err.message);
        applied[h.id] = { ok: false };
      }
    }
  }

  await run(
    `INSERT INTO return_offer (id, code_id, percent, text, applied, updated_at) VALUES (1, $1, $2, $3, $4, NOW())
     ON CONFLICT (id) DO UPDATE SET code_id = EXCLUDED.code_id, percent = EXCLUDED.percent, text = EXCLUDED.text,
       applied = EXCLUDED.applied, updated_at = NOW()`,
    [code.id, pct, body, JSON.stringify(applied)]
  );
  const failed = list.filter((h) => !applied[h.id].ok).map((h) => h.name);
  return { ...(await current()), failed };
}

module.exports = { current, apply, render, KEY, DEFAULT_TEXT };

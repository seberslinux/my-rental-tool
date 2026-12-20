/**
 * What a stay carries beyond Smoobu's booking: a phone number to WhatsApp
 * the guest on, and where the guest came from.
 *
 * ## Phone
 * The host's own entry first, then the number the guest gave on the
 * website, then Smoobu's. Smoobu has one for only some stays (Airbnb
 * passes it on for some guests, Booking.com rarely), so the host can add
 * one by hand.
 *
 * ## Lead source
 * The host's own entry first. Otherwise: the channel for a channel
 * booking; for a website booking, a returning-guest code, then what the
 * guest answered to "How did you hear about us?", then "Website"; a
 * payment link the host sent is "Direct".
 */

const { getAll, run } = require('../db/database');
const { normalizePlatform } = require('./analytics-calc');

/** What a website guest can answer, and what the host can choose. */
const HEARD_FROM = ['Stayed before', 'Google', 'Instagram', 'Facebook', 'A friend', 'Airbnb or Booking.com', 'Other'];
const LEAD_SOURCES = ['Airbnb', 'Booking.com', 'VRBO', 'Website', 'Direct', ...HEARD_FROM];

/**
 * A number WhatsApp can open (wa.me wants the country code and digits
 * only), or null. A South African number written locally, 082 123 4567,
 * becomes 27821234567; anything else must already carry its country code.
 */
function whatsappNumber(phone) {
  let s = String(phone || '').trim();
  if (!s) return null;
  s = s.replace(/[\s().-]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  else if (/^0\d{9}$/.test(s)) s = `27${s.slice(1)}`;
  if (!/^\d{8,15}$/.test(s)) return null;
  return s;
}

function rawOf(b) {
  const raw = b.raw_payload;
  if (!raw) return {};
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
  return raw;
}

/**
 * Adds guest_phone, whatsapp, lead_source and lead_source_set (whether
 * the host chose it) to each booking row, in place.
 */
async function annotate(bookings) {
  const ids = [...new Set(bookings.map((b) => Number(b.smoobu_id)).filter(Number.isFinite))];
  if (!ids.length) return bookings;
  const extras = new Map((await getAll(
    'SELECT booking_smoobu_id, phone, lead_source FROM booking_extras WHERE booking_smoobu_id = ANY($1::bigint[])', [ids]
  )).map((e) => [Number(e.booking_smoobu_id), e]));
  const links = new Map((await getAll(
    `SELECT DISTINCT ON (l.smoobu_reservation_id) l.smoobu_reservation_id, l.phone, l.source, l.heard_from, l.visit_source, d.code
       FROM payment_links l LEFT JOIN discount_codes d ON d.id = l.discount_code_id
      WHERE l.smoobu_reservation_id = ANY($1::bigint[])
      ORDER BY l.smoobu_reservation_id, l.created_at DESC`, [ids]
  )).map((l) => [Number(l.smoobu_reservation_id), l]));

  for (const b of bookings) {
    const id = Number(b.smoobu_id);
    const e = extras.get(id) || {};
    const l = links.get(id);
    const phone = (e.phone || (l && l.phone) || rawOf(b).phone || '').trim() || null;
    b.guest_phone = phone;
    b.whatsapp = whatsappNumber(phone);
    b.lead_source_set = Boolean(e.lead_source);
    b.lead_source = e.lead_source || autoLeadSource(b, l);
  }
  return bookings;
}

function autoLeadSource(b, link) {
  const channel = normalizePlatform(b.platform);
  if (channel !== 'Direct') return channel;
  if (!link) return 'Direct';
  if (link.source !== 'website') return 'Direct';
  if (link.code) return `Stayed before (code ${link.code})`;
  // What the guest told us first; otherwise where their visit came from.
  const from = link.heard_from || link.visit_source;
  return from && from !== 'Direct' ? `Website · ${from}` : 'Website';
}

/**
 * The host's phone number and lead source for a stay. An empty value
 * clears it, so the automatic one shows again.
 */
async function save(smoobuId, { phone, lead_source: leadSource } = {}, userId = null) {
  const fail = (m) => Object.assign(new Error(m), { status: 400 });
  const fields = {};
  if (phone !== undefined) {
    const p = String(phone || '').trim();
    if (p && !whatsappNumber(p)) throw fail('That does not look like a phone number. Include the country code, like +27 82 123 4567.');
    fields.phone = p || null;
  }
  if (leadSource !== undefined) {
    const l = String(leadSource || '').trim();
    if (l && !LEAD_SOURCES.includes(l)) throw fail(`Choose one of: ${LEAD_SOURCES.join(', ')}`);
    fields.lead_source = l || null;
  }
  if (!Object.keys(fields).length) throw fail('Nothing to save');
  await run(
    `INSERT INTO booking_extras (booking_smoobu_id, phone, lead_source, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (booking_smoobu_id) DO UPDATE SET
       phone = CASE WHEN $5 THEN EXCLUDED.phone ELSE booking_extras.phone END,
       lead_source = CASE WHEN $6 THEN EXCLUDED.lead_source ELSE booking_extras.lead_source END,
       updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [smoobuId, fields.phone ?? null, fields.lead_source ?? null, userId, 'phone' in fields, 'lead_source' in fields]
  );
}

module.exports = { annotate, save, whatsappNumber, HEARD_FROM, LEAD_SOURCES };

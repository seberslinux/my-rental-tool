const express = require('express');
const { BOOKING_FEE_SQL, FEE_COLUMNS } = require('../services/channel-fees');
const { highlights } = require('../services/analytics-highlights');
const router = express.Router();
const { getAll, getOne, run, transaction } = require('../db/database');
const smoobu = require('../services/smoobu');
// One mapping and one write for a booking, shared with the webhook.
const { mapSmoobuBooking } = require('../services/smoobu-mapper');
const { upsertBooking } = require('../services/booking-store');
const { detectCurrency } = require('../services/currency-detect');
const { bulkConvert, getDisplayCurrency } = require('../services/exchange-rates');
const { scopeProperties, enforcePropertyScope, requireRole, denyIfOutOfScope } = require('../middleware/auth');
const { bookingBaseUrl } = require('../middleware/booking-host');
const publicReviews = require('../services/public-reviews');
const guestReviews = require('../services/guest-reviews');
const { getApiKeyForProperty, getApiKeyForUser } = require('../services/api-key-resolver');
const {
  calcDeductions,
  isBlockedPlatform,
  normalizePlatform,
  analyzeSentiment,
  aggregateRevenueByMonth,
  aggregateRevenueByProperty,
  aggregateRevenueByPlatform,
  aggregateAdrByMonth,
} = require('../services/analytics-calc');
// Single source of truth for revenue attribution — shared with the Home
// dashboard KPIs so the two pages can never disagree.
const { revenueInWindow, nightsSoldInWindow } = require('../services/revenue');
const { syncRates } = require('../services/rate-sync');

// `to` params are inclusive dates; revenue windows are half-open [from, to).
function addDaysStr(dateStr, days) {
  const ms = Date.UTC(
    Number(dateStr.slice(0, 4)),
    Number(dateStr.slice(5, 7)) - 1,
    Number(dateStr.slice(8, 10)),
  );
  return new Date(ms + days * 86400000).toISOString().slice(0, 10);
}

// Apply property scoping to all analytics routes
router.use(scopeProperties);

// Helper: parse property_id param (supports comma-separated IDs or 'all')
function parsePropertyIds(raw) {
  if (!raw || raw === 'all') return null; // null means no filter
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

// Scoped version: intersect requested IDs with user's allowed IDs
function scopedPropertyIds(req) {
  return enforcePropertyScope(req, parsePropertyIds(req.query.property_id));
}

function addPropertyFilter(propIds, column, params) {
  if (!propIds) return '';
  const placeholders = propIds.map((_, i) => `$${params.length + i + 1}`).join(',');
  propIds.forEach(id => params.push(id));
  return ` AND ${column} IN (${placeholders})`;
}

// Sync rates from Smoobu (GET only, no writes to Smoobu).
//
// The fetch-and-store loop lives in services/rate-sync.js because the
// booking sync runs it too — this endpoint remains for a manual refresh.
// Its own copy of the loop had drifted to a 60-day horizon while bookings
// ran to 180, so the calendar lost rates three months before it lost
// bookings.
router.post('/sync-rates', async (req, res) => {
  try {
    const result = await syncRates({
      apiKeyForProperty: (p) => getApiKeyForProperty(p.id),
    });
    res.json({ synced: result.synced, failures: result.failures });
  } catch (err) {
    console.error('Rate sync failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Phone country code to country name mapping
const PHONE_COUNTRY_MAP = {
  '27': 'South Africa', '1': 'United States', '44': 'United Kingdom',
  '49': 'Germany', '33': 'France', '31': 'Netherlands', '32': 'Belgium',
  '34': 'Spain', '39': 'Italy', '41': 'Switzerland', '43': 'Austria',
  '45': 'Denmark', '46': 'Sweden', '47': 'Norway', '48': 'Poland',
  '351': 'Portugal', '353': 'Ireland', '358': 'Finland', '420': 'Czech Republic',
  '36': 'Hungary', '30': 'Greece', '90': 'Turkey', '7': 'Russia',
  '61': 'Australia', '64': 'New Zealand', '81': 'Japan', '82': 'South Korea',
  '86': 'China', '91': 'India', '55': 'Brazil', '52': 'Mexico',
  '54': 'Argentina', '56': 'Chile', '57': 'Colombia', '971': 'UAE',
  '966': 'Saudi Arabia', '972': 'Israel', '20': 'Egypt', '234': 'Nigeria',
  '254': 'Kenya', '255': 'Tanzania', '256': 'Uganda', '263': 'Zimbabwe',
  '267': 'Botswana', '258': 'Mozambique', '260': 'Zambia', '264': 'Namibia',
  '230': 'Mauritius', '262': 'Reunion', '261': 'Madagascar',
  '65': 'Singapore', '60': 'Malaysia', '66': 'Thailand', '62': 'Indonesia',
  '63': 'Philippines', '84': 'Vietnam', '852': 'Hong Kong', '886': 'Taiwan',
  '354': 'Iceland', '372': 'Estonia', '371': 'Latvia', '370': 'Lithuania',
  '385': 'Croatia', '386': 'Slovenia', '421': 'Slovakia', '40': 'Romania',
  '359': 'Bulgaria', '381': 'Serbia', '387': 'Bosnia', '355': 'Albania',
};

function countryFromPhone(phone) {
  if (!phone) return '';
  // Strip spaces, dashes, parens; keep leading +
  const cleaned = phone.replace(/[\s\-()]/g, '');
  if (!cleaned.startsWith('+')) return '';
  const digits = cleaned.substring(1);
  // Try 3-digit, 2-digit, then 1-digit codes
  for (const len of [3, 2, 1]) {
    const prefix = digits.substring(0, len);
    if (PHONE_COUNTRY_MAP[prefix]) return PHONE_COUNTRY_MAP[prefix];
  }
  return '';
}

// Clear all bookings and resync from Smoobu (admin only)
router.post('/reset-and-resync', requireRole('admin'), async (req, res) => {
  try {
    // 1. Resync properties
    const syncApiKey = await getApiKeyForUser(req.user.id);
    if (!syncApiKey) return res.status(400).json({ error: 'No Smoobu API key configured' });

    const apartments = await smoobu.getProperties(syncApiKey);
    await transaction(async (client) => {
      for (const apt of apartments) {
        let d = {};
        try { d = await smoobu.getPropertyDetails(apt.id, syncApiKey) || {}; } catch {}
        const loc = d.location || {};
        const rooms = d.rooms || {};
        const price = d.price || {};
        const address = [loc.street, loc.zip, loc.city, loc.country].filter(Boolean).join(', ');
        await client.query(
          `INSERT INTO properties (smoobu_id, name, owner_user_id, address, base_price, base_currency, bedrooms, bathrooms, max_guests, property_type, neighbourhood, location)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT(smoobu_id) DO UPDATE SET
             name = excluded.name,
             address = CASE WHEN excluded.address != '' THEN excluded.address ELSE properties.address END,
             base_price = CASE WHEN excluded.base_price > 0 THEN excluded.base_price ELSE properties.base_price END,
             base_currency = CASE WHEN excluded.base_currency != 'ZAR' OR properties.base_currency = '' OR properties.base_currency IS NULL THEN excluded.base_currency ELSE properties.base_currency END,
             bedrooms = excluded.bedrooms, bathrooms = excluded.bathrooms,
             max_guests = excluded.max_guests, property_type = excluded.property_type`,
          [apt.id, apt.name, req.user.id, address, price.minimal || 0, d.currency || 'ZAR',
           rooms.bedrooms || 1, rooms.bathrooms || 1, rooms.maxOccupancy || 2, d.type?.name || 'apartment',
           loc.city || '', loc.latitude && loc.longitude ? `${loc.latitude},${loc.longitude}` : '']
        );
      }
    });

    // 2. Read every booking before touching ours. This used to delete
    // first, so a Smoobu that did not answer left the app with none.
    const twoYearsAgo = new Date(Date.now() - 2 * 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const sixMonthsOut = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const allBookings = await smoobu.getAllBookings({ from: twoYearsAgo, to: sixMonthsOut }, syncApiKey);

    const propCurrencyMap = {};
    const propsForCurrency = await getAll('SELECT smoobu_id, base_currency FROM properties');
    for (const p of propsForCurrency) propCurrencyMap[p.smoobu_id] = p.base_currency || 'ZAR';

    const { detectCurrency } = require('../services/currency-detect');
    // 3. Replace them, in one go. Only the dates Smoobu was asked about:
    // older bookings would not come back.
    await transaction(async (client) => {
      await client.query('DELETE FROM bookings WHERE check_in >= $1 AND check_in <= $2', [twoYearsAgo, sixMonthsOut]);
      for (const b of allBookings) {
        // Through the mapper and the shared write. These two paths
        // each carried their own copy of the mapping, and neither
        // wrote raw_payload — while reset-and-resync opens with
        // DELETE FROM bookings, so a resync erased every verbatim
        // payload the webhook had stored. That is the one field that
        // cannot be recovered later: Smoobu serves a limited window.
        await upsertBooking((sql, params) => client.query(sql, params), mapSmoobuBooking(b, { propertyCurrencyBySmoobuId: propCurrencyMap }));
      }
    });

    res.json({ properties: apartments.length, bookings: allBookings.length });
  } catch (err) {
    console.error('Reset and resync failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Sync historical bookings (wider range for analytics)
router.post('/sync-history', async (req, res) => {
  try {
    const twoYearsAgo = new Date(Date.now() - 2 * 365 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split('T')[0];
    const sixMonthsOut = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split('T')[0];

    // Use requesting user's key if available, else env var
    const syncApiKey = req.user ? await getApiKeyForUser(req.user.id) : process.env.SMOOBU_API_KEY;
    const allBookings = await smoobu.getAllBookings({ from: twoYearsAgo, to: sixMonthsOut }, syncApiKey);

    // Build property base_currency map for fallback
    const propCurrencyMap = {};
    const propsForCurrency = await getAll('SELECT smoobu_id, base_currency FROM properties');
    for (const p of propsForCurrency) propCurrencyMap[p.smoobu_id] = p.base_currency || 'ZAR';

    await transaction(async (client) => {
      for (const b of allBookings) {
        // Through the mapper and the shared write. These two paths
        // each carried their own copy of the mapping, and neither
        // wrote raw_payload — while reset-and-resync opens with
        // DELETE FROM bookings, so a resync erased every verbatim
        // payload the webhook had stored. That is the one field that
        // cannot be recovered later: Smoobu serves a limited window.
        await upsertBooking((sql, params) => client.query(sql, params), mapSmoobuBooking(b, { propertyCurrencyBySmoobuId: propCurrencyMap }));
      }
    });

    res.json({ synced: allBookings.length });
  } catch (err) {
    console.error('History sync failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// CSV export: revenue per property per month
router.get('/export-csv', async (req, res) => {
  try {
    const propIds = scopedPropertyIds(req);
    let bookingFilters = '';
    const bookingParams = [];
    bookingFilters += addPropertyFilter(propIds, 'b.property_id', bookingParams);

    const bookings = await getAll(
      `SELECT b.*, p.name as property_name,
              p.commission_airbnb, p.commission_booking, p.commission_vrbo,
              p.bank_charge_airbnb, p.bank_charge_booking, p.bank_charge_vrbo,
              p.vat_rate, p.vat_airbnb, p.vat_booking, p.vat_vrbo
       FROM bookings b JOIN properties p ON b.property_id = p.id
       WHERE b.status = 'confirmed'
         AND b.platform NOT IN ('Blocked channel', 'Blocked channel auto')
         ${bookingFilters}
       ORDER BY p.name ASC, b.check_in ASC`,
      bookingParams
    );

    const { bulkConvert, getDisplayCurrency } = require('../services/exchange-rates');
    const displayCurrency = await getDisplayCurrency();
    await bulkConvert(bookings, displayCurrency);

    // Aggregate by property + month
    const rows = {};
    for (const b of bookings) {
      const month = b.check_in.substring(0, 7);
      const key = `${b.property_name}|${month}`;
      if (!rows[key]) rows[key] = { property: b.property_name, month, gross: 0, commission: 0, bank_charges: 0, vat: 0, bookings: 0, nights: 0 };
      const rev = b.converted_total_price || 0;
      rows[key].gross += rev;
      rows[key].bookings += 1;
      rows[key].nights += b.length_of_stay || 1;

      // Commission
      const platform = (b.platform || '').toLowerCase();
      let commRate = 0;
      let bankRate = 0;
      // Direct bookings have no commission/bank charge. Check 'direct' first: Smoobu
      // names them "Direct booking", which contains the substring "booking".
      const isDirect = platform.includes('direct');
      if (isDirect) { /* no fees */ }
      else if (platform.includes('airbnb')) { commRate = b.commission_airbnb || 18; bankRate = b.bank_charge_airbnb || 0; }
      else if (platform.includes('booking')) { commRate = b.commission_booking || 15; bankRate = b.bank_charge_booking || 2.1; }
      else if (platform.includes('vrbo')) { commRate = b.commission_vrbo || 8; bankRate = b.bank_charge_vrbo || 0; }
      rows[key].commission += Math.round(rev * commRate / 100);
      rows[key].bank_charges += Math.round(rev * bankRate / 100);

      // VAT on commissions + bank charges (per-platform, fallback to legacy vat_rate)
      let vatRate = 0;
      if (isDirect) { /* no fees, so no VAT on fees */ }
      else if (platform.includes('airbnb')) vatRate = b.vat_airbnb || 0;
      else if (platform.includes('booking')) vatRate = b.vat_booking || 0;
      else if (platform.includes('vrbo')) vatRate = b.vat_vrbo || 0;
      if (vatRate === 0) vatRate = b.vat_rate || 0;
      if (vatRate > 0) {
        const commAmount = Math.round(rev * commRate / 100);
        const bankAmount = Math.round(rev * bankRate / 100);
        rows[key].vat += Math.round((commAmount + bankAmount) * vatRate / 100);
      }
    }

    // Build CSV
    const lines = ['Property,Month,Gross Revenue,Commission,Bank Charges,VAT,Net Revenue,Bookings,Nights,ADR'];
    for (const r of Object.values(rows).sort((a, b) => a.property.localeCompare(b.property) || a.month.localeCompare(b.month))) {
      const net = Math.round(r.gross - r.commission - r.bank_charges - r.vat);
      const adr = r.nights > 0 ? Math.round(r.gross / r.nights) : 0;
      lines.push(`${r.property},${r.month},${Math.round(r.gross)},${Math.round(r.commission)},${Math.round(r.bank_charges)},${Math.round(r.vat)},${net},${r.bookings},${r.nights},${adr}`);
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="revenue-export.csv"');
    res.send(lines.join('\n'));
  } catch (err) {
    console.error('CSV export failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Get full analytics data
const MONTH = /^\d{4}-\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A date range from the query string, or a complaint about it.
 *
 * Either bound may be a month or a day: `from` is rounded down to the
 * start of its month and `to` expanded to the end of its, so somebody
 * can ask for "2026-03" and mean the whole of March.
 *
 * Anything that is neither is refused rather than coerced. It used to be
 * coerced, and badly: an unparseable `to` gave NaN for the year and the
 * month, `new Date(NaN, NaN, 0)` is an Invalid Date, and calling
 * toISOString() on one throws. So a junk query parameter came back as a
 * 500 with a stack trace in the log instead of "that is not a date" —
 * which the security suite noticed and left standing as an
 * input-validation matter rather than a security one. It was right on
 * both counts: the payloads never reached the database as SQL.
 *
 * End of month is computed in UTC. The local-time version was correct
 * only on a server that runs UTC: east of it, midnight on the last day
 * of the month is still the previous day in UTC, and the range quietly
 * lost its final day.
 */
function monthRange(rawFrom, rawTo) {
  const from = rawFrom == null || rawFrom === '' ? null : String(rawFrom);
  const to = rawTo == null || rawTo === '' ? null : String(rawTo);

  if (from !== null && !MONTH.test(from) && !DAY.test(from)) {
    return { error: 'from must be YYYY-MM or YYYY-MM-DD' };
  }
  if (to !== null && !MONTH.test(to) && !DAY.test(to)) {
    return { error: 'to must be YYYY-MM or YYYY-MM-DD' };
  }

  return {
    from: from === null ? null : `${from.substring(0, 7)}-01`,
    to: to === null ? null :
    DAY.test(to) ? to : (() => {
      const [y, m] = to.split('-').map(Number);
      // Day 0 of the next month is the last day of this one.
      return new Date(Date.UTC(y, m, 0)).toISOString().split('T')[0];
    })(),
  };
}

router.get('/data', async (req, res) => {
  const propIds = scopedPropertyIds(req);
  const today = new Date();
  const todayStr = today.toISOString().split('T')[0];

  const { from: rawFrom, to: rawTo } = req.query;

  // Load only accessible properties
  let properties;
  if (propIds) {
    const propParams = [];
    const propFilter = addPropertyFilter(propIds, 'id', propParams);
    properties = await getAll(`SELECT * FROM properties WHERE 1=1${propFilter}`, propParams);
  } else {
    properties = await getAll('SELECT * FROM properties');
  }

  const range = monthRange(rawFrom, rawTo);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to } = range;

  // Build dynamic filter
  let bookingFilters = '';
  const bookingParams = [];
  bookingFilters += addPropertyFilter(propIds, 'b.property_id', bookingParams);
  // Select stays that OVERLAP the range, not just those that start inside
  // it. Revenue is attributed per-night (see services/revenue.js), so a
  // long stay spanning the range boundary must be fetched in order to
  // contribute its in-range nights. Filtering on check_in alone dropped
  // such bookings entirely — that's why a 100-night stay showed R25.8K on
  // Home and nothing at all on Analytics.
  if (from) {
    bookingFilters += ` AND b.check_out > $${bookingParams.length + 1}`;
    bookingParams.push(from);
  }
  if (to) {
    bookingFilters += ` AND b.check_in <= $${bookingParams.length + 1}`;
    bookingParams.push(to);
  }

  // All confirmed bookings (excluding calendar blocks)
  const BLOCKED_FILTER = ` AND b.platform NOT IN ('Blocked channel', 'Blocked channel auto')`;
  const allBookings = await getAll(
    `SELECT b.*, p.name as property_name, p.base_price as property_base_price, p.base_currency as property_base_currency, p.vat_rate as property_vat_rate, p.vat_airbnb, p.vat_booking, p.vat_vrbo, p.commission_airbnb as prop_commission_airbnb, p.commission_booking as prop_commission_booking, p.commission_vrbo as prop_commission_vrbo, p.bank_charge_airbnb, p.bank_charge_booking, p.bank_charge_vrbo, ${BOOKING_FEE_SQL} FROM bookings b
     JOIN properties p ON b.property_id = p.id
     WHERE b.status = 'confirmed'${BLOCKED_FILTER}${bookingFilters}
     ORDER BY b.check_in ASC`,
    bookingParams
  );

  // A booking Smoobu holds no price for (usually Vrbo) is price unknown.
  // It used to be filled in at properties.base_price — Smoobu's minimum
  // price floor, R80 on the Loft — which put nights on the books at a rate
  // nobody paid. Now it counts for nights and occupancy, stays at R0 in
  // revenue, and is left out of every per-night average.
  for (const b of allBookings) {
    if ((b.total_price || 0) === 0) b._price_unknown = true;
  }
  const pricedBookings = allBookings.filter((b) => !b._price_unknown);

  // Convert all booking amounts to display currency
  const displayCurrency = await getDisplayCurrency();
  await bulkConvert(allBookings, displayCurrency);

  // ADR on the comparable basis (src/pricing/comparable.js): Smoobu gross
  // per night, cleaning included, by channel and by check-in month, and
  // the same without our cleaning fee. A booking Smoobu holds no price for
  // is counted as price unknown, not at the base price. Direct bookings
  // (no markup) and stays of 28 nights or more are kept apart: they are
  // not comparable with what a competitor asks for a short stay.
  const adrComparable = await (async () => {
    const comparable = require('../pricing/comparable');
    const { cleaningFees } = require('../services/peer-cleaning');
    const ids = [...new Set(allBookings.map((b) => b.property_id))];
    const own = ids.length ? await getAll('SELECT id, property_id FROM peer_listings WHERE is_own AND active AND property_id = ANY($1::int[])', [ids]) : [];
    const fees = ids.length ? await cleaningFees(ids) : { byListing: new Map() };
    const cleaningOf = new Map(own.map((l) => [l.property_id, fees.byListing.has(l.id) ? fees.byListing.get(l.id).fee : null]));
    const groups = { by_channel: new Map(), by_month: new Map() };
    const add = (map, key, b, c) => {
      const g = map.get(key) || { key, bookings: 0, nights: 0, gross: 0, ex_cleaning: 0, ex_known: 0, price_unknown: 0 };
      if (c.price_unknown) { g.price_unknown += 1; map.set(key, g); return; }
      g.bookings += 1; g.nights += c.stay_nights; g.gross += c.comparable_gross_nightly * c.stay_nights;
      if (c.gross_ex_cleaning_nightly != null) { g.ex_cleaning += c.gross_ex_cleaning_nightly * c.stay_nights; g.ex_known += c.stay_nights; }
      map.set(key, g);
    };
    for (const b of allBookings) {
      const gross = b._imputed ? 0 : (b.converted_total_price ?? b.total_price);
      const c = comparable.fromBooking({ gross, nights: b.length_of_stay, cleaning: cleaningOf.get(b.property_id) ?? null, platform: b.platform });
      const channel = comparable.channelOf(b.platform);
      const group = channel === 'direct' ? 'direct (not comparable)' : c.stay_nights >= 28 ? `${channel}, 28+ nights (not comparable)` : channel;
      add(groups.by_channel, group, b, c);
      if (group === channel) add(groups.by_month, String(b.check_in).slice(0, 7), b, c);
    }
    const shape = (g) => ({
      [g.key.length === 7 && /^\d{4}-\d{2}$/.test(g.key) ? 'month' : 'channel']: g.key,
      bookings: g.bookings, nights: g.nights, price_unknown: g.price_unknown,
      comparable_gross_nightly: g.nights ? Math.round(g.gross / g.nights) : null,
      gross_ex_cleaning_nightly: g.ex_known ? Math.round(g.ex_cleaning / g.ex_known) : null,
    });
    return {
      basis: 'smoobu gross per night, cleaning included, excl. guest service fee; ex-cleaning takes our measured cleaning fee off each booking',
      by_channel: [...groups.by_channel.values()].map(shape),
      by_month: [...groups.by_month.values()].sort((a, b) => a.key.localeCompare(b.key)).map(shape),
      by_month_note: 'Airbnb and Booking.com stays under 28 nights only',
    };
  })();

  // --- Fetch future confirmed bookings (beyond the date range) ---
  let futureFilters = '';
  const futureParams = [];
  futureFilters += addPropertyFilter(propIds, 'b.property_id', futureParams);
  if (to) {
    futureFilters += ` AND b.check_in > $${futureParams.length + 1}`;
    futureParams.push(to);
  }
  const futureConfirmedBookings = to ? await getAll(
    `SELECT b.*, p.name as property_name, p.base_price as property_base_price, p.base_currency as property_base_currency FROM bookings b
     JOIN properties p ON b.property_id = p.id
     WHERE b.status = 'confirmed'${BLOCKED_FILTER}${futureFilters}
     ORDER BY b.check_in ASC`,
    futureParams
  ) : [];

  // Future bookings with no price stay at R0 (price unknown), as above.
  for (const b of futureConfirmedBookings) {
    if ((b.total_price || 0) === 0) b._price_unknown = true;
  }
  if (futureConfirmedBookings.length > 0) await bulkConvert(futureConfirmedBookings, displayCurrency);

  // --- Revenue by month (split into paid vs booked) — only past/current bookings ---
  const allBookingsCombined = [...allBookings, ...futureConfirmedBookings];
  const revenueTimeline = aggregateRevenueByMonth(allBookings, todayStr);

  // --- Revenue by property (with top platform) ---
  const revenueByProperty = aggregateRevenueByProperty(allBookings);

  // --- Channel performance ---
  const channelStats = {};
  const unknownByChannel = {};
  for (const b of allBookings.filter((x) => x._price_unknown)) {
    const ch = normalizePlatform(b.platform);
    unknownByChannel[ch] = (unknownByChannel[ch] || 0) + 1;
  }
  for (const b of pricedBookings) {
    const ch = normalizePlatform(b.platform);
    if (!channelStats[ch]) channelStats[ch] = { channel: ch, revenue: 0, revenue_ex_vat: 0, bank_charges: 0, bookings: 0, nights: 0, avg_ppn: 0, avg_ppn_ex_vat: 0, avg_los: 0, avg_lead_time: 0, total_ppn: 0, total_ppn_ex_vat: 0, total_lead: 0, has_imputed: false };
    const convPrice = b.converted_total_price || 0;
    const convPpn = b.converted_price_per_night || 0;
    channelStats[ch].revenue += convPrice;
    channelStats[ch].bookings += 1;
    channelStats[ch].nights += b.length_of_stay || 1;
    channelStats[ch].total_ppn += convPpn;
    channelStats[ch].total_lead += b.lead_time_days || 0;
    if (b._imputed) channelStats[ch].has_imputed = true;

    // VAT-exclusive revenue (for platforms where rates include VAT like Booking.com)
    const vatRate = b.property_vat_rate || 0;
    const isVatInclusive = vatRate > 0 && (ch === 'Booking.com');
    const vatDivisor = isVatInclusive ? (1 + vatRate / 100) : 1;
    channelStats[ch].revenue_ex_vat += Math.round(convPrice / vatDivisor);
    channelStats[ch].total_ppn_ex_vat += Math.round(convPpn / vatDivisor);

    // Bank charges
    let bankRate = 0;
    if (ch === 'Airbnb') bankRate = (b.bank_charge_airbnb || 0) / 100;
    else if (ch === 'Booking.com') bankRate = (b.bank_charge_booking || 2.1) / 100;
    else if (ch === 'VRBO') bankRate = (b.bank_charge_vrbo || 0) / 100;
    channelStats[ch].bank_charges += Math.round(convPrice * bankRate);
  }
  // A channel whose bookings all lack a price still shows, with its count.
  for (const name of Object.keys(unknownByChannel)) {
    if (!channelStats[name]) channelStats[name] = { channel: name, revenue: 0, revenue_ex_vat: 0, bank_charges: 0, bookings: 0, nights: 0, avg_ppn: 0, avg_ppn_ex_vat: 0, avg_los: 0, avg_lead_time: 0, total_ppn: 0, total_ppn_ex_vat: 0, total_lead: 0, has_imputed: false };
  }
  for (const ch of Object.values(channelStats)) {
    ch.price_unknown = unknownByChannel[ch.channel] || 0;
    ch.avg_ppn = ch.bookings > 0 ? Math.round(ch.total_ppn / ch.bookings) : 0;
    ch.avg_ppn_ex_vat = ch.bookings > 0 ? Math.round(ch.total_ppn_ex_vat / ch.bookings) : 0;
    ch.avg_los = ch.bookings > 0 ? Math.round((ch.nights / ch.bookings) * 10) / 10 : 0;
    ch.avg_lead_time = ch.bookings > 0 ? Math.round(ch.total_lead / ch.bookings) : 0;
    ch.adr = ch.nights > 0 ? Math.round(ch.revenue / ch.nights) : 0;
    ch.adr_ex_vat = ch.nights > 0 ? Math.round(ch.revenue_ex_vat / ch.nights) : 0;
    delete ch.total_ppn;
    delete ch.total_ppn_ex_vat;
    delete ch.total_lead;
  }

  // --- Occupancy by month per property ---
  // Use a wider booking set that includes bookings checking in before 'from' but overlapping into the range
  const occFrom = from || '2000-01-01';
  const occTo = to || '2099-12-31';
  let occFilters = '';
  const occParams = [];
  occFilters += addPropertyFilter(propIds, 'b.property_id', occParams);
  // Include bookings that overlap with the date range (check_out > from AND check_in <= to)
  occFilters += ` AND b.check_out > $${occParams.length + 1}`;
  occParams.push(occFrom);
  occFilters += ` AND b.check_in <= $${occParams.length + 1}`;
  occParams.push(occTo);

  const occBookings = await getAll(
    `SELECT b.check_in, b.check_out, b.property_id FROM bookings b
     WHERE b.status = 'confirmed'${BLOCKED_FILTER}${occFilters}
     ORDER BY b.check_in ASC`,
    occParams
  );

  // Clamp night counting to the requested date range
  const occRangeStart = new Date(occFrom);
  const occRangeEnd = new Date(new Date(occTo).getTime() + 24 * 60 * 60 * 1000); // day after last date

  const occupancyByMonth = {};
  for (const p of properties) {
    const pBookings = occBookings.filter((b) => b.property_id === p.id);
    for (const b of pBookings) {
      let d = new Date(Math.max(new Date(b.check_in), occRangeStart));
      const end = new Date(Math.min(new Date(b.check_out), occRangeEnd));
      while (d < end) {
        const month = d.toISOString().substring(0, 7);
        const key = `${p.id}-${month}`;
        if (!occupancyByMonth[key]) occupancyByMonth[key] = { property_id: p.id, property: p.name, month, nights: 0 };
        occupancyByMonth[key].nights += 1;
        d.setDate(d.getDate() + 1);
      }
    }
  }
  const occupancyTimeline = Object.values(occupancyByMonth).sort((a, b) =>
    a.month.localeCompare(b.month) || a.property.localeCompare(b.property)
  );

  // Add days_in_month and rate
  for (const o of occupancyTimeline) {
    const [y, m] = o.month.split('-').map(Number);
    o.days_in_month = new Date(y, m, 0).getDate();
    o.occupancy_rate = Math.round((o.nights / o.days_in_month) * 100);
  }

  // --- ADR (Average Daily Rate) by month ---
  const adrTimeline = aggregateAdrByMonth(pricedBookings);

  // --- Day-of-week analysis ---
  const dowStats = Array.from({ length: 7 }, (_, i) => ({ day: i, bookings_starting: 0, revenue: 0, nights: 0 }));
  const checkoutDowStats = Array.from({ length: 7 }, (_, i) => ({ day: i, count: 0 }));
  for (const b of allBookings) {
    const dow = new Date(b.check_in).getDay();
    dowStats[dow].bookings_starting += 1;
    dowStats[dow].revenue += b.converted_total_price || 0;
    dowStats[dow].nights += b.length_of_stay || 1;
    if (b.check_out) {
      const coDow = new Date(b.check_out).getDay();
      checkoutDowStats[coDow].count += 1;
    }
  }

  // --- Length of stay distribution ---
  const losDistribution = {};
  for (const b of allBookings) {
    const los = b.length_of_stay || 1;
    const bucket = los >= 7 ? '7+' : String(los);
    if (!losDistribution[bucket]) losDistribution[bucket] = { nights: bucket, count: 0, revenue: 0 };
    losDistribution[bucket].count += 1;
    losDistribution[bucket].revenue += b.converted_total_price || 0;
  }

  // --- Lead time distribution ---
  const leadTimeDistribution = {};
  const leadBuckets = [[0, 1, '0-1 days'], [2, 7, '2-7 days'], [8, 14, '8-14 days'], [15, 30, '15-30 days'], [31, 60, '31-60 days'], [61, 9999, '60+ days']];
  for (const b of allBookings) {
    const lt = b.lead_time_days || 0;
    for (const [min, max, label] of leadBuckets) {
      if (lt >= min && lt <= max) {
        if (!leadTimeDistribution[label]) leadTimeDistribution[label] = { bucket: label, count: 0, avg_ppn: 0, total_ppn: 0, priced: 0 };
        leadTimeDistribution[label].count += 1;
        if (!b._price_unknown) {
          leadTimeDistribution[label].total_ppn += b.converted_price_per_night || 0;
          leadTimeDistribution[label].priced += 1;
        }
        break;
      }
    }
  }
  for (const lt of Object.values(leadTimeDistribution)) {
    lt.avg_ppn = lt.priced > 0 ? Math.round(lt.total_ppn / lt.priced) : 0;
    delete lt.total_ppn;
    delete lt.priced;
  }

  // --- Booking hour distribution (time of day people book, adjusted to SAST = UTC+2) ---
  const SAST_OFFSET = 2;
  const hourDistribution = Array.from({ length: 24 }, (_, i) => ({ hour: i, count: 0 }));
  for (const b of allBookings) {
    const ca = b.created_at || '';
    if (ca.includes(' ')) {
      const timePart = ca.split(' ')[1]; // "14:46"
      const utcHour = parseInt(timePart.split(':')[0], 10);
      if (!isNaN(utcHour) && utcHour >= 0 && utcHour < 24) {
        const sastHour = (utcHour + SAST_OFFSET) % 24;
        hourDistribution[sastHour].count += 1;
      }
    }
  }

  // --- Cancellation rate ---
  let cancelFilters = '';
  const cancelParams = [];
  cancelFilters += addPropertyFilter(propIds, 'property_id', cancelParams);
  if (from) {
    cancelFilters += ` AND check_in >= $${cancelParams.length + 1}`;
    cancelParams.push(from);
  }
  if (to) {
    cancelFilters += ` AND check_in <= $${cancelParams.length + 1}`;
    cancelParams.push(to);
  }
  const allBookingsIncCancelled = await getAll(
    `SELECT status, platform FROM bookings WHERE platform NOT IN ('Blocked channel', 'Blocked channel auto')${cancelFilters}`,
    cancelParams
  );
  const totalBookings = allBookingsIncCancelled.length;
  const cancelled = allBookingsIncCancelled.filter((b) => b.status === 'cancelled').length;
  const cancellationRate = totalBookings > 0 ? Math.round((cancelled / totalBookings) * 100) : 0;

  const cancellationsByChannel = {};
  for (const b of allBookingsIncCancelled) {
    const ch = normalizePlatform(b.platform);
    if (!cancellationsByChannel[ch]) cancellationsByChannel[ch] = { channel: ch, total: 0, cancelled: 0 };
    cancellationsByChannel[ch].total += 1;
    if (b.status === 'cancelled') cancellationsByChannel[ch].cancelled += 1;
  }
  for (const c of Object.values(cancellationsByChannel)) {
    c.rate = c.total > 0 ? Math.round((c.cancelled / c.total) * 100) : 0;
  }

  // --- Price trends (daily_rates table) ---
  const priceTrends = await getAll(
    `SELECT dr.date, dr.price, dr.available, p.name as property_name, p.id as property_id
     FROM daily_rates dr
     JOIN properties p ON dr.property_id = p.id
     ORDER BY dr.date ASC`
  );

  // --- RevPAR by month (Revenue Per Available Room-night) ---
  const revparByMonth = {};
  for (const entry of revenueTimeline) {
    const [y, m] = entry.month.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    const totalAvailableNights = daysInMonth * properties.length;
    revparByMonth[entry.month] = {
      month: entry.month,
      revpar: totalAvailableNights > 0 ? Math.round(entry.total / totalAvailableNights) : 0,
      revenue: entry.total,
    };
  }

  // --- Revenue prediction (prior year × YoY growth factor) ---
  const predictions = [];
  const currentMonth = todayStr.substring(0, 7);
  // A stay reaching into the range brings its arrival month along; that
  // month is only partly here, so it is no measure of growth.
  const completedMonths = revenueTimeline.filter(m => m.month < currentMonth && (!from || m.month >= from.substring(0, 7)));

  // Forecast months: next 4 months (exclude current month)
  const forecastMonths = [];
  for (let i = 1; i <= 4; i++) {
    // From the 1st: the 31st plus a month skips February.
    const futureDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i, 1));
    forecastMonths.push(futureDate.toISOString().substring(0, 7));
  }

  if (completedMonths.length >= 1) {
    // Fetch prior year data for all completed months + forecast months
    const allMonthsForPrior = [...completedMonths.map(m => m.month), ...forecastMonths];
    const priorKeys = allMonthsForPrior.map(m => {
      const [y, mo] = m.split('-');
      return `${Number(y) - 1}-${mo}`;
    });
    const uniquePriorMonths = [...new Set(priorKeys)].sort();

    let priorParams = [];
    let priorFilter = '';
    priorFilter += addPropertyFilter(propIds, 'b.property_id', priorParams);
    priorFilter += ` AND b.check_in >= $${priorParams.length + 1}`;
    priorParams.push(uniquePriorMonths[0] + '-01');
    priorFilter += ` AND b.check_in <= $${priorParams.length + 1}`;
    priorParams.push(uniquePriorMonths[uniquePriorMonths.length - 1] + '-31');

    const priorBookingsForFc = await getAll(
      `SELECT b.check_in, b.total_price, b.length_of_stay, b.currency,
              p.base_price as property_base_price, p.base_currency as property_base_currency
       FROM bookings b JOIN properties p ON b.property_id = p.id
       WHERE b.status = 'confirmed'${BLOCKED_FILTER}${priorFilter}`,
      priorParams
    );

    // No price in Smoobu: left at R0 (price unknown), not filled in.
    if (priorBookingsForFc.length > 0) await bulkConvert(priorBookingsForFc, displayCurrency);

    const priorByMonth = {};
    for (const b of priorBookingsForFc) {
      const month = b.check_in.substring(0, 7);
      if (!priorByMonth[month]) priorByMonth[month] = { total: 0, bookings: 0, nights: 0 };
      priorByMonth[month].total += b.converted_total_price || 0;
      priorByMonth[month].bookings += 1;
      priorByMonth[month].nights += b.length_of_stay || 1;
    }

    // Compute YoY growth factor: total this year / total last year
    // Only use months where both years have data (avoids skew from outlier ratios)
    let thisYearTotal = 0;
    let lastYearTotal = 0;
    for (const cm of completedMonths) {
      const [y, mo] = cm.month.split('-').map(Number);
      const priorKey = `${y - 1}-${String(mo).padStart(2, '0')}`;
      const priorData = priorByMonth[priorKey];
      if (priorData && priorData.total > 0 && cm.total > 0) {
        thisYearTotal += cm.total;
        lastYearTotal += priorData.total;
      }
    }
    const growthFactor = lastYearTotal > 0 ? thisYearTotal / lastYearTotal : 1;

    // Generate predictions: prior year same month × growth factor
    // Skip months with no prior year data
    for (const month of forecastMonths) {
      const [y, mo] = month.split('-');
      const priorKey = `${Number(y) - 1}-${mo}`;
      const priorData = priorByMonth[priorKey];

      if (priorData && priorData.total > 0) {
        predictions.push({
          month,
          predicted_revenue: Math.round(priorData.total * growthFactor),
          predicted_bookings: Math.round(priorData.bookings * growthFactor),
          predicted_nights: Math.round(priorData.nights * growthFactor),
        });
      }
      // No prior year data → no prediction for this month
    }
  }

  // --- Future pipeline (confirmed bookings from today onwards) ---
  const futureBookings = allBookings.filter((b) => b.check_in >= todayStr);
  const futureRevenue = futureBookings.reduce((sum, b) => sum + (b.converted_total_price || 0), 0);
  const futureNights = futureBookings.reduce((sum, b) => sum + (b.length_of_stay || 0), 0);

  // --- Reviews ---
  let reviewFilters = '';
  const reviewParams = [];
  reviewFilters += addPropertyFilter(propIds, 'r.property_id', reviewParams);
  if (from) {
    reviewFilters += ` AND r.review_date >= $${reviewParams.length + 1}`;
    reviewParams.push(from);
  }
  if (to) {
    reviewFilters += ` AND r.review_date <= $${reviewParams.length + 1}`;
    reviewParams.push(to);
  }
  const reviews = await getAll(
    `SELECT r.*, p.name as property_name FROM reviews r
     JOIN properties p ON r.property_id = p.id
     WHERE 1=1${reviewFilters}
     ORDER BY r.review_date DESC`,
    reviewParams
  );

  const reviewsByProperty = {};
  for (const r of reviews) {
    if (!reviewsByProperty[r.property_name]) reviewsByProperty[r.property_name] = { property: r.property_name, count: 0, avg_rating: 0, total_rating: 0 };
    reviewsByProperty[r.property_name].count += 1;
    reviewsByProperty[r.property_name].total_rating += r.rating || 0;
  }
  for (const rv of Object.values(reviewsByProperty)) {
    rv.avg_rating = rv.count > 0 ? Math.round((rv.total_rating / rv.count) * 10) / 10 : 0;
    delete rv.total_rating;
  }

  // --- Summary KPIs ---
  // Revenue resolves through services/revenue.js — the same module the Home
  // dashboard KPIs use — so both pages report identical figures for the
  // same period. Nights are counted the same way, clipped to the range.
  const revFrom = from || null;
  const revTo = to ? addDaysStr(to, 1) : null; // `to` is inclusive; window is half-open
  const totalRevenue = revenueInWindow(allBookings, revFrom, revTo);
  const netRevenue = revenueInWindow(allBookings, revFrom, revTo, { net: true });
  const totalDeductions = totalRevenue - netRevenue;
  const totalNights = nightsSoldInWindow(allBookings, revFrom, revTo);
  const pricedNights = nightsSoldInWindow(pricedBookings, revFrom, revTo);
  const avgAdr = pricedNights > 0 ? Math.round(totalRevenue / pricedNights) : 0;
  const unknown = allBookings.filter((b) => b._price_unknown);
  const avgLos = allBookings.length > 0 ? Math.round((totalNights / allBookings.length) * 10) / 10 : 0;
  const avgLeadTime = allBookings.length > 0 ? Math.round(allBookings.reduce((sum, b) => sum + (b.lead_time_days || 0), 0) / allBookings.length) : 0;
  const hasImputedRevenue = false; // nothing is filled in any more; see price_unknown
  const totalChildren = allBookings.reduce((sum, b) => sum + (b.children || 0), 0);
  const avgGuestsPerBooking = allBookings.length > 0 ? Math.round((allBookings.reduce((sum, b) => sum + (b.num_guests || 1), 0) / allBookings.length) * 10) / 10 : 0;

  // --- Guest demographics ---
  const languageStats = {};
  const countryStats = {};
  for (const b of allBookings) {
    if (b.language) {
      languageStats[b.language] = (languageStats[b.language] || 0) + 1;
    }
    if (b.guest_country) {
      countryStats[b.guest_country] = (countryStats[b.guest_country] || 0) + 1;
    }
  }
  const topLanguages = Object.entries(languageStats)
    .map(([lang, count]) => ({ language: lang, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
  const topCountries = Object.entries(countryStats)
    .map(([country, count]) => ({ country, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15);

  // --- Prior period comparison (same months, one year earlier) ---
  let priorSummary = null;
  if (from && to) {
    const fromDate = new Date(from);
    const toDate = new Date(to);
    const rangeDays = Math.round((toDate - fromDate) / (1000 * 60 * 60 * 24)) + 1; // both ends count
    const priorFrom = new Date(fromDate);
    priorFrom.setFullYear(priorFrom.getFullYear() - 1);
    const priorTo = new Date(toDate);
    priorTo.setFullYear(priorTo.getFullYear() - 1);
    const priorFromStr = priorFrom.toISOString().split('T')[0];
    const priorToStr = priorTo.toISOString().split('T')[0];

    let priorFilters = '';
    const priorParams = [];
    priorFilters += addPropertyFilter(propIds, 'b.property_id', priorParams);
    // Stays overlapping the range, as for the period itself: like for like.
    priorFilters += ` AND b.check_out > $${priorParams.length + 1}`;
    priorParams.push(priorFromStr);
    priorFilters += ` AND b.check_in <= $${priorParams.length + 1}`;
    priorParams.push(priorToStr);

    const priorBookings = await getAll(
      `SELECT b.*, p.name as property_name, p.base_price as property_base_price, p.base_currency as property_base_currency, ${FEE_COLUMNS} FROM bookings b
       JOIN properties p ON b.property_id = p.id
       WHERE b.status = 'confirmed'${BLOCKED_FILTER}${priorFilters}
       ORDER BY b.check_in ASC`,
      priorParams
    );

    // No price in Smoobu: price unknown, as for the current period.
    for (const b of priorBookings) {
      if ((b.total_price || 0) === 0) b._price_unknown = true;
    }

    // Convert prior period bookings
    await bulkConvert(priorBookings, displayCurrency);

    const priorEnd = addDaysStr(priorToStr, 1);
    const priorRevenue = revenueInWindow(priorBookings, priorFromStr, priorEnd);
    const priorNet = revenueInWindow(priorBookings, priorFromStr, priorEnd, { net: true });
    const priorNights = nightsSoldInWindow(priorBookings, priorFromStr, priorEnd);
    const priorPricedNights = nightsSoldInWindow(priorBookings.filter((b) => !b._price_unknown), priorFromStr, priorEnd);
    const priorAdr = priorPricedNights > 0 ? Math.round(priorRevenue / priorPricedNights) : 0;
    const priorLos = priorBookings.length > 0 ? Math.round((priorNights / priorBookings.length) * 10) / 10 : 0;

    // Prior revenue by month
    const priorRevByMonth = {};
    for (const b of priorBookings) {
      // By arrival month, so a stay from before the range is not in it.
      if (b.check_in < priorFromStr) continue;
      const month = b.check_in.substring(0, 7);
      if (!priorRevByMonth[month]) priorRevByMonth[month] = { month, total: 0, deductions: 0, bookings: 0, nights: 0 };
      priorRevByMonth[month].total += b.converted_total_price || 0;
      priorRevByMonth[month].deductions += calcDeductions(b);
      priorRevByMonth[month].bookings += 1;
      priorRevByMonth[month].nights += b.length_of_stay || 1;
    }

    const priorTotalDays = rangeDays * properties.length;
    const priorAvgOcc = priorTotalDays > 0 ? Math.round((priorNights / priorTotalDays) * 100) : 0;

    // A period still running compares up to today only, after fees, the
    // way the Business page does (services/outlook.js, incomeSoFar).
    let soFar = null;
    if (todayStr > addDaysStr(from, 30) && todayStr <= to) {
      const first = priorBookings.map((b) => b.check_in).sort()[0];
      const priorToday = `${Number(todayStr.slice(0, 4)) - 1}${todayStr.slice(4)}`;
      const before = revenueInWindow(priorBookings, priorFromStr, priorToday, { net: true });
      if (first && first <= addDaysStr(priorFromStr, 31) && before > 0) {
        soFar = { this_year: revenueInWindow(allBookings, from, todayStr, { net: true }), last_year: before };
      }
    }

    priorSummary = {
      total_revenue: priorRevenue,
      net_revenue: priorNet,
      so_far: soFar,
      total_bookings: priorBookings.length,
      total_nights: priorNights,
      avg_adr: priorAdr,
      avg_los: priorLos,
      avg_occupancy: priorAvgOcc,
      revenue_timeline: Object.values(priorRevByMonth).sort((a, b) => a.month.localeCompare(b.month)),
    };
  }

  // --- Stays of four weeks or more: they fill months they are not counted in ---
  const longStays = allBookings
    .filter((b) => (b.length_of_stay || 0) >= 28)
    .map((b) => ({ check_in: b.check_in, check_out: b.check_out, channel: normalizePlatform(b.platform) }));

  const standsOut = highlights({
    months: revenueTimeline.filter((m) => !from || m.month >= from.substring(0, 7)),
    prior: priorSummary ? priorSummary.revenue_timeline : [],
    occupancy: occupancyTimeline, arrivals: dowStats, houses: properties.length, today: todayStr,
  });

  // --- Top Revenue Periods (cluster consecutive bookings, gap > 3 days = new period) ---
  const sortedBookings = [...allBookingsCombined].sort((a, b) => a.check_in.localeCompare(b.check_in));
  const revenuePeriods = [];
  let currentPeriod = null;
  for (const b of sortedBookings) {
    const gapDays = currentPeriod
      ? Math.round((new Date(b.check_in) - new Date(currentPeriod.end)) / 86400000)
      : Infinity;
    if (!currentPeriod || gapDays > 3) {
      // Start new period
      if (currentPeriod) revenuePeriods.push(currentPeriod);
      currentPeriod = {
        start: b.check_in,
        end: b.check_out,
        revenue: b.converted_total_price || 0,
        bookings: 1,
        nights: b.length_of_stay || 1,
      };
    } else {
      // Extend current period
      if (b.check_out > currentPeriod.end) currentPeriod.end = b.check_out;
      currentPeriod.revenue += b.converted_total_price || 0;
      currentPeriod.bookings += 1;
      currentPeriod.nights += b.length_of_stay || 1;
    }
  }
  if (currentPeriod) revenuePeriods.push(currentPeriod);
  const topRevenuePeriods = revenuePeriods
    .map(p => ({ ...p, revenue: Math.round(p.revenue), adr: p.nights > 0 ? Math.round(p.revenue / p.nights) : 0 }))
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 8);

  res.json({
    display_currency: displayCurrency,
    summary: {
      total_revenue: totalRevenue,
      total_deductions: totalDeductions,
      net_revenue: netRevenue,
      total_bookings: allBookings.length,
      total_nights: totalNights,
      avg_adr: avgAdr,
      avg_los: avgLos,
      avg_lead_time: avgLeadTime,
      cancellation_rate: cancellationRate,
      future_revenue: futureRevenue,
      future_bookings: futureBookings.length,
      future_nights: futureNights,
      properties_count: properties.length,
      has_imputed_revenue: hasImputedRevenue,
      price_unknown: { bookings: unknown.length, nights: unknown.reduce((n, b) => n + (Number(b.length_of_stay) || 0), 0), by_channel: unknownByChannel,
        note: 'bookings Smoobu holds no price for: counted for nights and occupancy, R0 in revenue, left out of ADR' },
      total_children: totalChildren,
      avg_guests: avgGuestsPerBooking,
    },
    prior_summary: priorSummary,
    revenue_timeline: revenueTimeline,
    revenue_by_property: revenueByProperty,
    channel_stats: Object.values(channelStats),
    occupancy_timeline: occupancyTimeline,
    adr_timeline: adrTimeline,
    adr_comparable: adrComparable,
    revpar_timeline: Object.values(revparByMonth),
    dow_stats: dowStats,
    checkout_dow_stats: checkoutDowStats,
    los_distribution: Object.values(losDistribution),
    lead_time_distribution: Object.values(leadTimeDistribution),
    hour_distribution: hourDistribution,
    cancellations_by_channel: Object.values(cancellationsByChannel),
    price_trends: priceTrends,
    predictions,
    top_revenue_periods: topRevenuePeriods,
    reviews_by_property: Object.values(reviewsByProperty),
    recent_reviews: reviews.slice(0, 20),
    long_stays: longStays,
    highlights: standsOut,
    guest_demographics: {
      countries_known: Object.values(countryStats).reduce((s, n) => s + n, 0),
      languages_known: Object.values(languageStats).reduce((s, n) => s + n, 0),
      top_languages: topLanguages,
      top_countries: topCountries,
    },
  });
});

// --- Reviews CRUD (manual entry since Smoobu has no reviews API) ---
router.get('/reviews', async (req, res) => {
  const propIds = scopedPropertyIds(req);
  let sql = `SELECT r.*, p.name as property_name FROM reviews r JOIN properties p ON r.property_id = p.id`;
  const params = [];
  if (propIds) {
    const placeholders = propIds.map((_, i) => `$${params.length + i + 1}`).join(',');
    sql += ` WHERE r.property_id IN (${placeholders})`;
    propIds.forEach(id => params.push(id));
  }
  sql += ' ORDER BY r.review_date DESC';
  const reviews = await getAll(sql, params);
  // Which of them the website shows now, for the houses that are on it.
  const houses = await getAll('SELECT id FROM properties WHERE public_booking AND booking_slug IS NOT NULL');
  const wanted = houses.map((h) => h.id).filter((id) => reviews.some((r) => r.property_id === id));
  const on = new Set((await Promise.all(wanted.map(publicReviews.onWebsite))).flat());
  const added = new Set((await getAll('SELECT DISTINCT review_id FROM maintenance_issues WHERE review_id IS NOT NULL')).map((r) => r.review_id));
  res.json(reviews.map((r) => ({ ...r, has_website: wanted.includes(r.property_id), on_website: on.has(r.id), in_todo: added.has(r.id) })));
});

/** Put a review on the website, or keep it off. */
router.put('/reviews/:id/website', async (req, res) => {
  const show = req.body && req.body.show;
  if (typeof show !== 'boolean') return res.status(400).json({ error: 'Choose to show it or not' });
  const review = await getOne('SELECT id, property_id, may_publish, comment FROM reviews WHERE id = $1', [Number(req.params.id) || 0]);
  if (!review) return res.status(404).json({ error: 'Review not found' });
  if (denyIfOutOfScope(req, res, review.property_id)) return;
  if (show && !review.may_publish) return res.status(409).json({ error: 'This guest did not agree to show it on the website' });
  if (show && !String(review.comment || '').trim()) return res.status(409).json({ error: 'This review has no words to show' });
  await run('UPDATE reviews SET website = $1 WHERE id = $2', [show ? 'show' : 'hide', review.id]);
  res.json({ id: review.id, show });
});

/** What direct guests wrote and nobody has read, and the page where they write it. */
router.get('/guest-reviews', async (req, res) => {
  const propIds = scopedPropertyIds(req);
  const pages = await getAll(
    `SELECT id AS property_id, name, booking_slug FROM properties
      WHERE public_booking AND booking_slug IS NOT NULL AND ($1::int[] IS NULL OR id = ANY($1::int[])) ORDER BY name`, [propIds]
  );
  res.json({
    waiting: await guestReviews.waiting(propIds),
    base_url: bookingBaseUrl(),
    pages: pages.map((p) => ({ property_id: p.property_id, name: p.name, path: `/book/${p.booking_slug}/thanks` })),
  });
});

router.post('/guest-reviews/:id', async (req, res) => {
  const action = req.body && req.body.action;
  if (!['publish', 'private', 'delete'].includes(action)) return res.status(400).json({ error: 'Choose what to do with it' });
  const review = await guestReviews.find(Number(req.params.id) || 0);
  if (!review) return res.status(404).json({ error: 'Somebody already dealt with this review' });
  if (denyIfOutOfScope(req, res, review.property_id)) return;
  if (action === 'publish' && !review.may_publish) return res.status(409).json({ error: 'This guest did not agree to show it on the website' });
  if (action === 'delete') await guestReviews.remove(review.id);
  else await guestReviews.accept(review.id, action === 'publish' ? 'show' : 'hide');
  res.json({ done: action });
});

router.post('/reviews', async (req, res) => {
  const { property_id, booking_id, platform, guest_name, rating, comment, review_date, response } = req.body;

  if (!property_id || !review_date) {
    return res.status(400).json({ error: 'property_id and review_date are required' });
  }
  if (denyIfOutOfScope(req, res, property_id)) return;

  const sentiment = analyzeSentiment(comment);

  const result = await run(
    `INSERT INTO reviews (property_id, booking_id, platform, guest_name, rating, comment, review_date, response, sentiment)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [property_id, booking_id || null, platform || '', guest_name || '', rating || null, comment || '', review_date, response || '', sentiment]
  );

  res.status(201).json({ id: result.rows[0].id, sentiment });
});

router.delete('/reviews/:id', async (req, res) => {
  const existing = await getOne('SELECT property_id FROM reviews WHERE id = $1', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Review not found' });
  if (denyIfOutOfScope(req, res, existing.property_id)) return;

  await run('DELETE FROM reviews WHERE id = $1', [req.params.id]);
  res.json({ deleted: true });
});

// --- Sync reviews from Apify (Airbnb + Booking.com) ---
router.post('/reviews/sync', async (req, res) => {
  try {
    const { syncReviewsForProperty } = require('../services/apify-reviews');
    const { property_id } = req.body;

    let properties;
    if (property_id) {
      const prop = await getOne('SELECT * FROM properties WHERE id = $1', [property_id]);
      properties = prop ? [prop] : [];
    } else {
      properties = await getAll('SELECT * FROM properties');
    }

    if (!properties.length) return res.status(404).json({ error: 'No properties found' });

    const results = {};
    for (const p of properties) {
      if (!p.airbnb_url && !p.booking_url) {
        results[p.name] = { skipped: true, reason: 'No listing URLs configured' };
        continue;
      }
      try {
        const counts = await syncReviewsForProperty(p.id);
        results[p.name] = counts;
      } catch (err) {
        results[p.name] = { error: err.message };
      }
    }

    res.json({ results });
  } catch (err) {
    console.error('Review sync failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// --- Seasonality endpoint ---
router.get('/seasonality', async (req, res) => {
  try {
    const { from, to } = req.query;
    const propIds = scopedPropertyIds(req);
    let properties;
    if (propIds) {
      const pp = [];
      const pf = addPropertyFilter(propIds, 'id', pp);
      properties = await getAll(`SELECT * FROM properties WHERE 1=1${pf}`, pp);
    } else {
      properties = await getAll('SELECT * FROM properties');
    }

    let filters = '';
    const params = [];
    filters += addPropertyFilter(propIds, 'b.property_id', params);
    if (from) {
      filters += ` AND b.check_in >= $${params.length + 1}`;
      params.push(from);
    }
    if (to) {
      filters += ` AND b.check_in <= $${params.length + 1}`;
      params.push(to);
    }

    const bookings = await getAll(
      `SELECT b.*, p.name as property_name, p.base_price as property_base_price FROM bookings b
       JOIN properties p ON b.property_id = p.id
       WHERE b.status = 'confirmed' AND b.platform NOT IN ('Blocked channel', 'Blocked channel auto')${filters}
       ORDER BY b.check_in ASC`,
      params
    );

    // Vrbo bookings with no price in Smoobu stay at R0 (price unknown);
    // they were filled in at the R80 minimum-price floor.

    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

    // Group by calendar month across all years
    const monthlyData = {};
    for (let m = 1; m <= 12; m++) {
      monthlyData[m] = { month_num: m, month_name: monthNames[m - 1], total_revenue: 0, total_nights: 0, total_available: 0, booking_count: 0, total_lead_time: 0, years: new Set() };
    }

    // Count occupied nights per month
    const propCount = propIds ? propIds.length : properties.length;
    for (const b of bookings) {
      let d = new Date(b.check_in);
      const end = new Date(b.check_out);
      while (d < end) {
        const m = d.getMonth() + 1;
        const yr = d.getFullYear();
        monthlyData[m].total_nights += 1;
        monthlyData[m].years.add(yr);
        d.setDate(d.getDate() + 1);
      }
      const checkInMonth = new Date(b.check_in).getMonth() + 1;
      monthlyData[checkInMonth].total_revenue += b.total_price || 0;
      monthlyData[checkInMonth].booking_count += 1;
      monthlyData[checkInMonth].total_lead_time += b.lead_time_days || 0;
    }

    // Compute available nights per month using each month's own years
    for (let m = 1; m <= 12; m++) {
      const monthYears = monthlyData[m].years;
      let totalDays = 0;
      for (const y of monthYears) {
        totalDays += new Date(y, m, 0).getDate();
      }
      monthlyData[m].total_available = totalDays > 0 ? totalDays * propCount : 0;
    }

    // yearCount based on all years seen (for revenue averaging)
    const allYears = new Set();
    for (const md of Object.values(monthlyData)) {
      for (const y of md.years) allYears.add(y);
    }
    const yearCount = Math.max(allYears.size, 1);

    const monthly_avg_occupancy = [];
    for (let m = 1; m <= 12; m++) {
      const md = monthlyData[m];
      const avgOccupancy = md.total_available > 0 ? Math.round((md.total_nights / md.total_available) * 100) : 0;
      const avgRevenue = yearCount > 0 ? Math.round(md.total_revenue / yearCount) : 0;
      const totalNightsForAdr = md.booking_count > 0 ? md.total_nights : 1;
      const avgAdr = md.total_revenue > 0 ? Math.round(md.total_revenue / md.total_nights) : 0;
      monthly_avg_occupancy.push({
        month: m,
        month_num: m,
        month_name: monthNames[m - 1],
        avg_occupancy: avgOccupancy,
        avg_revenue: avgRevenue,
        avg_adr: avgAdr
      });
    }

    // Yearly comparison
    const yearlyMap = {};
    for (const b of bookings) {
      const d = new Date(b.check_in);
      const yr = d.getFullYear();
      const m = d.getMonth() + 1;
      const key = `${yr}-${m}`;
      if (!yearlyMap[key]) yearlyMap[key] = { year: yr, month: m, revenue: 0, nights: 0, bookings: 0 };
      yearlyMap[key].revenue += b.total_price || 0;
      yearlyMap[key].nights += b.length_of_stay || 1;
      yearlyMap[key].bookings += 1;
    }

    const yearlyGrouped = {};
    for (const entry of Object.values(yearlyMap)) {
      if (!yearlyGrouped[entry.year]) yearlyGrouped[entry.year] = { year: entry.year, months: [] };
      const [y, m] = [entry.year, entry.month];
      const daysInMonth = new Date(y, m, 0).getDate();
      const occupancy = daysInMonth > 0 ? Math.round((entry.nights / (daysInMonth * propCount)) * 100) : 0;
      const adr = entry.nights > 0 ? Math.round(entry.revenue / entry.nights) : 0;
      yearlyGrouped[entry.year].months.push({ month: m, revenue: entry.revenue, occupancy, adr });
    }
    const yearly_comparison = Object.values(yearlyGrouped).sort((a, b) => a.year - b.year);
    for (const yc of yearly_comparison) {
      yc.months.sort((a, b) => a.month - b.month);
    }

    // Peak and off-peak months
    const sorted = [...monthly_avg_occupancy].sort((a, b) => b.avg_occupancy - a.avg_occupancy);
    const peak_months = sorted.slice(0, 3);
    const off_peak_months = sorted.slice(-3).reverse();

    // Annual average occupancy
    const totalOcc = monthly_avg_occupancy.reduce((sum, m) => sum + m.avg_occupancy, 0);
    const annual_avg_occupancy = Math.round(totalOcc / 12);

    // Booking window by season
    const peakMonthNums = new Set(peak_months.map(p => p.month_num));
    const offPeakMonthNums = new Set(off_peak_months.map(p => p.month_num));
    let peakLeadTotal = 0, peakLeadCount = 0, offPeakLeadTotal = 0, offPeakLeadCount = 0;
    for (const b of bookings) {
      const m = new Date(b.check_in).getMonth() + 1;
      if (peakMonthNums.has(m)) {
        peakLeadTotal += b.lead_time_days || 0;
        peakLeadCount += 1;
      }
      if (offPeakMonthNums.has(m)) {
        offPeakLeadTotal += b.lead_time_days || 0;
        offPeakLeadCount += 1;
      }
    }

    res.json({
      monthly: monthly_avg_occupancy,
      monthly_avg_occupancy,
      yearly_comparison,
      peak_months,
      off_peak_months,
      annual_avg_occupancy,
      booking_window: {
        peak_lead_time: peakLeadCount > 0 ? Math.round(peakLeadTotal / peakLeadCount) : 0,
        offpeak_lead_time: offPeakLeadCount > 0 ? Math.round(offPeakLeadTotal / offPeakLeadCount) : 0
      },
      booking_window_by_season: {
        peak: peakLeadCount > 0 ? Math.round(peakLeadTotal / peakLeadCount) : 0,
        off_peak: offPeakLeadCount > 0 ? Math.round(offPeakLeadTotal / offPeakLeadCount) : 0
      }
    });
  } catch (err) {
    console.error('Seasonality error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// --- Competitors CRUD ---
router.get('/competitors', async (req, res) => {
  const propIds = scopedPropertyIds(req);
  let sql = `SELECT c.*, p.name as property_name FROM competitors c JOIN properties p ON c.property_id = p.id`;
  const params = [];
  if (propIds) {
    const placeholders = propIds.map((_, i) => `$${params.length + i + 1}`).join(',');
    sql += ` WHERE c.property_id IN (${placeholders})`;
    propIds.forEach(id => params.push(id));
  }
  sql += ' ORDER BY c.id DESC';
  const competitors = await getAll(sql, params);
  res.json(competitors);
});

router.post('/competitors', async (req, res) => {
  const { property_id, name, platform, listing_url, listing_id, bedrooms, location, avg_nightly_rate, estimated_occupancy, review_score } = req.body;
  if (!property_id || !name) {
    return res.status(400).json({ error: 'property_id and name are required' });
  }
  if (denyIfOutOfScope(req, res, property_id)) return;
  const result = await run(
    `INSERT INTO competitors (property_id, name, platform, listing_url, listing_id, bedrooms, location, avg_nightly_rate, estimated_occupancy, review_score, last_updated)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW()) RETURNING id`,
    [property_id, name, platform || '', listing_url || '', listing_id || '', bedrooms || 0, location || '', avg_nightly_rate || 0, estimated_occupancy || 0, review_score || 0]
  );
  res.status(201).json({ id: result.rows[0].id });
});

router.put('/competitors/:id', async (req, res) => {
  const { name, platform, listing_url, listing_id, bedrooms, location, avg_nightly_rate, estimated_occupancy, review_score, property_id } = req.body;
  const existing = await getOne('SELECT property_id FROM competitors WHERE id = $1', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Competitor not found' });
  if (denyIfOutOfScope(req, res, existing.property_id)) return;
  if (property_id !== undefined && property_id !== null && denyIfOutOfScope(req, res, property_id)) return;
  await run(
    `UPDATE competitors SET name = $1, platform = $2, listing_url = $3, listing_id = $4, bedrooms = $5, location = $6, avg_nightly_rate = $7, estimated_occupancy = $8, review_score = $9, property_id = COALESCE($10, property_id), last_updated = NOW()
     WHERE id = $11`,
    [name, platform || '', listing_url || '', listing_id || '', bedrooms || 0, location || '', avg_nightly_rate || 0, estimated_occupancy || 0, review_score || 0, property_id || null, req.params.id]
  );
  res.json({ updated: true });
});

router.delete('/competitors/:id', async (req, res) => {
  const existing = await getOne('SELECT property_id FROM competitors WHERE id = $1', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Competitor not found' });
  if (denyIfOutOfScope(req, res, existing.property_id)) return;

  await run('DELETE FROM competitors WHERE id = $1', [req.params.id]);
  res.json({ deleted: true });
});

// --- Market Position ---
router.get('/market-position', async (req, res) => {
  const mpPropIds = scopedPropertyIds(req);
  let properties;
  if (mpPropIds) {
    const pp = [];
    const pf = addPropertyFilter(mpPropIds, 'id', pp);
    properties = await getAll(`SELECT * FROM properties WHERE 1=1${pf}`, pp);
  } else {
    properties = await getAll('SELECT * FROM properties');
  }
  const result = [];

  for (const p of properties) {
    // My ADR - from confirmed bookings
    const myStats = await getOne(
      `SELECT AVG(price_per_night) as avg_adr FROM bookings WHERE property_id = $1 AND status = 'confirmed' AND price_per_night > 0`,
      [p.id]
    );
    const myReview = await getOne(
      `SELECT AVG(rating) as avg_rating FROM reviews WHERE property_id = $1 AND rating IS NOT NULL`,
      [p.id]
    );

    const competitors = await getAll(
      `SELECT avg_nightly_rate, review_score FROM competitors WHERE property_id = $1`,
      [p.id]
    );

    const myAdr = myStats?.avg_adr ? Math.round(myStats.avg_adr) : 0;
    const myReviewScore = myReview?.avg_rating ? Math.round(myReview.avg_rating * 10) / 10 : 0;

    let marketAvgAdr = 0;
    let marketAvgReview = 0;
    if (competitors.length > 0) {
      marketAvgAdr = Math.round(competitors.reduce((s, c) => s + (c.avg_nightly_rate || 0), 0) / competitors.length);
      const reviewComps = competitors.filter(c => c.review_score > 0);
      marketAvgReview = reviewComps.length > 0 ? Math.round(reviewComps.reduce((s, c) => s + c.review_score, 0) / reviewComps.length * 10) / 10 : 0;
    }

    const threshold = 0.05; // 5% tolerance for "at market"
    let posPrice = 'at';
    if (marketAvgAdr > 0) {
      if (myAdr > marketAvgAdr * (1 + threshold)) posPrice = 'above';
      else if (myAdr < marketAvgAdr * (1 - threshold)) posPrice = 'below';
    }
    let posReview = 'at';
    if (marketAvgReview > 0) {
      if (myReviewScore > marketAvgReview * (1 + threshold)) posReview = 'above';
      else if (myReviewScore < marketAvgReview * (1 - threshold)) posReview = 'below';
    }

    result.push({
      property_id: p.id,
      property_name: p.name,
      my_adr: myAdr,
      my_review_score: myReviewScore,
      market_avg_adr: marketAvgAdr,
      market_avg_review: marketAvgReview,
      position_price: posPrice,
      position_review: posReview,
      competitor_count: competitors.length
    });
  }

  res.json(result);
});

// --- Review HTML parsing ---
router.post('/reviews/parse-html', (req, res) => {
  try {
    const { html, platform, property_id } = req.body;
    if (!html) {
      return res.status(400).json({ error: 'html is required', reviews: [] });
    }

    const reviews = [];
    const p = (platform || '').toLowerCase();

    if (p.includes('airbnb')) {
      // Try to extract Airbnb-style reviews
      // Pattern: reviewer name followed by rating stars and review text
      const reviewBlocks = html.split(/<\/div>\s*<div/).filter(block =>
        block.includes('star') || block.includes('rating') || block.includes('review')
      );
      // Look for patterns with names and stars
      const nameRegex = /(?:by\s+|reviewer[:\s]+|<(?:span|h\d|strong)[^>]*>)([A-Z][a-z]+ ?[A-Z]?[a-z]*)/g;
      const ratingRegex = /(\d(?:\.\d)?)\s*(?:star|\/\s*5|out of 5)/gi;
      const commentRegex = /(?:review-text|comment)[^>]*>([^<]{10,})/gi;

      let nameMatch, ratingMatch, commentMatch;
      const names = [];
      const ratings = [];
      const comments = [];

      while ((nameMatch = nameRegex.exec(html)) !== null) names.push(nameMatch[1].trim());
      while ((ratingMatch = ratingRegex.exec(html)) !== null) ratings.push(parseFloat(ratingMatch[1]));
      while ((commentMatch = commentRegex.exec(html)) !== null) comments.push(commentMatch[1].trim());

      const count = Math.max(names.length, ratings.length, comments.length);
      for (let i = 0; i < count; i++) {
        reviews.push({
          guest_name: names[i] || 'Unknown',
          rating: ratings[i] || null,
          comment: comments[i] || '',
          review_date: new Date().toISOString().split('T')[0]
        });
      }
    } else if (p.includes('booking')) {
      // Booking.com patterns
      const scoreRegex = /(?:score|rating)[^>]*>(\d+(?:\.\d+)?)/gi;
      const commentRegex = /(?:review_pos|review_neg|review-text|comment)[^>]*>([^<]{10,})/gi;
      const nameRegex = /(?:reviewer-name|display-name)[^>]*>([^<]+)/gi;

      const names = [];
      const scores = [];
      const comments = [];

      let match;
      while ((match = scoreRegex.exec(html)) !== null) scores.push(parseFloat(match[1]));
      while ((match = commentRegex.exec(html)) !== null) comments.push(match[1].trim());
      while ((match = nameRegex.exec(html)) !== null) names.push(match[1].trim());

      const count = Math.max(names.length, scores.length, comments.length);
      for (let i = 0; i < count; i++) {
        // Booking.com uses 1-10 scale, convert to 1-5
        const rawScore = scores[i] || null;
        const rating = rawScore ? Math.round((rawScore / 2) * 10) / 10 : null;
        reviews.push({
          guest_name: names[i] || 'Unknown',
          rating,
          comment: comments[i] || '',
          review_date: new Date().toISOString().split('T')[0]
        });
      }
    } else {
      // Generic extraction attempt
      const ratingRegex = /(\d(?:\.\d)?)\s*(?:star|\/\s*5|out of 5|rating)/gi;
      const commentRegex = /(?:review|comment|text)[^>]*>([^<]{15,})/gi;

      const ratings = [];
      const comments = [];
      let match;
      while ((match = ratingRegex.exec(html)) !== null) ratings.push(parseFloat(match[1]));
      while ((match = commentRegex.exec(html)) !== null) comments.push(match[1].trim());

      const count = Math.max(ratings.length, comments.length);
      for (let i = 0; i < count; i++) {
        reviews.push({
          guest_name: 'Unknown',
          rating: ratings[i] || null,
          comment: comments[i] || '',
          review_date: new Date().toISOString().split('T')[0]
        });
      }
    }

    if (reviews.length === 0) {
      return res.json({ reviews: [], message: 'Could not extract reviews from the provided HTML. Try pasting the raw page source.' });
    }

    res.json({ reviews, message: `Extracted ${reviews.length} reviews (best-effort parsing).` });
  } catch (err) {
    console.error('Review parsing error:', err.message);
    res.json({ reviews: [], message: 'Parsing failed: ' + err.message });
  }
});

module.exports = router;

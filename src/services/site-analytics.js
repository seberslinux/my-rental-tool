/**
 * The website's visitor counter: what Google Analytics would tell us,
 * kept in our own database, with no cookies and nothing personal stored.
 *
 * ## Visitors without cookies
 * A visitor is a hash of their IP address and browser with a salt that
 * changes every day and is thrown away after two. Within a day the same
 * person counts once, and their visit can be matched to the booking they
 * make; after that nobody, us included, can tell who it was. The IP is
 * never stored.
 *
 * ## Where visitors came from
 * The ad or campaign link's utm_source first, then the click ids ads add
 * (gclid: Google Ads, fbclid: Facebook/Instagram), then the site that
 * linked here. A visit with no referrer is "Direct". Pages reached from
 * our own pages have no source of their own: the visit's first page has it.
 *
 * ## What kind of visitor
 * Three coarse facts are kept with each event: the device (phone, tablet
 * or computer, from the browser's name), the browser's first language, and
 * the country the IP address is registered in. The country comes from a
 * public-domain table shipped with the app (geo-whois-asn-country, CC0),
 * so the address is looked up here and never sent anywhere. It is the
 * country of the network's registration, which for a phone or a company
 * network can differ from where the person is.
 */

const crypto = require('crypto');
const fs = require('fs');
const { getOne, getAll, run } = require('../db/database');

const KINDS = ['pageview', 'book_click', 'whatsapp_click', 'email_click', 'search_dates', 'select_dates', 'begin_checkout'];

const BOTS = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch/i;

/** Referrer hosts, as the source they stand for. Matched on the end of the host. */
const SITES = [
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)facebook\.com$|(^|\.)fb\.com$|(^|\.)fb\.me$/, 'Facebook'],
  [/(^|\.)google\.[a-z.]+$/, 'Google'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)yahoo\.[a-z.]+$/, 'Yahoo'],
  [/(^|\.)airbnb\.[a-z.]+$/, 'Airbnb'],
  [/(^|\.)booking\.com$/, 'Booking.com'],
  [/(^|\.)whatsapp\.com$|^wa\.me$/, 'WhatsApp'],
  [/^t\.co$|(^|\.)twitter\.com$|(^|\.)x\.com$/, 'X'],
  [/(^|\.)linkedin\.com$|^lnkd\.in$/, 'LinkedIn'],
  [/(^|\.)pinterest\.[a-z.]+$/, 'Pinterest'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)youtube\.com$/, 'YouTube'],
  [/(^|\.)tripadvisor\.[a-z.]+$/, 'Tripadvisor'],
];

/** A utm_source as people write it ("ig", "fb", "insta"), named like the rest. */
const NAMES = { ig: 'Instagram', insta: 'Instagram', instagram: 'Instagram', fb: 'Facebook', facebook: 'Facebook', google: 'Google', email: 'Email', newsletter: 'Email', whatsapp: 'WhatsApp', wa: 'WhatsApp', qr: 'QR code' };

const clip = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
}

/** Our own addresses: the website and the booking pages. A link from them is not a source. */
function ownHosts() {
  return [process.env.WEBSITE_URL, process.env.PUBLIC_BASE_URL, process.env.APP_URL].map(hostOf).filter(Boolean);
}

/**
 * Where a page view came from: { source, medium, campaign }, or null when
 * it came from one of our own pages.
 */
function classify({ referrer, utm_source: us, utm_medium: um, utm_campaign: uc, gclid, fbclid } = {}) {
  const medium = clip(um, 60);
  const campaign = clip(uc, 100);
  if (clip(us, 60)) {
    const raw = clip(us, 60);
    return { source: NAMES[raw.toLowerCase()] || raw.charAt(0).toUpperCase() + raw.slice(1), medium, campaign };
  }
  if (gclid) return { source: 'Google', medium: 'paid', campaign };
  if (fbclid) {
    const host = hostOf(referrer) || '';
    return { source: /instagram/.test(host) ? 'Instagram' : 'Facebook', medium: medium || 'social', campaign };
  }
  const host = hostOf(referrer);
  if (!host) return { source: 'Direct', medium, campaign };
  if (ownHosts().includes(host)) return null;
  const hit = SITES.find(([re]) => re.test(host));
  return { source: hit ? hit[1] : host, medium, campaign };
}

const today = () => new Date().toISOString().slice(0, 10);

/** Today's salt, made on first use; salts older than yesterday are deleted. */
async function saltFor(day) {
  const row = await getOne(
    `INSERT INTO site_salts (day, salt) VALUES ($1, $2)
     ON CONFLICT (day) DO UPDATE SET day = EXCLUDED.day RETURNING salt`,
    [day, crypto.randomBytes(24).toString('hex')]
  );
  await run(`DELETE FROM site_salts WHERE day < $1::date - 1`, [day]);
  return row.salt;
}

async function visitorId(ip, ua, day = today()) {
  const salt = await saltFor(day);
  return crypto.createHash('sha256').update(`${salt}|${ip || ''}|${ua || ''}`).digest('hex').slice(0, 24);
}

const isBot = (ua) => !ua || BOTS.test(ua);

/** 'phone', 'tablet' or 'desktop', from the browser's name. */
function deviceOf(ua) {
  const s = String(ua || '');
  if (/ipad|tablet|kindle|silk|playbook/i.test(s) || (/android/i.test(s) && !/mobile/i.test(s))) return 'tablet';
  if (/mobi|iphone|ipod|android|windows phone/i.test(s)) return 'phone';
  return 'desktop';
}

/** The browser's first language as a short code ('en', 'de'), from Accept-Language. */
function languageOf(header) {
  const m = /^\s*([a-z]{2,3})(?:[-_][a-z0-9]+)*\s*(?:[,;]|$)/i.exec(String(header || ''));
  return m ? m[1].toLowerCase() : null;
}

let countries; // the reader, or false when the table could not be loaded
/** The two-letter country an IP address is registered in, or null. */
function countryOf(ip) {
  if (countries === undefined) {
    try {
      const { Reader } = require('mmdb-lib');
      countries = new Reader(fs.readFileSync(require.resolve('@ip-location-db/geo-whois-asn-country-mmdb/geo-whois-asn-country.mmdb')));
    } catch (err) {
      console.error('visitor countries unavailable:', err.message);
      countries = false;
    }
  }
  if (!countries || !ip) return null;
  try {
    const hit = countries.get(String(ip).replace(/^::ffff:/i, ''));
    const code = hit && hit.country_code;
    return /^[A-Z]{2}$/.test(code || '') ? code : null;
  } catch { return null; }
}

/**
 * Records one thing a visitor did. Returns false when it was not counted
 * (a bot, or not something we count).
 */
async function record({ kind, path, house, referrer, utm_source, utm_medium, utm_campaign, gclid, fbclid, ip, ua, lang }) {
  if (!KINDS.includes(kind) || isBot(ua)) return false;
  const day = today();
  const visitor = await visitorId(ip, ua, day);
  const src = kind === 'pageview' ? classify({ referrer, utm_source, utm_medium, utm_campaign, gclid, fbclid }) : null;
  await run(
    `INSERT INTO site_events (day, kind, path, house, visitor, source, medium, campaign, referrer_host, device, lang, country)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [day, kind, clip(path, 200), clip(house, 60), visitor, src && src.source, src && src.medium, src && src.campaign,
      src && src.source !== 'Direct' ? hostOf(referrer) : null, deviceOf(ua), languageOf(lang), countryOf(ip)]
  );
  return true;
}

/** Where today's visitor with this IP and browser first came from, or null. */
async function sourceOf(ip, ua) {
  if (isBot(ua)) return null;
  const visitor = await visitorId(ip, ua);
  const row = await getOne(
    `SELECT source FROM site_events WHERE visitor = $1 AND day = $2 AND source IS NOT NULL ORDER BY at LIMIT 1`,
    [visitor, today()]
  );
  return row ? row.source : null;
}

/**
 * The Website page: visitors, what they did, where they came from and
 * what that brought, for the days from..to (inclusive).
 */
async function report({ from, to }) {
  const range = [from, to];
  const totals = await getOne(
    `SELECT COUNT(DISTINCT visitor) FILTER (WHERE kind = 'pageview')::int AS visitors,
            COUNT(*) FILTER (WHERE kind = 'pageview')::int AS pageviews,
            COUNT(DISTINCT visitor) FILTER (WHERE kind IN ('book_click', 'search_dates'))::int AS book_clicks,
            COUNT(DISTINCT visitor) FILTER (WHERE kind = 'select_dates')::int AS picked_dates,
            COUNT(DISTINCT visitor) FILTER (WHERE kind = 'begin_checkout')::int AS started_payment,
            COUNT(DISTINCT visitor) FILTER (WHERE kind IN ('whatsapp_click', 'email_click'))::int AS enquiries
       FROM site_events WHERE day BETWEEN $1 AND $2`, range
  );
  const bookings = await getAll(
    `SELECT COALESCE(visit_source, 'Unknown') AS source, COUNT(*)::int AS n, COALESCE(SUM(amount_cents), 0)::bigint AS cents
       FROM payment_links
      WHERE source = 'website' AND paid_at IS NOT NULL AND paid_at::date BETWEEN $1 AND $2
      GROUP BY 1`, range
  );
  const days = await getAll(
    `SELECT to_char(d, 'YYYY-MM-DD') AS day, COALESCE(v.visitors, 0)::int AS visitors
       FROM generate_series($1::date, $2::date, '1 day') d
       LEFT JOIN (SELECT day, COUNT(DISTINCT visitor) AS visitors FROM site_events WHERE kind = 'pageview' AND day BETWEEN $1 AND $2 GROUP BY day) v
         ON v.day = d::date
      ORDER BY d`, range
  );
  // Each visitor once per day, under the source of their first page that day.
  const sources = await getAll(
    `WITH first AS (
       SELECT DISTINCT ON (visitor, day) visitor, day, source
         FROM site_events WHERE day BETWEEN $1 AND $2 AND source IS NOT NULL
        ORDER BY visitor, day, at
     )
     SELECT f.source, COUNT(*)::int AS visitors,
            COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM site_events e WHERE e.visitor = f.visitor AND e.day = f.day
                                           AND e.kind IN ('book_click', 'search_dates', 'select_dates')))::int AS book_clicks
       FROM first f GROUP BY f.source ORDER BY visitors DESC LIMIT 15`, range
  );
  const pages = await getAll(
    `SELECT path, COUNT(*)::int AS views, COUNT(DISTINCT visitor)::int AS visitors
       FROM site_events WHERE kind = 'pageview' AND day BETWEEN $1 AND $2
      GROUP BY path ORDER BY views DESC LIMIT 10`, range
  );
  const campaigns = await getAll(
    `SELECT c.source, c.campaign, COUNT(DISTINCT c.visitor)::int AS visitors,
            COUNT(DISTINCT c.visitor) FILTER (WHERE EXISTS (SELECT 1 FROM site_events e WHERE e.visitor = c.visitor AND e.day = c.day
                                                            AND e.kind IN ('book_click', 'search_dates', 'select_dates')))::int AS book_clicks
       FROM site_events c WHERE c.kind = 'pageview' AND c.campaign IS NOT NULL AND c.day BETWEEN $1 AND $2
      GROUP BY 1, 2 ORDER BY visitors DESC LIMIT 10`, range
  );

  // Each visitor once per day, under what their first page that day said.
  // A null key is a visit from before this was recorded, or a lookup that found nothing.
  const by = (column) => getAll(
    `WITH first AS (
       SELECT DISTINCT ON (visitor, day) visitor, day, ${column} AS key
         FROM site_events WHERE kind = 'pageview' AND day BETWEEN $1 AND $2
        ORDER BY visitor, day, at
     )
     SELECT f.key, COUNT(*)::int AS visitors,
            COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM site_events e WHERE e.visitor = f.visitor AND e.day = f.day
                                           AND e.kind IN ('book_click', 'search_dates', 'select_dates')))::int AS book_clicks
       FROM first f GROUP BY f.key ORDER BY visitors DESC, f.key NULLS LAST LIMIT 12`, range
  );
  const [devices, languages, visitorCountries] = [await by('device'), await by('lang'), await by('country')];

  const booked = new Map(bookings.map((b) => [b.source, b]));
  const bookingCount = bookings.reduce((s, b) => s + b.n, 0);
  return {
    from, to,
    totals: {
      ...totals,
      bookings: bookingCount,
      booked_value: bookings.reduce((s, b) => s + Number(b.cents), 0) / 100,
      conversion: totals.visitors ? Math.round((bookingCount / totals.visitors) * 1000) / 10 : null,
    },
    days,
    sources: sources.map((s) => ({ ...s, bookings: booked.has(s.source) ? booked.get(s.source).n : 0 })),
    // Bookings whose visit we could not match (an app on another network, or a link from an email).
    unmatched_bookings: booked.has('Unknown') ? booked.get('Unknown').n : 0,
    pages,
    campaigns,
    devices,
    languages,
    countries: visitorCountries,
  };
}

module.exports = { record, report, sourceOf, classify, visitorId, isBot, deviceOf, languageOf, countryOf, KINDS };

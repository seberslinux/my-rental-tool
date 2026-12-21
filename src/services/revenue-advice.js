/**
 * Claude's standing brief: what the next three days need, and how to
 * earn more from the months after them.
 *
 * One fixed prompt, run from a button. It is the same questions every
 * time, so there is nothing to type: is anything waiting to be done or
 * answered, are we booked enough against the competitors and against
 * the other house and last year, is a dip coming, which holidays are
 * ahead, and are the prices right.
 *
 * The app already holds every number the question needs: what is booked
 * and at what rate, what is still open and what it is priced at, what
 * the competitors on Airbnb have sold and what they ask, what was booked
 * in the same month last year, and which holidays are coming. Nobody
 * reads five pages to put those side by side every week. This puts them
 * in one prompt and asks for a short answer: what to do now, and what to
 * do about each month ahead.
 *
 * Claude gets figures and nothing else: no guest names, no contact
 * details, no messages. It has no tools and changes nothing. The advice
 * is text for the owner to read; any price change is still made by hand
 * on the Rates page.
 *
 * The numbers are assembled by `buildFacts`, which is pure, so what
 * Claude is told can be tested without a database or an API key.
 */

const { getAll, getOne, run } = require('../db/database');
const ai = require('./ai-assist');

/** The rest of this month and the four after it: far enough to still change a price. */
const MONTHS_AHEAD = 5;
/** "Soon" for what needs doing or answering. */
const SOON_DAYS = 3;
/** "Recently" for bookings coming in, ours and theirs. */
const PICKUP_DAYS = 14;

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`);
const addDays = (s, n) => ymd(new Date(utc(s).getTime() + n * 864e5));
const median = (xs) => {
  const a = xs.filter((x) => x != null).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
};
const pct = (part, whole) => (whole > 0 ? Math.round((100 * part) / whole) : null);
const live = (b) => !/^cancel/i.test(b.status || '');

/** The windows the advice is about: the rest of this month, then whole months. */
function monthWindows(today, count = MONTHS_AHEAD) {
  const t = utc(today);
  const out = [];
  for (let i = 0; i < count; i++) {
    const first = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + i, 1));
    const next = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + i + 1, 1));
    const from = i === 0 ? today : ymd(first);
    out.push({
      key: ymd(first).slice(0, 7),
      label: first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      from, to: ymd(next), // `to` is exclusive
      nights: Math.round((next - utc(from)) / 864e5),
    });
  }
  return out;
}

/** Nights of a stay that fall inside [from, to). */
function nightsWithin(checkIn, checkOut, from, to) {
  const a = Math.max(utc(checkIn).getTime(), utc(from).getTime());
  const b = Math.min(utc(checkOut).getTime(), utc(to).getTime());
  return Math.max(0, Math.round((b - a) / 864e5));
}

/**
 * Everything Claude is told, per property and per month.
 *
 * Prices are compared like with like: `airbnb_asking` is what a guest
 * pays per night on Airbnb, read from Airbnb the same way for our own
 * listing and for every competitor. `base_rate` is the rate held in
 * Smoobu before any channel's markup, and is there for context only.
 */
function buildFacts({
  properties = [], bookings = [], rates = [], blocks = [], listings = [],
  peerCalendar = [], peerNewlyTaken = [], peerPrices = [], autoPricing = [], holidays = [], today,
  nextDays = null,
}) {
  const windows = monthWindows(today);
  const pickupFrom = addDays(today, -PICKUP_DAYS);

  return {
    today,
    next_3_days: nextDays,
    months: windows.map((w) => ({ month: w.label, nights_left: w.nights })),
    holidays: holidays.map((h) => ({ name: h.name, where: h.label, from: h.start, to: h.end })),
    properties: properties.map((p) => {
      const mine = bookings.filter((b) => b.property_id === p.id && live(b));
      const myListings = listings.filter((l) => l.property_id === p.id);
      const own = myListings.find((l) => l.is_own);
      const bench = myListings.find((l) => l.is_benchmark);
      const others = myListings.filter((l) => !l.is_own);
      const auto = autoPricing.find((a) => a.property_id === p.id);

      return {
        name: p.name,
        currency: p.base_currency || 'ZAR',
        sleeps: p.max_guests || null,
        automatic_pricing: auto ? { mode: auto.mode, floor: auto.floor, ceiling: auto.ceiling } : 'off',
        benchmark: bench ? bench.name : null,
        competitors_watched: others.length,
        months: windows.map((w) => {
          let booked = 0, revenue = 0, recent = 0;
          for (const b of mine) {
            const n = nightsWithin(b.check_in, b.check_out, w.from, w.to);
            if (!n) continue;
            booked += n;
            revenue += n * (Number(b.price_per_night) || 0);
            if (String(b.created_at || '').slice(0, 10) >= pickupFrom) recent += n;
          }
          const blocked = new Set(blocks.filter((b) => b.property_id === p.id)
            .flatMap((b) => {
              const out = [];
              for (let d = b.date; d < (b.end_date || addDays(b.date, 1)); d = addDays(d, 1)) if (d >= w.from && d < w.to) out.push(d);
              return out;
            })).size;

          // The same month a year earlier, whole: was it ever a good month?
          const ly = { from: `${Number(w.key.slice(0, 4)) - 1}${w.key.slice(4)}-01` };
          const lyNext = utc(ly.from); lyNext.setUTCMonth(lyNext.getUTCMonth() + 1);
          ly.to = ymd(lyNext);
          let lyNights = 0, lyRevenue = 0;
          for (const b of mine) {
            const n = nightsWithin(b.check_in, b.check_out, ly.from, ly.to);
            lyNights += n; lyRevenue += n * (Number(b.price_per_night) || 0);
          }
          const lyDays = Math.round((utc(ly.to) - utc(ly.from)) / 864e5);

          const open = rates.filter((r) => r.property_id === p.id && r.date >= w.from && r.date < w.to && Number(r.available) === 1);
          const openPrices = open.map((r) => Number(r.price)).filter((x) => x > 0);

          const cal = (id) => peerCalendar.find((c) => c.listing_id === id && c.month === w.key);
          const taken = (id) => { const c = cal(id); return c ? pct(Number(c.taken), Number(c.nights)) : null; };
          const price = (id) => { const r = peerPrices.find((x) => x.listing_id === id && x.month === w.key); return r ? Math.round(Number(r.nightly)) : null; };
          const fresh = (id) => { const r = peerNewlyTaken.find((x) => x.listing_id === id && x.month === w.key); return r ? Number(r.nights) : 0; };
          const rivals = others.filter((l) => cal(l.id));

          return {
            month: w.label,
            nights_left: w.nights,
            booked_nights: booked,
            blocked_nights: blocked,
            open_nights: Math.max(0, w.nights - booked - blocked),
            occupancy_pct: pct(booked, w.nights - blocked),
            booked_revenue: Math.round(revenue),
            booked_average_nightly: booked ? Math.round(revenue / booked) : null,
            nights_booked_in_last_14_days: recent,
            same_month_last_year: lyNights
              ? { occupancy_pct: pct(lyNights, lyDays), average_nightly: Math.round(lyRevenue / lyNights) }
              : null,
            base_rate_open_nights: openPrices.length
              ? { average: Math.round(openPrices.reduce((a, b) => a + b, 0) / openPrices.length), lowest: Math.min(...openPrices), highest: Math.max(...openPrices) }
              : null,
            minimum_stay_open_nights: median(open.map((r) => Number(r.min_stay)).filter((x) => x > 0)),
            airbnb: {
              our_nights_taken_pct: own ? taken(own.id) : null,
              competitors_median_taken_pct: median(rivals.map((l) => taken(l.id))),
              competitors_fuller_than_us: own && taken(own.id) != null ? rivals.filter((l) => taken(l.id) > taken(own.id)).length : null,
              competitors_counted: rivals.length,
              benchmark_taken_pct: bench ? taken(bench.id) : null,
              our_asking_nightly: own ? price(own.id) : null,
              competitors_median_asking_nightly: median(others.map((l) => price(l.id))),
              competitors_asking_range: (() => {
                const xs = others.map((l) => price(l.id)).filter((x) => x != null);
                return xs.length ? { lowest: Math.min(...xs), highest: Math.max(...xs) } : null;
              })(),
              benchmark_asking_nightly: bench ? price(bench.id) : null,
              our_nights_newly_taken_last_14_days: own ? fresh(own.id) : null,
              competitors_median_nights_newly_taken_last_14_days: median(rivals.map((l) => fresh(l.id))),
            },
          };
        }),
      };
    }),
  };
}

/**
 * The next three days, from what Home already worked out: what needs
 * somebody, who arrives and leaves, and how many guest conversations are
 * waiting for an answer. No guest names: a row says which house and when.
 */
function nextDaysFrom(home, guestConversationsWaiting = null) {
  const soon = (x) => Number(x.sortAt) <= SOON_DAYS;
  const needs = ((home && home.needs) || []).filter(soon);
  const board = ((home && home.upcoming) || []).filter(soon);
  return {
    needs_doing: needs.map((n) => ({ what: n.title, detail: n.subtitle || null, in_days: Math.max(0, Number(n.sortAt) || 0), urgent: n.tone === 'red' || undefined })),
    arrivals_and_departures: board.map((b) => ({
      what: b.kind === 'in' ? 'arrival' : 'departure', house: b.property, date: b.date, time: b.time,
      nights: b.nights || undefined, guests: b.guests || undefined,
      cleaner: b.kind === 'out' ? (b.cleaner ? `${b.cleaner.name}, ${b.cleaner.status}` : 'nobody yet') : undefined,
    })),
    guest_conversations_waiting_for_a_reply: guestConversationsWaiting,
    money_at_risk: ((home && home.summary && home.summary.risks) || []).filter((r) => /^balance:/.test(r.key)).length || 0,
  };
}

/** The rows `buildFacts` needs, for the properties somebody may see. */
async function gather(propertyIds, today, nextDays = null) {
  const windows = monthWindows(today);
  const end = windows[windows.length - 1].to;
  const lastYear = `${Number(today.slice(0, 4)) - 1}${today.slice(4, 7)}-01`;
  const quiet = (p) => p.catch((err) => { console.error('Revenue advice: a lookup failed —', err.message); return []; });

  const [properties, bookings, rates, blocks, listings, peerCalendar, peerNewlyTaken, peerPrices, autoPricing] = await Promise.all([
    getAll('SELECT id, name, base_currency, max_guests FROM properties WHERE id = ANY($1) ORDER BY name', [propertyIds]),
    getAll(
      `SELECT property_id, check_in, check_out, status, price_per_night, created_at
         FROM bookings WHERE property_id = ANY($1) AND check_out > $2 AND check_in < $3`,
      [propertyIds, lastYear, end]
    ),
    quiet(getAll('SELECT property_id, date, price, min_stay, available FROM daily_rates WHERE property_id = ANY($1) AND date >= $2 AND date < $3', [propertyIds, today, end])),
    quiet(getAll('SELECT property_id, date, end_date FROM blocked_dates WHERE property_id = ANY($1) AND released_at IS NULL', [propertyIds])),
    quiet(getAll('SELECT id, name, property_id, is_own, is_benchmark FROM peer_listings WHERE active AND property_id = ANY($1)', [propertyIds])),
    quiet(getAll(
      `SELECT c.listing_id, to_char(c.date, 'YYYY-MM') AS month, COUNT(*)::int AS nights,
              COUNT(*) FILTER (WHERE NOT c.available)::int AS taken
         FROM peer_calendar c JOIN peer_listings l ON l.id = c.listing_id AND l.active AND l.property_id = ANY($1)
        WHERE c.date >= $2::date AND c.date < $3::date GROUP BY 1, 2`,
      [propertyIds, today, end]
    )),
    quiet(getAll(
      `SELECT c.listing_id, to_char(c.date, 'YYYY-MM') AS month, COUNT(DISTINCT c.date)::int AS nights
         FROM peer_calendar_changes c JOIN peer_listings l ON l.id = c.listing_id AND l.active AND l.property_id = ANY($1)
        WHERE NOT c.baseline AND NOT c.available AND c.seen_at >= $2::date - ${PICKUP_DAYS}
          AND c.date >= $2::date AND c.date < $3::date GROUP BY 1, 2`,
      [propertyIds, today, end]
    )),
    quiet(getAll(
      `SELECT q.listing_id, to_char(q.check_in, 'YYYY-MM') AS month, AVG(q.nightly) AS nightly
         FROM (SELECT DISTINCT ON (h.listing_id, h.check_in, h.kind) h.listing_id, h.check_in, h.nightly
                 FROM peer_price_history h JOIN peer_listings l ON l.id = h.listing_id AND l.active AND l.property_id = ANY($1)
                WHERE h.check_in >= $2::date AND h.check_in < $3::date
                ORDER BY h.listing_id, h.check_in, h.kind, h.quoted_at DESC) q
        GROUP BY 1, 2`,
      [propertyIds, today, end]
    )),
    quiet(getAll('SELECT property_id, mode, floor, ceiling FROM auto_pricing WHERE property_id = ANY($1)', [propertyIds])),
  ]);

  let holidays = [];
  try {
    const { getUpcomingHolidays } = require('./holidays-store');
    const { getUpcomingSchoolHolidays } = require('./school-holidays');
    const days = Math.round((utc(end) - utc(today)) / 864e5);
    const [publicDays, school] = await Promise.all([
      getUpcomingHolidays(today, { countries: ['ZA'], days }),
      getUpcomingSchoolHolidays(today, { days }),
    ]);
    holidays = [
      ...publicDays.map((h) => ({ start: h.date, end: h.date, name: h.name, label: h.country_name })),
      ...school.map((h) => ({ start: h.start, end: h.end, name: h.name, label: h.region })),
    ];
  } catch (err) {
    console.error('Revenue advice: holidays failed —', err.message);
  }

  return buildFacts({ properties, bookings, rates, blocks, listings, peerCalendar, peerNewlyTaken, peerPrices, autoPricing, holidays, today, nextDays });
}

const SYSTEM = `You write a standing brief for the owner of a few short-term holiday rentals. It answers the same questions every time: what needs doing in the next three days, and how to get more bookings and more money from the months ahead. The owner wants more bookings than the competitors get, is busy, and reads this on a phone. They set prices themselves; you change nothing.

You are given figures from the owner's own booking system and from Airbnb. Use only those figures. Where a figure is null or few competitors are counted, say the data is thin instead of guessing, and never invent a number.

How to read the figures:
- "next_3_days" is what the app already knows is waiting: "needs_doing" (a clean with nobody on it, a cleaner who has not answered, a house that will not be clean in time, a reported fault), arrivals and departures with the cleaner's status, how many guest conversations are waiting for a reply, and how many deposit balances are at risk. You cannot see the guest messages themselves, only the count.
- "occupancy_pct" and "open_nights" are the owner's own bookings across all channels. "airbnb" figures are read from Airbnb calendars, where a night blocked by the host also counts as taken, for the owner's listing and competitors alike.
- "our_asking_nightly" and the competitors' asking prices are what a guest pays per night on Airbnb, so they compare like with like. "base_rate_open_nights" is the owner's rate before a channel's markup and is lower than the Airbnb price by design; do not compare it with competitors' prices.
- "nights_newly_taken_last_14_days" shows whether bookings are coming in right now, for the owner and for competitors.
- "same_month_last_year" is the owner's own result a year earlier, when it exists.
- The first month listed is only the nights left in the current month.

Work through these questions, for each house and each month, before you write:
1. Next three days: is anything waiting to be done or answered?
2. Enough bookings? Compare each house with its competitors' median and its benchmark: fuller or emptier, and by how many points. The aim is to be fuller than they are.
3. House against house, when there is more than one: which is doing better, and what differs between them (occupancy, asking price against competitors, minimum stay, how fast nights are being taken). Say what the weaker one could copy.
4. Against the same month last year: ahead or behind, on occupancy and on the nightly rate.
5. A dip: a month clearly emptier than the months around it, than last year, or than the competitors, with few nights newly taken. Warn about it by name and say how many nights are open.
6. Holidays and school breaks: which fall in these months, whether the nights around them are still open, and whether they are priced above ordinary nights.
7. Prices: is each house priced right, too high or too low for each month? Judge from the asking price against the competitors' median and range together with who is filling:
   - competitors filling and this house not: the price or the minimum stay is the likely reason; say which, and give a price range to try, anchored on the competitors' median;
   - nobody filling yet: hold, and name the date to look again;
   - this house fuller than its competitors or selling fast: it may be underpriced; give a range to raise the open nights to.
   A lower price is a real suggestion only when competitors are selling at lower prices; say equally plainly when lowering would only give money away. Mention a shorter minimum stay or a last-minute discount when open nights are close.

Answer in this shape, in plain text:

## Next 3 days
Lines starting with "- ": what needs doing or answering, most urgent first, with the house and the day. Include guest conversations waiting when the count is above zero. If nothing is waiting, one line saying so.

## In short
Two or three sentences: are we getting enough bookings, more or fewer than the competitors, and where money is being left.

## Warnings
Lines starting with "- ": each dip, and each holiday period with open nights that are not priced up. Leave the section out when there is nothing to warn about.

## Do now
At most five lines starting with "- ". One action per line: the house, the dates or month, what to change and to what figure. Most valuable first.

## House against house
Two or three lines starting with "- " on what differs and what to copy. Leave the section out when there is one house.

## <Month Year>
One section per month given, with one line per house starting with "- ": occupancy against competitors and against last year, the holiday if any, and hold, lower or raise with the figure.

## What I could not tell
One or two lines starting with "- " on thin or missing data, only if it matters.

No preamble, no closing remarks, no tables. Write amounts with the currency sign and no decimals. Keep the whole answer under 450 words.`;

const scopeKey = (propertyIds) => [...propertyIds].sort((a, b) => a - b).join(',');

/** What Claude last said for these properties, if anything. */
async function stored(propertyIds) {
  const row = await getOne('SELECT advice, created_at FROM revenue_advice WHERE scope = $1', [scopeKey(propertyIds)]);
  return row ? { text: row.advice, at: row.created_at } : null;
}

/**
 * Run the brief now, and keep the answer until the next run.
 * `nextDays` comes from `nextDaysFrom`; without it the brief says so.
 */
async function advise({ propertyIds, nextDays = null, today = new Date().toISOString().slice(0, 10) }) {
  const facts = await gather(propertyIds, today, nextDays);
  if (!facts.properties.length) throw new ai.AiError(400, 'There is no property to advise on.');
  const prompt = `<figures>\n${JSON.stringify(facts, null, 1)}\n</figures>\n\nWrite the brief.`;
  // Five months of figures for several houses takes thought: high
  // effort, and longer than a guest reply is allowed to take.
  const text = await ai.ask({ system: SYSTEM, prompt, effort: 'high', timeout: 240_000 });
  await run(
    `INSERT INTO revenue_advice (scope, advice, question, facts, created_at) VALUES ($1, $2, '', $3, NOW())
     ON CONFLICT (scope) DO UPDATE SET advice = EXCLUDED.advice, question = '', facts = EXCLUDED.facts, created_at = NOW()`,
    [scopeKey(propertyIds), text, JSON.stringify(facts)]
  );
  return stored(propertyIds);
}

module.exports = { buildFacts, gather, advise, stored, monthWindows, nightsWithin, nextDaysFrom, SYSTEM };

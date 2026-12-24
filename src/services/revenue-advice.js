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
const comparable = require('../pricing/comparable');
const { cleaningFees } = require('./peer-cleaning');
const { nightsBooked } = require('./outlook');
const { isBlockedPlatform } = require('./analytics-calc');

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
const yearBefore = (s) => `${Number(s.slice(0, 4)) - 1}${s.slice(4)}`;
const live = (b) => !/^cancel/i.test(b.status || '');
/** Home warnings the owner does not act on, so the brief must not repeat them. */
const NOT_NEWS = /^unanswered:|^health:[^:]*:markup_short/;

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

const PRICE_BASIS = `last year: as booked by the same date; averages: priced nights only; asking prices: Airbnb, per night over ${comparable.DEFAULT_STAY_NIGHTS} nights, cleaning included; Smoobu rates: before markup and cleaning`;

/**
 * Airbnb quotes, each over its own number of nights, as one average per
 * listing and month on the comparable basis. A listing with a five-night
 * minimum is quoted with its cleaning fee spread over five nights, which
 * would make it look cheaper than one quoted over two.
 */
function comparablePrices(quotes, feeOf = () => null) {
  const groups = new Map();
  for (const q of quotes) {
    const c = comparable.fromQuote({ nightly: q.nightly, nights: q.nights, cleaning: feeOf(q.listing_id) });
    if (!c) continue;
    const key = `${q.listing_id}|${q.month}`;
    if (!groups.has(key)) groups.set(key, { listing_id: q.listing_id, month: q.month, all: [] });
    groups.get(key).all.push(c.comparable_gross_nightly);
  }
  return [...groups.values()].map(({ listing_id, month, all }) => ({ listing_id, month, nightly: Math.round(all.reduce((a, b) => a + b, 0) / all.length) }));
}

/**
 * Claude names a price to try as {{House|3500}} or {{House|3300-3500}},
 * always the Airbnb price. This writes it out with the rate to type into
 * Smoobu, so that sum is never Claude's. A house whose markup or cleaning
 * fee is not known gets the Airbnb price alone rather than a guess.
 */
function writePrices(text, houses) {
  return String(text).replace(/\{\{([^{}|]*)\|([^{}]*)\}\}/g, (_, name, amounts) => {
    const h = houses.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    const prices = amounts.replace(/(\d)[ ,\u00a0](?=\d{3}(?!\d))/g, '$1').match(/\d+/g);
    if (!prices) return amounts.trim();
    const sign = !h || h.currency === 'ZAR' ? 'R' : `${h.currency} `;
    const say = (list) => list.map((n) => `${sign}${Math.round(n).toLocaleString('en-US')}`).join(' to ');
    const asked = prices.slice(0, 2).map(Number);
    const airbnb = `${say(asked)} on Airbnb`;
    if (!h || !(h.markup > 0) || h.cleaning == null) return airbnb;
    const rates = asked.map((n) => Math.round(comparable.baseForComparable({ comparable: n, markupPercent: h.markup, cleaning: h.cleaning }) / 10) * 10);
    return `${airbnb} (${say(rates)} in Smoobu)`;
  });
}

/**
 * Everything Claude is told, per property and per month.
 *
 * Prices are compared like with like: the asking prices are what a guest
 * pays per night on Airbnb over a two-night stay, cleaning included, for
 * our own listing and for every competitor (src/pricing/comparable.js).
 * `smoobu_rate_open_nights` is the rate held in Smoobu, before markup and
 * cleaning, and is there for context only.
 */
function buildFacts({
  properties = [], bookings = [], rates = [], blocks = [], listings = [],
  peerCalendar = [], peerNewlyTaken = [], peerPrices = [], autoPricing = [], holidays = [], today,
  nextDays = null,
}) {
  const windows = monthWindows(today);
  const pickupFrom = addDays(today, -PICKUP_DAYS);
  const thisDayLastYear = yearBefore(today);

  return {
    today,
    price_basis: PRICE_BASIS,
    next_3_days: nextDays,
    months: windows.map((w) => ({ month: w.label, nights_left: w.nights })),
    holidays: holidays.map((h) => ({ name: h.name, where: h.label, from: h.start, to: h.end })),
    properties: properties.map((p) => {
      const mine = bookings.filter((b) => b.property_id === p.id && live(b) && !isBlockedPlatform(b.platform));
      // A house with no guests by this day last year has nothing to be compared with.
      const hasHistory = mine.some((b) => String(b.check_in).slice(0, 10) <= thisDayLastYear);
      const myListings = listings.filter((l) => l.property_id === p.id);
      const own = myListings.find((l) => l.is_own);
      const bench = myListings.find((l) => l.is_benchmark);
      const others = myListings.filter((l) => !l.is_own);
      const auto = autoPricing.find((a) => a.property_id === p.id);

      return {
        name: p.name,
        currency: p.base_currency || 'ZAR',
        sleeps: p.max_guests || null,
        automatic_pricing: auto ? { mode: auto.mode, lowest_smoobu_rate: auto.floor, highest_smoobu_rate: auto.ceiling } : 'off',
        benchmark: bench ? bench.name : null,
        competitors_watched: others.length,
        months: windows.map((w) => {
          // Smoobu holds no price for some bookings, mostly Vrbo. Their
          // nights are booked, but say nothing about the price paid.
          let booked = 0, revenue = 0, recent = 0, priced = 0;
          for (const b of mine) {
            const n = nightsWithin(b.check_in, b.check_out, w.from, w.to);
            if (!n) continue;
            booked += n;
            const rate = Number(b.price_per_night) || 0;
            if (rate > 0) { priced += n; revenue += n * rate; }
            if (String(b.created_at || '').slice(0, 10) >= pickupFrom) recent += n;
          }
          const blocked = new Set(blocks.filter((b) => b.property_id === p.id)
            // Dates closed in Smoobu arrive as bookings on a "blocked" channel.
            .concat(bookings.filter((b) => b.property_id === p.id && live(b) && isBlockedPlatform(b.platform)).map((b) => ({ date: b.check_in, end_date: b.check_out })))
            .flatMap((b) => {
              const out = [];
              for (let d = b.date; d < (b.end_date || addDays(b.date, 1)); d = addDays(d, 1)) if (d >= w.from && d < w.to) out.push(d);
              return out;
            })).size;

          // The same nights a year earlier, as things stood on this day last
          // year, by the rule Home uses (outlook.nightsBooked). A month still
          // ahead is always emptier than one that is over, so last year's
          // final figure would make every month look behind.
          const ly = { from: yearBefore(w.from), to: yearBefore(w.to) };
          const lyBooked = hasHistory ? nightsBooked(mine, ly.from, ly.to, thisDayLastYear) : null;
          let lyNights = 0, lyRevenue = 0;
          for (const b of mine) {
            if (b.created_at && String(b.created_at).slice(0, 10) > thisDayLastYear) continue;
            const n = nightsWithin(b.check_in, b.check_out, ly.from, ly.to);
            const rate = Number(b.price_per_night) || 0;
            if (rate > 0) { lyNights += n; lyRevenue += n * rate; }
          }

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
            booked_average_nightly: priced ? Math.round(revenue / priced) : null,
            booked_nights_without_a_price: booked - priced || undefined,
            nights_booked_in_last_14_days: recent,
            booked_by_this_day_last_year: hasHistory
              ? { booked_nights: lyBooked, occupancy_pct: pct(lyBooked, w.nights), average_nightly: lyNights ? Math.round(lyRevenue / lyNights) : null }
              : null,
            smoobu_rate_open_nights: openPrices.length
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
  const needs = ((home && home.needs) || []).filter((n) => soon(n) && !NOT_NEWS.test(n.key || ''));
  const board = ((home && home.upcoming) || []).filter(soon);
  return {
    needs_doing: needs.map((n) => ({ what: n.title, detail: n.subtitle || null, in_days: Math.max(0, Number(n.sortAt) || 0), urgent: n.tone === 'red' || undefined })),
    arrivals_and_departures: board.map((b) => ({
      what: b.kind === 'in' ? 'arrival' : 'departure', house: b.property, date: b.date, time: b.time,
      nights: b.nights || undefined, guests: b.guests || undefined,
      cleaner: b.kind === 'out' ? (b.cleaner ? b.cleaner.name : 'nobody yet') : undefined,
    })),
    guest_conversations_waiting_for_a_reply: guestConversationsWaiting,
    money_at_risk: ((home && home.summary && home.summary.risks) || []).filter((r) => /^balance:/.test(r.key)).length || 0,
  };
}

/** The rows `buildFacts` needs, for the properties somebody may see. */
async function gather(propertyIds, today, nextDays = null) {
  const windows = monthWindows(today);
  const end = windows[windows.length - 1].to;
  // Two years back: far enough to know whether the house had guests by
  // this day last year.
  const lastYear = addDays(yearBefore(today), -365);
  const quiet = (p) => p.catch((err) => { console.error('Revenue advice: a lookup failed —', err.message); return []; });

  const [properties, bookings, rates, blocks, listings, peerCalendar, peerNewlyTaken, quotes, autoPricing, fees] = await Promise.all([
    getAll('SELECT id, name, base_currency, max_guests FROM properties WHERE id = ANY($1) ORDER BY name', [propertyIds]),
    getAll(
      `SELECT property_id, check_in, check_out, status, platform, price_per_night, created_at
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
      `SELECT DISTINCT ON (h.listing_id, h.check_in, h.kind) h.listing_id, to_char(h.check_in, 'YYYY-MM') AS month, h.nightly, h.nights
         FROM peer_price_history h JOIN peer_listings l ON l.id = h.listing_id AND l.active AND l.property_id = ANY($1)
        WHERE h.check_in >= $2::date AND h.check_in < $3::date
        ORDER BY h.listing_id, h.check_in, h.kind, h.quoted_at DESC`,
      [propertyIds, today, end]
    )),
    quiet(getAll('SELECT property_id, mode, floor, ceiling FROM auto_pricing WHERE property_id = ANY($1)', [propertyIds])),
    cleaningFees(propertyIds).catch((err) => { console.error('Revenue advice: cleaning fees failed —', err.message); return { byListing: new Map(), average: new Map() }; }),
  ]);

  // The listing's own measured fee, else what its competitors charge.
  const houseOf = new Map(listings.map((l) => [l.id, l.property_id]));
  const feeOf = (id) => (fees.byListing.get(id) || {}).fee ?? (fees.average.get(houseOf.get(id)) || {}).average ?? null;
  const peerPrices = comparablePrices(quotes, feeOf);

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
- "next_3_days" is what the app already knows is waiting: "needs_doing" (a clean with nobody on it, a house that will not be clean in time, a reported fault), arrivals and departures with the cleaner's name, how many guest conversations are waiting for a reply, and how many deposit balances are at risk. You cannot see the guest messages themselves, only the count. Cleaners arrange things outside the app: never say one still has to answer or confirm.
- "occupancy_pct" and "open_nights" are the owner's own bookings across all channels. "airbnb" figures are read from Airbnb calendars, where a night blocked by the host also counts as taken, for the owner's listing and competitors alike.
- "our_asking_nightly" and the competitors' asking prices are what a guest pays per night on Airbnb over a two-night stay, cleaning included, so they compare like with like. Judge prices only from these.
- "smoobu_rate_open_nights" and the "smoobu_rate" limits are the rates the owner types into Smoobu, before markup and cleaning. They are lower than the Airbnb price by design: never compare them with an Airbnb price, and never quote them.
- "booked_average_nightly" and last year's "average_nightly" are what guests paid across all channels, over stays of any length. Compare them only with each other, never with an asking price. "booked_nights_without_a_price" are booked nights the app has no price for, usually Vrbo: they are left out of the average and missing from "booked_revenue", and are not a discount.
- "nights_newly_taken_last_14_days" shows whether bookings are coming in right now, for the owner and for competitors.
- "booked_by_this_day_last_year" is what the owner had booked for the same nights at this same date last year, so it compares fairly with "booked_nights" and "occupancy_pct" now. It is not how the month ended: never call it last year's result. A difference of two nights or less means about the same. A month further away is always emptier than a near one; call it behind only when this figure shows it.
- The first month listed is only the nights left in the current month.

Work through these questions, for each house and each month, before you write:
1. Next three days: is anything waiting to be done or answered?
2. Enough bookings? Compare each house with its competitors' median and its benchmark: fuller or emptier, and by how many points. The aim is to be fuller than they are.
3. House against house, when there is more than one: which is doing better, and what differs between them (occupancy, asking price against competitors, minimum stay, how fast nights are being taken). Say what the weaker one could copy.
4. Against this same date last year: ahead, level or behind, on occupancy and on the nightly rate.
5. A dip: a month clearly emptier than at this date last year or than the competitors, with few nights newly taken. Warn about it by name and say how many nights are open.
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
One section per month given, with one line per house starting with "- ": occupancy against competitors, nights booked against this date last year, the holiday if any, and hold, lower or raise with the figure.

## What I could not tell
One or two lines starting with "- " on thin or missing data, only if it matters.

Whenever you name a price to set, raise to, lower to or hold at, in any section, write the Airbnb price as {{House name|3500}}, or {{House name|3300-3500}} for a range, with the house's name exactly as given and plain digits. The app replaces it with the Airbnb price and the matching Smoobu rate, so add no currency sign, no "on Airbnb" and no Smoobu figure of your own. Write competitors' prices and other amounts normally, and say "on Airbnb" with an asking price.

No preamble, no closing remarks, no tables. Write amounts with the currency sign and no decimals. Keep the whole answer under 450 words.`;

const scopeKey = (propertyIds) => [...propertyIds].sort((a, b) => a - b).join(',');

/** What Claude last said for these properties, if anything. */
async function stored(propertyIds) {
  // Advice from before the figures had one stated basis is not shown: its
  // prices could be read as Smoobu rates.
  const row = await getOne("SELECT advice, created_at FROM revenue_advice WHERE scope = $1 AND facts->>'price_basis' = $2", [scopeKey(propertyIds), PRICE_BASIS]);
  return row ? { text: row.advice, at: row.created_at } : null;
}

/** What turning an Airbnb price into a Smoobu rate needs, per house. */
async function pricedHouses(propertyIds) {
  const rows = await getAll(
    `SELECT p.name, COALESCE(p.base_currency, 'ZAR') AS currency, p.guest_markup_airbnb, l.id AS listing_id
       FROM properties p LEFT JOIN peer_listings l ON l.property_id = p.id AND l.is_own AND l.active
      WHERE p.id = ANY($1)`,
    [propertyIds]
  );
  const fees = await cleaningFees(propertyIds);
  return rows.map((r) => ({
    name: r.name, currency: r.currency, markup: comparable.markupFor(r),
    cleaning: (fees.byListing.get(r.listing_id) || {}).fee ?? null,
  }));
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
  const answer = await ai.ask({ system: SYSTEM, prompt, effort: 'high', timeout: 240_000 });
  const text = writePrices(answer, await pricedHouses(propertyIds));
  await run(
    `INSERT INTO revenue_advice (scope, advice, question, facts, created_at) VALUES ($1, $2, '', $3, NOW())
     ON CONFLICT (scope) DO UPDATE SET advice = EXCLUDED.advice, question = '', facts = EXCLUDED.facts, created_at = NOW()`,
    [scopeKey(propertyIds), text, JSON.stringify(facts)]
  );
  return stored(propertyIds);
}

module.exports = { buildFacts, comparablePrices, writePrices, gather, advise, stored, monthWindows, nightsWithin, nextDaysFrom, SYSTEM };

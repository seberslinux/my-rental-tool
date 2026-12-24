/**
 * How the business is doing, and whether anything needs changing.
 *
 * Home answers three questions with this: are we ahead of or behind last
 * year, how do we stand against similar places, and is there something
 * worth changing. "Behind" is always measured against the same point last
 * year. A month three months out is supposed to be mostly empty, so its
 * occupancy on its own says nothing; how full it was at this date a year
 * ago does.
 *
 * Every figure and every suggestion is worked out here, by rules. Claude
 * only puts the comparison into a few sentences (see home-summary), and
 * without it the same sentences are written by `inWords`.
 *
 * The functions down to `load` are pure, so they are tested without a
 * database.
 */

const { getAll } = require('../db/database');
const { isBlockedPlatform } = require('./analytics-calc');
const { revenueInWindow } = require('./revenue');
const { FEE_COLUMNS } = require('./channel-fees');

/** How many months the comparison covers. */
const MONTHS = 3;
/** How far ahead to look for nights nobody can book. */
const GAP_DAYS = 60;
/** Never more than this on Home. A longer list is one nobody reads. */
const MAX_SUGGESTIONS = 3;
/** Points under similar places before it is worth a sentence. */
const BEHIND_POINTS = 10;

const ymd = (d) => (d instanceof Date ? d.toISOString() : String(d || '')).slice(0, 10);
const utc = (s) => new Date(`${ymd(s)}T00:00:00Z`);
const addDays = (s, n) => ymd(new Date(utc(s).getTime() + n * 864e5));
const yearBefore = (s) => `${Number(s.slice(0, 4)) - 1}${s.slice(4)}`;
const median = (xs) => {
  const a = xs.filter((x) => x != null).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
};
const SIGNS = { ZAR: 'R', EUR: '€', USD: '$', GBP: '£' };
const money = (n, currency = 'ZAR') =>
  `${SIGNS[currency] || `${currency} `}${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
const dayName = (s) => utc(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const listed = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const guestStay = (b) => b.status === 'confirmed' && !isBlockedPlatform(b.platform);

/**
 * The months to compare: this one while most of it is still ahead, then
 * the ones after it. In the second half of a month there is little left
 * to change about it.
 */
function months(today, count = MONTHS) {
  const t = utc(today);
  const start = t.getUTCDate() <= 15 ? 0 : 1;
  return Array.from({ length: count }, (_, i) => {
    const from = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + start + i, 1));
    const to = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + start + i + 1, 1));
    return {
      key: ymd(from).slice(0, 7),
      label: from.toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }),
      from: ymd(from), to: ymd(to), // `to` is exclusive
    };
  });
}

/**
 * Different nights booked in [from, to), as things stood on `asOf`.
 * Nights, not bookings, and each only once: a stay cancelled and booked
 * again must not count double.
 */
function nightsBooked(bookings, from, to, asOf = null) {
  const nights = new Set();
  for (const b of bookings) {
    if (!guestStay(b)) continue;
    // Without a booking date nobody can say, so it is given the benefit.
    if (asOf && b.created_at && ymd(b.created_at) > asOf) continue;
    const a = ymd(b.check_in) > from ? ymd(b.check_in) : from;
    const z = ymd(b.check_out) < to ? ymd(b.check_out) : to;
    for (let d = a; d < z; d = addDays(d, 1)) nights.add(`${b.property_id}:${d}`);
  }
  return nights.size;
}

/** A night or two either way is chance, not a trend. */
function verdict(now, before) {
  if (before == null) return null;
  const d = now - before;
  if (Math.abs(d) <= Math.max(2, Math.round(before * 0.1))) return 'same';
  return d > 0 ? 'ahead' : 'behind';
}

const compared = (now, before) => ({
  booked: now, last_year: before,
  difference: before == null ? null : Math.abs(now - before),
  verdict: verdict(now, before),
});

/**
 * Nights booked now against the same date last year, per house and
 * together. A house that had no guests by then has nothing to be
 * compared with, and is left out of the total on both sides.
 */
function againstLastYear({ properties, bookings, today }) {
  const windows = months(today);
  const then = yearBefore(today);
  const houses = properties.map((p) => {
    const mine = bookings.filter((b) => b.property_id === p.id);
    const known = mine.some((b) => guestStay(b) && ymd(b.check_in) <= then);
    return {
      id: p.id, name: p.name, has_history: known,
      months: windows.map((w) => ({
        month: w.label, key: w.key,
        ...compared(nightsBooked(mine, w.from, w.to),
          known ? nightsBooked(mine, yearBefore(w.from), yearBefore(w.to), then) : null),
      })),
    };
  });
  const old = houses.filter((h) => h.has_history);
  const sum = (hs, i, f) => hs.reduce((n, h) => n + h.months[i][f], 0);
  const total = windows.map((w, i) => ({
    month: w.label, key: w.key,
    ...(old.length ? compared(sum(old, i, 'booked'), sum(old, i, 'last_year')) : compared(sum(houses, i, 'booked'), null)),
  }));
  const all = (f) => total.reduce((n, m) => n + (m[f] || 0), 0);
  return { months: total, overall: compared(all('booked'), old.length ? all('last_year') : null), houses };
}

/**
 * Income this year so far against the same days last year: like for like
 * on any date. Null in January, when a handful of nights would swing it,
 * and when last year's bookings do not reach back to its start.
 */
function incomeSoFar({ bookings, today }) {
  if (today.slice(5, 7) === '01') return null;
  const start = `${today.slice(0, 4)}-01-01`;
  const first = bookings.filter(guestStay).map((b) => ymd(b.check_in)).sort()[0];
  if (!first || first > addDays(yearBefore(start), 31)) return null;
  const now = revenueInWindow(bookings, start, today, { net: true });
  const before = revenueInWindow(bookings, yearBefore(start), yearBefore(today), { net: true });
  if (!(before > 0)) return null;
  const pct = Math.round((100 * (now - before)) / before);
  return { this_year: Math.round(now), last_year: Math.round(before), change_pct: Math.abs(pct), direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'same' };
}

/**
 * One month's income against the same month last year: this month once
 * most of it is known, and the one before it until then. Null without a
 * last year to compare with.
 */
function monthOnMonth({ bookings, today }) {
  const t = utc(today);
  const back = t.getUTCDate() <= 15 ? 1 : 0;
  const from = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - back, 1));
  const to = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - back + 1, 1));
  const now = revenueInWindow(bookings, ymd(from), ymd(to), { net: true });
  const before = revenueInWindow(bookings, yearBefore(ymd(from)), yearBefore(ymd(to)), { net: true });
  if (!(before > 0)) return null;
  const pct = Math.round((100 * (now - before)) / before);
  return {
    label: from.toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }),
    change_pct: Math.abs(pct), direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'same',
  };
}

/** How full each month ended a year ago, over the houses that had guests then. */
function endedLastYear({ lastYear, bookings }) {
  const ids = new Set(lastYear.houses.filter((h) => h.has_history).map((h) => h.id));
  if (!ids.size) return new Map();
  const mine = bookings.filter((b) => ids.has(b.property_id));
  return new Map(lastYear.months.map((m) => {
    const [y, mo] = m.key.split('-').map(Number);
    const from = ymd(new Date(Date.UTC(y - 1, mo - 1, 1)));
    const to = ymd(new Date(Date.UTC(y - 1, mo, 1)));
    const nights = Math.round((utc(to) - utc(from)) / 864e5) * ids.size;
    return [m.key, Math.round((100 * nightsBooked(mine, from, to)) / nights)];
  }));
}

/** A stay this long is an arrangement, not something to expect again. */
const LONG_STAY = 28;

/**
 * The months ahead: what is booked, and what they are likely to end on.
 *
 * Expected is what is booked now plus what was booked after this same date
 * for the same month last year, house by house, and never more than the
 * nights still free. Tried on 2026 as it stood one to three months ahead,
 * that was about five nights a month out for the two houses together; last
 * year's own total was out by fourteen. Similar places are given beside it
 * and are not part of the sum: how full they end a month is not known.
 *
 * A house without guests a year ago is counted at what is booked.
 */
function monthsAhead({ properties, bookings, blocks = [], taken = [], today }) {
  const then = yearBefore(today);
  const stays = bookings.filter(guestStay);
  const similar = againstSimilar({ properties, taken, today });
  return months(today).map((w, i) => {
    const out = {
      month: w.key, nights: 0, booked_nights: 0, booked_nights_without_a_price: 0,
      booked_revenue: revenueInWindow(stays, w.from, w.to), booked_net: revenueInWindow(stays, w.from, w.to, { net: true }),
      late_last_year: 0, expected_nights: 0, expected_revenue: 0, expected_net: 0, has_history: false,
    };
    out.expected_revenue = out.booked_revenue;
    out.expected_net = out.booked_net;
    for (const p of properties) {
      const mine = stays.filter((b) => b.property_id === p.id);
      const booked = nightsBooked(mine, w.from, w.to);
      out.nights += Math.round((utc(w.to) - utc(w.from)) / 864e5);
      out.booked_nights += booked;
      out.booked_nights_without_a_price += nightsBooked(mine.filter((b) => !(b.converted_total_price > 0)), w.from, w.to);

      const busy = new Set();
      const fill = (from, to) => { for (let d = ymd(from); d < ymd(to); d = addDays(d, 1)) busy.add(d); };
      bookings.filter((b) => b.property_id === p.id && b.status === 'confirmed').forEach((b) => fill(b.check_in, b.check_out));
      blocks.filter((b) => b.property_id === p.id).forEach((b) => fill(b.date, b.end_date || addDays(ymd(b.date), 1)));
      let free = 0;
      for (let d = w.from < today ? today : w.from; d < w.to; d = addDays(d, 1)) if (!busy.has(d)) free += 1;

      const from = yearBefore(w.from);
      const to = yearBefore(w.to);
      out.has_history = out.has_history || mine.some((b) => ymd(b.check_in) <= then);
      const late = mine.filter((b) => b.created_at && ymd(b.created_at) > then
        && (utc(b.check_out) - utc(b.check_in)) / 864e5 < LONG_STAY);
      const more = Math.min(nightsBooked(late, from, to), free);
      out.late_last_year += more;
      // At the price late bookers paid, or this month's own where none is known.
      const priced = (bs) => bs.filter((b) => b.converted_total_price > 0);
      const [at, a, z] = nightsBooked(priced(late), from, to) ? [priced(late), from, to] : [priced(mine), w.from, w.to];
      const nights = nightsBooked(at, a, z);
      if (more && nights) {
        out.expected_revenue += (more * revenueInWindow(at, a, z)) / nights;
        out.expected_net += (more * revenueInWindow(at, a, z, { net: true })) / nights;
      }
    }
    out.expected_nights = out.booked_nights + out.late_last_year;
    delete out.late_last_year;
    for (const k of ['booked_revenue', 'booked_net', 'expected_revenue', 'expected_net']) out[k] = Math.round(out[k]);
    const both = similar.map((h) => h.months[i]).filter((m) => m.own_pct != null && m.similar_pct != null);
    const mean = (f) => (both.length ? Math.round(both.reduce((s, m) => s + m[f], 0) / both.length) : null);
    return { ...out, own_pct: mean('own_pct'), similar_pct: mean('similar_pct') };
  });
}

/** A house against its similar places. Under ten points is no difference. */
function besideOthers(own, others) {
  if (own == null || others == null) return null;
  return Math.abs(own - others) < BEHIND_POINTS ? 'same' : own > others ? 'ahead' : 'behind';
}

/** How full each house is on Airbnb beside the middle of its similar places. */
function againstSimilar({ properties, taken, today }) {
  return properties.map((p) => ({
    id: p.id, name: p.name,
    months: months(today).map((w) => {
      const rows = taken.filter((t) => t.property_id === p.id && t.month === w.key);
      const own = rows.find((r) => r.is_own);
      const others = rows.filter((r) => !r.is_own);
      return {
        month: w.label, key: w.key,
        own_pct: own ? own.pct : null,
        // Two places are not a market.
        similar_pct: others.length >= 3 ? median(others.map((r) => r.pct)) : null,
        places: others.length,
      };
    }),
  })).filter((h) => h.months.some((m) => m.own_pct != null && m.similar_pct != null));
}

/**
 * Open nights nobody can book: a gap between two stays that is shorter
 * than the minimum stay. A price change cannot sell these.
 */
function tooShortToBook({ properties, bookings, blocks = [], rates, today, days = GAP_DAYS }) {
  const out = [];
  for (const p of properties) {
    const busy = new Set();
    const fill = (from, to) => { for (let d = ymd(from); d < ymd(to); d = addDays(d, 1)) busy.add(d); };
    bookings.filter((b) => b.property_id === p.id && b.status === 'confirmed').forEach((b) => fill(b.check_in, b.check_out));
    blocks.filter((b) => b.property_id === p.id).forEach((b) => fill(b.date, b.end_date || addDays(ymd(b.date), 1)));
    const rate = new Map(rates.filter((r) => r.property_id === p.id).map((r) => [ymd(r.date), r]));
    const last = addDays(today, days);

    for (let d = addDays(today, 1); d <= last; d = addDays(d, 1)) {
      if (busy.has(d) || !busy.has(addDays(d, -1))) continue;
      let end = d;
      while (!busy.has(end) && end <= last) end = addDays(end, 1);
      if (!busy.has(end)) break; // open to the end of the window: not a gap
      const nights = [];
      for (let n = d; n < end; n = addDays(n, 1)) nights.push(n);
      const first = rate.get(d);
      const sellable = nights.every((n) => rate.has(n) && Number(rate.get(n).available) === 1 && Number(rate.get(n).price) > 0);
      if (sellable && Number(first.min_stay) > nights.length) {
        out.push({
          key: `short:${p.id}:${d}`, property_id: p.id, property: p.name, date: d, nights: nights.length,
          min_stay: Number(first.min_stay), price: Math.round(nights.reduce((s, n) => s + Number(rate.get(n).price), 0)),
        });
      }
      d = end;
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * What is worth changing, most certain first.
 *
 * A price is only questioned where it agrees with the comparison: asking
 * less for a month that is ahead of last year gives money away, and
 * asking more in one that is behind makes it worse.
 */
function worthChanging({ gaps = [], prices = [], lastYear, dismissed = new Set() }) {
  const out = [];
  const open = gaps.filter((g) => !dismissed.has(g.key));
  if (open.length) {
    const one = open.every((g) => g.nights === 1);
    const n = open.length;
    out.push({
      kind: 'short_stay', keys: open.map((g) => g.key),
      title: one
        ? (n === 1 ? "One single night can't be booked" : `${n} single nights can't be booked`)
        : (n === 1 ? "One short gap can't be booked" : `${n} short gaps can't be booked`),
      detail: `${listed(open.slice(0, 4).map((g) => `${dayName(g.date)} at ${g.property}`))}${n > 4 ? ` and ${n - 4} more` : ''}. The minimum stay there is longer than the gap.`,
      gaps: open,
    });
  }

  const standing = (id, week) => {
    const house = ((lastYear && lastYear.houses) || []).find((h) => h.id === id);
    const m = house && house.months.find((x) => x.key === week.slice(0, 7));
    return m ? m.verdict : null;
  };
  const ratio = (s) => Math.max(s.theirs / s.yours, s.yours / s.theirs);
  const fits = prices
    .filter((s) => s.week && s.theirs > 0 && s.yours > 0 && s.open >= 2)
    .filter((s) => !dismissed.has(`price:${s.property_id}:${s.week}`))
    .filter((s) => standing(s.property_id, s.week) !== (s.kind === 'price_down' ? 'ahead' : 'behind'))
    .sort((a, b) => ratio(b) - ratio(a));
  for (const kind of ['price_down', 'price_up']) {
    const s = fits.find((x) => x.kind === kind);
    if (!s) continue;
    out.push({
      kind, keys: [`price:${s.property_id}:${s.week}`], property_id: s.property_id, week: s.week,
      title: `Try a ${kind === 'price_down' ? 'lower' : 'higher'} price for the week of ${dayName(s.week)}`,
      detail: `${s.property}: guests pay ${money(s.yours, s.currency)} a night on Airbnb. Similar places sold at about ${money(s.theirs, s.currency)}. You have ${s.open} nights open that week.`,
    });
  }
  return out.slice(0, MAX_SUGGESTIONS);
}

/** The comparison as sentences, written by rule. */
function inWords({ lastYear, similar = [] }) {
  const o = lastYear.overall;
  // Ahead in all, with one month well behind, is not simply "ahead".
  const but = (v) => {
    const names = lastYear.months.filter((m) => m.verdict === v).map((m) => m.month);
    return names.length ? `, except in ${listed(names)}` : '';
  };
  const headline = o.verdict === 'ahead' ? `You are ahead of last year${but('behind')}.`
    : o.verdict === 'behind' ? `You are behind last year${but('ahead')}.`
      : o.verdict === 'same' ? 'You are level with last year.'
        : `${o.booked} nights are booked for the next three months.`;

  const paragraphs = [];
  if (o.verdict) {
    const moved = lastYear.months.filter((m) => m.verdict !== 'same');
    const level = lastYear.months.filter((m) => m.verdict === 'same').map((m) => m.month);
    paragraphs.push([
      moved.length ? `${listed(moved.map((m, i) => `${m.month} has ${m.booked}${i ? '' : ' nights booked'} against ${m.last_year}`))} at this time last year.` : '',
      level.length ? `${listed(level)} ${level.length === 1 ? 'is' : 'are'} about the same as at this time last year.` : '',
    ].filter(Boolean).join(' '));
  } else {
    paragraphs.push('There are no bookings from a year ago to compare with yet.');
  }
  const low = similar.flatMap((h) => h.months
    .filter((m) => m.own_pct != null && m.similar_pct != null && m.similar_pct - m.own_pct >= BEHIND_POINTS)
    .map((m) => ({ house: h.name, ...m })))
    .sort((a, b) => (b.similar_pct - b.own_pct) - (a.similar_pct - a.own_pct))[0];
  if (low) paragraphs.push(`${low.house} is emptier than similar places in ${low.month}: ${low.own_pct}% taken against ${low.similar_pct}%.`);
  else if (similar.length) paragraphs.push('You are about as full as similar places, or fuller.');
  return { headline, text: paragraphs.join('\n\n') };
}

/** The rows, for the properties somebody may see. */
async function load(propertyIds, today, since = `${Number(today.slice(0, 4)) - 1}-01-01`) {
  const quiet = (p) => p.catch((err) => { console.error('Outlook: a lookup failed —', err.message); return []; });
  const windows = months(today);
  const end = windows[windows.length - 1].to;

  const [properties, bookings, blocks, rates, taken, seen] = await Promise.all([
    getAll('SELECT id, name FROM properties WHERE id = ANY($1) ORDER BY name', [propertyIds]),
    getAll(
      `SELECT b.property_id, b.check_in, b.check_out, b.status, b.platform, b.created_at, b.total_price,
              b.price_per_night, b.length_of_stay, b.currency, b.commission, ${FEE_COLUMNS}
         FROM bookings b JOIN properties p ON p.id = b.property_id
        WHERE b.property_id = ANY($1) AND b.status = 'confirmed' AND b.check_out > $2`,
      [propertyIds, since]
    ),
    quiet(getAll('SELECT property_id, date, end_date FROM blocked_dates WHERE property_id = ANY($1) AND released_at IS NULL', [propertyIds])),
    quiet(getAll(
      'SELECT property_id, date, price, min_stay, available FROM daily_rates WHERE property_id = ANY($1) AND date >= $2 AND date <= $3',
      [propertyIds, today, addDays(today, GAP_DAYS)]
    )),
    quiet(getAll(
      `SELECT l.property_id, l.id, l.is_own, to_char(c.date, 'YYYY-MM') AS month,
              ROUND(100.0 * COUNT(*) FILTER (WHERE NOT c.available) / COUNT(*))::int AS pct
         FROM peer_calendar c JOIN peer_listings l ON l.id = c.listing_id AND l.active AND l.property_id = ANY($1)
        WHERE c.date >= $2::date AND c.date < $3::date GROUP BY 1, 2, 3, 4`,
      [propertyIds, today, end]
    )),
    quiet(getAll("SELECT key FROM dismissed_needs WHERE key LIKE 'short:%' OR key LIKE 'price:%'")),
  ]);
  return { properties, bookings, blocks, rates, taken, dismissed: new Set(seen.map((r) => r.key)) };
}

/** Everything Home says about how things are going. */
async function outlook(propertyIds, today = new Date().toISOString().slice(0, 10)) {
  const rows = await load(propertyIds, today);
  const { bulkConvert, getDisplayCurrency } = require('./exchange-rates');
  let income = null;
  try {
    await bulkConvert(rows.bookings, await getDisplayCurrency());
    income = incomeSoFar({ bookings: rows.bookings, today });
  } catch (err) { console.error('Outlook: income failed —', err.message); }

  let prices = [];
  try {
    const { bookingAnalysis } = require('./peer-analysis');
    prices = (await bookingAnalysis({ scope: propertyIds, today })).flatMap((p) =>
      p.suggestions.filter((s) => s.week).map((s) => ({ ...s, property_id: p.id, property: p.name, currency: p.currency })));
  } catch (err) { console.error('Outlook: competitor prices failed —', err.message); }

  const lastYear = againstLastYear({ ...rows, today });
  return {
    today, last_year: lastYear, income,
    similar: againstSimilar({ ...rows, today }),
    suggestions: worthChanging({ gaps: tooShortToBook({ ...rows, today }), prices, lastYear, dismissed: rows.dismissed }),
  };
}

/** The months ahead, for the houses somebody may see. */
async function expected(propertyIds, today = new Date().toISOString().slice(0, 10)) {
  const { bulkConvert, getDisplayCurrency } = require('./exchange-rates');
  const rows = await load(propertyIds, today);
  await bulkConvert(rows.bookings, await getDisplayCurrency());
  return monthsAhead({ ...rows, today });
}

/**
 * The Business page's figures: the comparison Home is written from, plus
 * what the year brings in and how the months ended last year.
 */
async function business(propertyIds, today = new Date().toISOString().slice(0, 10)) {
  const { bulkConvert, getDisplayCurrency } = require('./exchange-rates');
  const year = Number(today.slice(0, 4));
  // From the December before last: early January compares two Decembers.
  const rows = await load(propertyIds, today, `${year - 2}-12-01`);
  const currency = await getDisplayCurrency();
  await bulkConvert(rows.bookings, currency);

  const lastYear = againstLastYear({ ...rows, today });
  const ended = endedLastYear({ lastYear, bookings: rows.bookings });
  const [own, offer, unread] = await Promise.all([
    getAll(
      `SELECT DISTINCT ON (l.id) p.name AS property, ROUND(s.rating::numeric, 1)::float AS rating, s.reviews
         FROM peer_listing_snapshots s
         JOIN peer_listings l ON l.id = s.listing_id AND l.is_own AND l.active
         JOIN properties p ON p.id = l.property_id
        WHERE l.property_id = ANY($1) AND s.rating IS NOT NULL AND s.reviews > 0
        ORDER BY l.id, s.taken_at DESC`,
      [propertyIds]
    ).catch((err) => { console.error('Business: ratings failed —', err.message); return []; }),
    getAll('SELECT percent FROM return_offer WHERE id = 1').catch(() => []),
    getAll('SELECT count(*)::int AS n FROM guest_reviews WHERE property_id = ANY($1)', [propertyIds]).catch(() => []),
  ]);
  return {
    today, currency,
    kept_this_year: Math.round(revenueInWindow(rows.bookings, `${year}-01-01`, `${year + 1}-01-01`, { net: true })),
    income: incomeSoFar({ bookings: rows.bookings, today }),
    month: monthOnMonth({ bookings: rows.bookings, today }),
    last_year: lastYear.months.map((m) => ({ ...m, ended_pct: ended.has(m.key) ? ended.get(m.key) : null })),
    similar: againstSimilar({ ...rows, today }).map((h) => ({
      ...h, months: h.months.map((m) => ({ ...m, verdict: besideOthers(m.own_pct, m.similar_pct) })),
    })),
    // The house with the most reviews says the most.
    rating: own.sort((a, b) => b.reviews - a.reviews)[0] || null,
    offer_percent: offer[0] ? Number(offer[0].percent) : null,
    reviews_waiting: unread[0] ? unread[0].n : 0,
  };
}

module.exports = {
  outlook, business, expected, monthsAhead, monthOnMonth, endedLastYear, besideOthers, months, nightsBooked, verdict, againstLastYear, incomeSoFar, againstSimilar,
  tooShortToBook, worthChanging, inWords,
};

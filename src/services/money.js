/**
 * Money: what is coming in, and when.
 *
 * Smoobu never marks a channel booking paid, so for Airbnb, Booking.com
 * and VRBO the date money arrives is worked out from each channel's payout
 * rule: Airbnb releases it the day after check-in, Booking.com (Payments
 * by Booking.com) after check-out, VRBO the day after check-in. The rules
 * are settings, because a host can change their payout timing, and the
 * page says these dates are expected rather than seen in the bank. The
 * amount is the net payout: the gross less commission, bank charges and
 * VAT, worked out the same way as everywhere else in the app.
 *
 * Direct bookings are known exactly from their payment links: what was
 * paid and when, and a deposit's balance with its due date. That balance
 * is the one thing that can be overdue, because it is the one thing a
 * guest still has to do.
 */

const { getAll, getOne, run } = require('../db/database');
const { calcDeductions, isBlockedPlatform, normalizePlatform } = require('./analytics-calc');
const { BOOKING_FEE_SQL } = require('./channel-fees');
const { bulkConvert, getDisplayCurrency } = require('./exchange-rates');

const DAY = 86400000;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const round = (n) => Math.round(n * 100) / 100;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

const CHANNELS = ['Airbnb', 'Booking.com', 'VRBO'];
const DEFAULT_RULES = {
  Airbnb: { from: 'check_in', days: 1 },
  'Booking.com': { from: 'check_out', days: 7 },
  VRBO: { from: 'check_in', days: 1 },
};
const KEY = 'payout_rules';

async function rules() {
  const row = await getOne('SELECT value FROM app_settings WHERE key = $1', [KEY]);
  let saved = {};
  try { saved = row ? JSON.parse(row.value) : {}; } catch { saved = {}; }
  const out = {};
  for (const c of CHANNELS) out[c] = { ...DEFAULT_RULES[c], ...(saved[c] || {}) };
  return out;
}

async function saveRules(input) {
  const next = await rules();
  for (const c of CHANNELS) {
    const r = input && input[c];
    if (!r) continue;
    const days = Number(r.days);
    if (!['check_in', 'check_out'].includes(r.from) || !Number.isInteger(days) || days < 0 || days > 60) {
      throw fail(`${c}: choose check-in or check-out and 0 to 60 days`);
    }
    next[c] = { from: r.from, days };
  }
  await run(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [KEY, JSON.stringify(next)]
  );
  return next;
}

/** When a channel booking pays out, by the channel's rule. */
function payoutDate(b, rule) {
  const base = rule.from === 'check_out' ? b.check_out : b.check_in;
  return addDays(String(base).slice(0, 10), rule.days);
}

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

/**
 * Every payout, past and to come, for the properties given (null: all).
 * Each is { date, property_id, property, guest (first name), channel,
 * check_in, check_out, amount (net), status, booking_id, kind }, where
 * status is 'received', 'expected' or 'overdue' and kind says what the
 * money is: 'payout' from a channel, or a direct 'payment', 'deposit' or
 * 'balance'.
 */
async function payouts(propertyIds, { today, from, to }) {
  const { currency, items } = await stayItems(propertyIds, { today, stayFrom: addDays(from, -60), stayTo: addDays(to, 60) });
  return { currency, items: items.filter((p) => p.status === 'overdue' || (p.date >= from && p.date <= to)).sort((a, b) => a.date.localeCompare(b.date)) };
}

/**
 * The money of every confirmed stay overlapping stayFrom..stayTo: each
 * payment as `payouts` describes it, unfiltered by date, plus each stay
 * itself (keyed by booking id) for the bookings list.
 */
async function stayItems(propertyIds, { today, stayFrom, stayTo }) {
  const r = await rules();
  const bookings = await getAll(
    `SELECT b.id, b.smoobu_id, b.property_id, b.guest_name, b.check_in, b.check_out, b.platform, b.status,
            b.total_price, b.commission, b.currency, b.raw_payload->>'price-paid' AS price_paid,
            b.num_guests, b.children,
            p.name AS property_name,
            p.vat_rate AS property_vat_rate, p.commission_airbnb AS prop_commission_airbnb,
            p.commission_booking AS prop_commission_booking, p.commission_vrbo AS prop_commission_vrbo,
            p.bank_charge_airbnb, p.bank_charge_booking, p.bank_charge_vrbo, p.vat_airbnb, p.vat_booking, p.vat_vrbo,
            ${BOOKING_FEE_SQL}
       FROM bookings b JOIN properties p ON p.id = b.property_id
      WHERE b.status = 'confirmed' AND ($1::int[] IS NULL OR b.property_id = ANY($1::int[]))
        AND b.check_out >= $2 AND b.check_in <= $3`,
    [propertyIds, stayFrom, stayTo]
  );
  const currency = await getDisplayCurrency();
  await bulkConvert(bookings, currency);

  const links = await getAll(
    `SELECT l.smoobu_reservation_id, l.plan, l.amount_cents, l.deposit_cents, l.paid_at, l.balance_paid_at,
            to_char(l.balance_due, 'YYYY-MM-DD') AS balance_due
       FROM payment_links l
      WHERE l.status = 'booked' AND l.smoobu_reservation_id IS NOT NULL
        AND ($1::int[] IS NULL OR l.property_id = ANY($1::int[]))`,
    [propertyIds]
  );
  const linkFor = new Map(links.map((l) => [Number(l.smoobu_reservation_id), l]));
  const ymd = (t) => new Date(t).toISOString().slice(0, 10);

  const out = [];
  const stays = new Map();
  for (const b of bookings) {
    if (isBlockedPlatform(b.platform)) continue;
    const channel = normalizePlatform(b.platform);
    const base = {
      property_id: b.property_id, property: b.property_name, guest: firstName(b.guest_name), channel,
      check_in: String(b.check_in).slice(0, 10), check_out: String(b.check_out).slice(0, 10), booking_id: b.id,
    };
    const gross = b.converted_total_price || 0;
    stays.set(b.id, {
      ...base, smoobu_id: Number(b.smoobu_id), guest_name: b.guest_name || '', total: round(gross),
      guests: (Number(b.num_guests) || 0) + (Number(b.children) || 0) || null,
    });
    if (channel !== 'Direct') {
      const rule = r[channel] || r.Airbnb;
      const date = payoutDate(b, rule);
      out.push({ ...base, kind: 'payout', date, amount: round(gross - calcDeductions(b)), status: date <= today ? 'received' : 'expected' });
      continue;
    }
    const l = linkFor.get(Number(b.smoobu_id));
    if (!l) {
      // Paid some other way: Smoobu's own flag, else expected at check-in.
      const paid = b.price_paid === 'Yes';
      out.push({ ...base, kind: 'payment', date: base.check_in, amount: round(gross), status: paid || base.check_in <= today ? 'received' : 'expected' });
      continue;
    }
    if (l.plan !== 'deposit') {
      out.push({ ...base, kind: 'payment', date: ymd(l.paid_at), amount: round(l.amount_cents / 100), status: 'received' });
      continue;
    }
    out.push({ ...base, kind: 'deposit', date: ymd(l.paid_at), amount: round(l.deposit_cents / 100), status: 'received' });
    const balance = round((l.amount_cents - l.deposit_cents) / 100);
    if (l.balance_paid_at) out.push({ ...base, kind: 'balance', date: ymd(l.balance_paid_at), amount: balance, status: 'received' });
    else out.push({ ...base, kind: 'balance', date: l.balance_due, amount: balance, status: l.balance_due < today ? 'overdue' : 'expected' });
  }
  return { currency, items: out, stays };
}

const VIEWS = ['upcoming', 'past', 'due'];

/**
 * The bookings list: each stay with what it is worth, what has come in
 * and what is still to come.
 *
 * `upcoming` is every stay not yet over, soonest first; `past` the last
 * six months, latest first; `due` any stay with money still to come,
 * overdue first. For a channel booking "paid" means the channel's payout
 * has arrived, by its payout rule; for a direct one, the guest has paid.
 */
async function bookingsList(propertyIds, { today, view = 'upcoming' }) {
  if (!VIEWS.includes(view)) throw Object.assign(new Error(`view is one of ${VIEWS.join(', ')}`), { status: 400 });
  const window = {
    upcoming: [today, addDays(today, 400)],
    past: [addDays(today, -183), addDays(today, -1)],
    due: [addDays(today, -400), addDays(today, 400)],
  }[view];
  const { currency, items, stays } = await stayItems(propertyIds, { today, stayFrom: window[0], stayTo: window[1] });

  const byStay = new Map();
  for (const it of items) {
    if (!byStay.has(it.booking_id)) byStay.set(it.booking_id, []);
    byStay.get(it.booking_id).push(it);
  }

  const rows = [];
  for (const [id, stay] of stays) {
    const its = (byStay.get(id) || []).sort((a, b) => a.date.localeCompare(b.date));
    const sum = (xs) => round(xs.reduce((t, x) => t + x.amount, 0));
    const paid = sum(its.filter((x) => x.status === 'received'));
    const owed = its.filter((x) => x.status !== 'received');
    const due = sum(owed);
    const overdue = owed.some((x) => x.status === 'overdue');
    const next = owed[0] ? { date: owed[0].date, amount: owed[0].amount, kind: owed[0].kind, status: owed[0].status } : null;
    const nights = Math.round((Date.parse(stay.check_out) - Date.parse(stay.check_in)) / 86400000);
    const row = {
      booking_id: id, smoobu_id: stay.smoobu_id, property_id: stay.property_id, property: stay.property,
      guest: stay.guest_name, channel: stay.channel, check_in: stay.check_in, check_out: stay.check_out,
      nights, guests: stay.guests, total: stay.total, net: round(paid + due), paid, due, next,
      state: overdue ? 'overdue' : due === 0 ? 'paid' : paid > 0 ? 'part' : 'due',
    };
    const keep = view === 'upcoming' ? row.check_out >= today
      : view === 'past' ? row.check_out < today
        : due > 0;
    if (keep) rows.push(row);
  }

  if (view === 'upcoming') rows.sort((a, b) => a.check_in.localeCompare(b.check_in));
  else if (view === 'past') rows.sort((a, b) => b.check_out.localeCompare(a.check_out));
  else rows.sort((a, b) => (b.state === 'overdue') - (a.state === 'overdue') || a.next.date.localeCompare(b.next.date));

  const add = (k) => round(rows.reduce((t, r) => t + r[k], 0));
  return { currency, today, view, totals: { count: rows.length, total: add('total'), net: add('net'), paid: add('paid'), due: add('due') }, bookings: rows };
}

/**
 * The Money page: overdue and expected totals, the payouts to come, and
 * what came in each month.
 */
async function overview(propertyIds, today = new Date().toISOString().slice(0, 10)) {
  const monthStart = `${today.slice(0, 7)}-01`;
  const firstMonth = (() => { const d = new Date(`${monthStart}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 11); return d.toISOString().slice(0, 10); })();
  const { currency, items } = await payouts(propertyIds, { today, from: firstMonth, to: addDays(today, 90) });
  const sum = (list) => round(list.reduce((s, p) => s + p.amount, 0));
  const upcoming = items.filter((p) => p.status !== 'received');
  const within = (n) => upcoming.filter((p) => p.status === 'expected' && p.date <= addDays(today, n));

  // The month to look at: this one while most of it is ahead, then the next.
  const focusKey = Number(today.slice(8, 10)) <= 15 ? today.slice(0, 7) : addDays(`${today.slice(0, 7)}-28`, 4).slice(0, 7);
  const focus = { month: focusKey, Airbnb: 0, 'Booking.com': 0, VRBO: 0, Direct: 0, total: 0 };
  for (const p of items.filter((x) => x.date.slice(0, 7) === focusKey)) {
    focus[p.channel] = round((focus[p.channel] || 0) + p.amount);
    focus.total = round(focus.total + p.amount);
  }

  const months = new Map();
  for (const p of items.filter((x) => x.status === 'received')) {
    const m = p.date.slice(0, 7);
    if (!months.has(m)) months.set(m, { month: m, Airbnb: 0, 'Booking.com': 0, VRBO: 0, Direct: 0, total: 0 });
    const row = months.get(m);
    row[p.channel] = round((row[p.channel] || 0) + p.amount);
    row.total = round(row.total + p.amount);
  }
  return {
    currency, today, rules: await rules(),
    totals: {
      overdue: sum(upcoming.filter((p) => p.status === 'overdue')),
      next_7: sum(within(7)), next_14: sum(within(14)), next_30: sum(within(30)),
      this_month: sum(items.filter((p) => p.status === 'received' && p.date >= monthStart)),
    },
    upcoming,
    focus,
    months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)),
  };
}

module.exports = { overview, payouts, bookingsList, payoutDate, rules, saveRules, DEFAULT_RULES, CHANNELS };

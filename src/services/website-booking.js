/**
 * Booking on the website: a guest picks dates, sees the price and pays,
 * with nobody in between.
 *
 * It is a payment link the guest makes for themselves: the same quote,
 * the same Paystack checkout, the same Smoobu booking once paid. What a
 * guest can choose is narrower than what the owner can — the price is
 * always the quote's direct price (never sent by the browser), the stay
 * must meet Smoobu's minimum and the property's guest limit, it starts
 * tomorrow at the earliest, and the link lasts an hour.
 *
 * A property is on the website when an admin has switched it on and it
 * has a live Paystack account to be paid into. A test account will not
 * do: its checkout lets anyone press "Success" without paying, and that
 * would make a real booking in Smoobu.
 */

const { getOne, run } = require('../db/database');
const smoobu = require('./smoobu');
const links = require('./payment-links');
const { keyFor } = require('./payment-accounts');
const paystack = require('./paystack');
const liveKey = async (propertyId) => paystack.modeOf(await keyFor(propertyId)) === 'live';
const { getApiKeyForProperty } = require('./api-key-resolver');
const codes = require('./discount-codes');
const { HEARD_FROM } = require('./booking-extras');

const DAY = 86400000;
const HORIZON_DAYS = 365;
const MIN_LEAD_DAYS = 1;
const LINK_HOURS = 1;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const slugify = (name) => String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** The property behind a website address, if it takes bookings there. */
async function bySlug(slug) {
  if (!SLUG.test(String(slug || ''))) return null;
  const p = await getOne(
    `SELECT id, name, smoobu_id, max_guests, check_in_time, check_out_time, booking_slug, booking_terms, public_booking
       FROM properties WHERE booking_slug = $1`, [slug]
  );
  if (!p || !p.public_booking || !(await liveKey(p.id))) return null;
  return p;
}

/**
 * Which nights are free over the next year, for the calendar. Cached for
 * a few minutes: the page asks on every month it shows, and Smoobu is
 * asked again anyway before anything is paid.
 */
const cache = new Map();
async function availability(p) {
  const hit = cache.get(p.id);
  if (hit && hit.at > Date.now() - 5 * 60 * 1000) return hit.value;
  const from = addDays(today(), MIN_LEAD_DAYS);
  const to = addDays(today(), HORIZON_DAYS);
  const res = await smoobu.getRates(p.smoobu_id, from, to, await getApiKeyForProperty(p.id));
  const days = (res && res.data && res.data[p.smoobu_id]) || {};
  const open = [];
  const minStay = {};
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const v = days[d];
    if (v && Number(v.available) && Number(v.price) > 0) {
      open.push(d);
      if (Number(v.min_length_of_stay) > 1) minStay[d] = Number(v.min_length_of_stay);
    }
  }
  const value = { from, to, open, min_stay: minStay };
  cache.set(p.id, { at: Date.now(), value });
  return value;
}

function checkStay(p, { checkIn, checkOut, adults, children }) {
  if (!checkIn || checkIn < addDays(today(), MIN_LEAD_DAYS)) throw fail('The earliest check-in is tomorrow');
  if (checkOut > addDays(today(), HORIZON_DAYS + 1)) throw fail('Bookings open up to a year ahead');
  const a = Number(adults), c = Number(children || 0);
  if (!Number.isInteger(a) || a < 1 || !Number.isInteger(c) || c < 0) throw fail('Check the number of guests');
  if (p.max_guests && a + c > Number(p.max_guests)) throw fail(`${p.name} sleeps up to ${p.max_guests}`);
}

/**
 * The price of a stay as the guest sees it, or why it cannot be booked.
 * A returning guest's code comes off the website price; a code that
 * cannot be used leaves the price as it is and says why.
 */
async function price(p, { checkIn, checkOut, adults = 2, children = 0, code = null }) {
  checkStay(p, { checkIn, checkOut, adults, children });
  const q = await links.quote({ propertyId: p.id, checkIn, checkOut });
  const why = !q.available ? 'Those dates are not available'
    : q.below_min_stay ? `The minimum stay from that date is ${q.min_stay} nights` : null;
  const c = await codes.check(code);
  const off = c && c.id ? codes.amountOff(q.direct_total, c.percent) : 0;
  const total = q.direct_total - off;
  // A deposit, when the stay is far enough off: half now, the rest later.
  const terms = !why ? links.depositTerms(q.check_in, total) : null;
  return {
    bookable: !why, reason: why,
    check_in: q.check_in, check_out: q.check_out, nights: q.nights,
    total, airbnb_total: q.airbnb_total, discount_percent: q.discount_percent, currency: q.currency,
    long_stay: q.long_stay ? { percent: q.long_stay.percent, from_nights: q.long_stay.from_nights, kind: q.long_stay.kind } : null,
    before_code: off ? q.direct_total : null,
    code: c && c.id ? { code: c.code, percent: c.percent, amount: off, id: c.id } : null,
    code_error: c && c.error ? c.error : null,
    deposit: terms ? { amount: terms.deposit, balance: terms.balance, due: terms.due, percent: terms.percent } : null,
  };
}

/** What the guest's browser may see of a price: not the code's row id. */
const publicPrice = (q) => ({ ...q, code: q.code ? { code: q.code.code, percent: q.code.percent, amount: q.code.amount } : null });

/** The guest's booking: a payment link of their own, handed straight to Paystack. */
async function reserve(p, { checkIn, checkOut, adults = 2, children = 0, firstName, lastName, email, phone, agreed, plan = 'full', code = null, heardFrom = null, visitSource = null }, baseUrl) {
  if (p.booking_terms && !agreed) throw fail('Please accept the booking terms');
  const quoted = await price(p, { checkIn, checkOut, adults, children, code });
  if (!quoted.bookable) throw fail(quoted.reason, 409);
  // The guest was shown the discount; a code that stopped working since
  // must not quietly charge them the full price.
  if (quoted.code_error) throw fail(quoted.code_error, 409);
  if (plan === 'deposit' && !quoted.deposit) throw fail('This stay is too soon for a deposit: it is paid in full when booked');
  const link = await links.createLink({
    propertyId: p.id, checkIn, checkOut, adults: Number(adults), children: Number(children || 0),
    firstName, lastName, email, phone, amount: quoted.total, hours: LINK_HOURS, source: 'website',
    plan: plan === 'deposit' ? 'deposit' : 'full',
    discountCodeId: quoted.code ? quoted.code.id : null, discountCents: quoted.code ? quoted.code.amount * 100 : null,
    heardFrom: HEARD_FROM.includes(heardFrom) ? heardFrom : null,
    visitSource,
  });
  // Two checkouts with one code at the same moment: the first one made keeps it.
  if (quoted.code) {
    const max = (await getOne('SELECT max_uses FROM discount_codes WHERE id = $1', [quoted.code.id])).max_uses;
    if ((await codes.usesOf(quoted.code.id, link.id)) >= max) {
      await links.cancelLink(link.id).catch(() => {});
      throw fail('That discount code has already been used, so the usual price applies.', 409);
    }
  }
  try {
    return { checkout_url: await links.startPayment(link.token, baseUrl), token: link.token };
  } catch (err) {
    await links.cancelLink(link.id).catch(() => {});
    throw err;
  }
}

/** For the owner: each property's website settings. */
async function settings(propertyId) {
  const p = await getOne('SELECT id, name, public_booking, booking_slug, booking_terms, weekly_discount_percent, monthly_discount_percent FROM properties WHERE id = $1', [propertyId]);
  if (!p) return null;
  return { property_id: p.id, enabled: p.public_booking, slug: p.booking_slug || slugify(p.name), terms: p.booking_terms || '',
    weekly_discount: p.weekly_discount_percent, monthly_discount: p.monthly_discount_percent, paystack: await liveKey(p.id) };
}

/** A long-stay percentage as saved: 0 (none) to 60, or the value it had. */
function stayPercent(value, was) {
  if (value == null || value === '') return was;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 60) throw fail('A long-stay discount is 0 to 60%');
  return n;
}

async function saveSettings(propertyId, { enabled, slug, terms, weeklyDiscount, monthlyDiscount }) {
  const s = String(slug || '').trim().toLowerCase();
  if (!SLUG.test(s) || s.length > 40) throw fail('The address may use a–z, 0–9 and dashes, e.g. the-loft');
  const taken = await getOne('SELECT id FROM properties WHERE booking_slug = $1 AND id <> $2', [s, propertyId]);
  if (taken) throw fail('Another property already uses that address', 409);
  if (enabled && !(await liveKey(propertyId))) throw fail('The website needs this property\'s live Paystack key (a test key lets anyone book without paying)', 409);
  const was = await getOne('SELECT weekly_discount_percent AS w, monthly_discount_percent AS m FROM properties WHERE id = $1', [propertyId]);
  if (!was) throw fail('Property not found', 404);
  await run('UPDATE properties SET public_booking = $2, booking_slug = $3, booking_terms = $4, weekly_discount_percent = $5, monthly_discount_percent = $6 WHERE id = $1',
    [propertyId, Boolean(enabled), s, terms ? String(terms).slice(0, 4000) : null, stayPercent(weeklyDiscount, was.w), stayPercent(monthlyDiscount, was.m)]);
  cache.delete(propertyId);
  return settings(propertyId);
}

module.exports = { bySlug, availability, price, publicPrice, reserve, settings, saveSettings, slugify, MIN_LEAD_DAYS, HORIZON_DAYS };

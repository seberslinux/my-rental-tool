/**
 * Direct bookings paid through a link.
 *
 *   quote → link → guest pays on Paystack → Smoobu booking
 *
 * The owner picks a property, dates and guests; the quote is what the stay
 * costs on Airbnb (the Smoobu rates with the Airbnb markup, plus cleaning)
 * and a direct price 10% below it, which the owner may overwrite. The link
 * is sent to the guest, who pays the whole amount on Paystack. Once
 * Paystack confirms the payment the booking is created in Smoobu as a paid
 * direct booking, and from there reaches every channel's calendar.
 *
 * The dates are not held while the link is open: they are checked when the
 * link is made, again when the guest starts to pay, and once more before
 * the booking is created. A payment whose dates were taken in between is
 * kept as "paid, not booked" and the owner is told at once.
 *
 * Each property is paid into its own Paystack account; a property with
 * none can have links made, but they cannot be paid.
 *
 * Statuses: open → pending (checkout started) → booking → booked, or
 * paid_unbooked; open/pending → cancelled; past expires_at an open or
 * pending link reads as expired.
 *
 * A deposit (plan 'deposit'): the guest pays half now and the rest
 * BALANCE_DAYS_BEFORE days before check-in. It is offered only when
 * check-in is at least DEPOSIT_MIN_LEAD_DAYS away, so the balance is never
 * due days after booking. The deposit books the stay in Smoobu as it is
 * (total open, prepayment paid); the balance is a second Paystack payment
 * on the same link, which marks the Smoobu booking paid. Reminders with
 * the link go to the guest in the Smoobu conversation a week before, three
 * days before and on the day; the owner is told once it is overdue.
 * Nothing is cancelled on its own — that stays the owner's call.
 */

const crypto = require('crypto');
const { getAll, getOne, run } = require('../db/database');
const smoobu = require('./smoobu');
const paystack = require('./paystack');
const { keyFor } = require('./payment-accounts');
const { getApiKeyForProperty } = require('./api-key-resolver');

const comparable = require('../pricing/comparable');

const DEFAULT_DISCOUNT = 10;
const DEFAULT_HOURS = 48;
const DEPOSIT_PERCENT = 50;
const BALANCE_DAYS_BEFORE = 30;
const DEPOSIT_MIN_LEAD_DAYS = 40;
const DAY = 86400000;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const nightsBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const ymd = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const roundTo10 = (n) => Math.round(n / 10) * 10;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const todayYmd = () => new Date().toISOString().slice(0, 10);

/**
 * What a deposit on this stay would be, or null when the stay is too soon
 * for one. Whole rands; the balance is whatever the deposit leaves.
 */
function depositTerms(checkIn, total, today = todayYmd()) {
  if (!checkIn || checkIn < addDays(today, DEPOSIT_MIN_LEAD_DAYS)) return null;
  const deposit = Math.round(Number(total) * DEPOSIT_PERCENT / 100);
  if (!(deposit > 0) || deposit >= Number(total)) return null;
  return { percent: DEPOSIT_PERCENT, deposit, balance: Number(total) - deposit, due: addDays(checkIn, -BALANCE_DAYS_BEFORE) };
}

/** What the guest pays first: the deposit on a deposit, else the whole stay. */
const firstCharge = (l) => (l.plan === 'deposit' ? l.deposit_cents : l.amount_cents);
const balanceCents = (l) => (l.plan === 'deposit' ? l.amount_cents - l.deposit_cents : 0);

async function propertyFor(propertyId) {
  const p = await getOne(
    `SELECT id, name, smoobu_id, COALESCE(base_currency, 'ZAR') AS currency, COALESCE(guest_markup_airbnb, 0) AS airbnb_markup,
            COALESCE(weekly_discount_percent, 0) AS weekly_discount, COALESCE(monthly_discount_percent, 0) AS monthly_discount
       FROM properties WHERE id = $1`, [propertyId]
  );
  if (!p) throw fail('Property not found', 404);
  if (!p.smoobu_id) throw fail('This property is not linked to Smoobu');
  return p;
}

/** The cleaning fee our own Airbnb listing charges, as last measured; 0 if never. */
async function ownCleaning(propertyId) {
  const row = await getOne(
    `SELECT f.fee FROM peer_listings l
       JOIN peer_cleaning_fees f ON f.listing_id = l.id AND f.fee IS NOT NULL
      WHERE l.property_id = $1 AND l.is_own ORDER BY f.measured_at DESC LIMIT 1`, [propertyId]
  );
  return row ? Number(row.fee) : 0;
}

/** Each night of the stay as Smoobu has it: price, open or not, minimum stay. */
async function nightsInSmoobu(p, checkIn, checkOut) {
  const apiKey = await getApiKeyForProperty(p.id);
  const res = await smoobu.getRates(p.smoobu_id, checkIn, addDays(checkOut, -1), apiKey);
  const days = (res && res.data && res.data[p.smoobu_id]) || {};
  const out = [];
  for (let d = checkIn; d < checkOut; d = addDays(d, 1)) {
    const v = days[d];
    out.push({ date: d, price: v ? Number(v.price) || 0 : 0, available: Boolean(v && Number(v.available)), minStay: v ? Number(v.min_length_of_stay) || null : null });
  }
  return out;
}

const WEEK_NIGHTS = 7;
const MONTH_NIGHTS = 28;

/**
 * The long-stay discount for a stay of this length: Airbnb's weekly
 * discount from 7 nights and its monthly one from 28, whichever is the
 * longer the stay reaches. It comes off the nightly rates, never the
 * cleaning fee, exactly as Airbnb applies it, so the Airbnb figure a
 * guest is shown stays true and the direct price stays below it.
 */
function longStay(nights, { weekly = 0, monthly = 0 } = {}) {
  const w = Math.max(0, Math.min(60, Number(weekly) || 0)), m = Math.max(0, Math.min(60, Number(monthly) || 0));
  if (nights >= MONTH_NIGHTS && m > 0) return { percent: m, from_nights: MONTH_NIGHTS, kind: 'monthly' };
  if (nights >= WEEK_NIGHTS && w > 0) return { percent: w, from_nights: WEEK_NIGHTS, kind: 'weekly' };
  return null;
}

function checkDates(checkIn, checkOut) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn || '') || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut || '')) throw fail('Dates must be YYYY-MM-DD');
  const n = nightsBetween(checkIn, checkOut);
  if (n < 1) throw fail('Check-out must be after check-in');
  if (n > 60) throw fail('At most 60 nights');
  if (checkIn < new Date().toISOString().slice(0, 10)) throw fail('Check-in is in the past');
  return n;
}

/**
 * What the stay costs on Airbnb and the direct price below it, with what
 * stands in the way: nights already taken, or a stay shorter than Smoobu's
 * minimum (a warning only — a direct deal may allow it).
 */
async function quote({ propertyId, checkIn, checkOut, discountPercent = DEFAULT_DISCOUNT, withCleaning = true }) {
  const nights = checkDates(checkIn, checkOut);
  const p = await propertyFor(propertyId);
  const days = await nightsInSmoobu(p, checkIn, checkOut);
  const taken = days.filter((d) => !d.available).map((d) => d.date);
  const unpriced = days.filter((d) => d.available && !d.price).map((d) => d.date);
  const rates = days.reduce((a, d) => a + d.price, 0);
  // An extension is the same guests staying on: nobody cleans between,
  // so there is no second cleaning fee (withCleaning false).
  const cleaning = withCleaning ? await ownCleaning(p.id) : 0;
  // What the stay costs an Airbnb guest, from the one comparable-price
  // module: each night's rate with the markup (rounded up, as Airbnb
  // does), plus our cleaning fee.
  // Nights Smoobu has no price for are left out (the quote is then not
  // available anyway).
  const priced = days.filter((d) => d.price > 0).map((d) => d.price);
  const price = priced.length ? comparable.fromRates({ rates: priced, markupPercent: Number(p.airbnb_markup), cleaning }) : null;
  // A long stay is cheaper on Airbnb too: its discount comes off the
  // nightly part of the stay, and the direct price follows from there.
  const full = price ? comparable.stayTotal(price) : 0;
  const stay = price ? longStay(nights, { weekly: p.weekly_discount, monthly: p.monthly_discount }) : null;
  const stayOff = stay ? Math.round(Math.max(0, full - cleaning) * stay.percent / 100) : 0;
  const airbnb = price ? roundTo10(full - stayOff) : 0;
  const discount = Number.isFinite(Number(discountPercent)) ? Number(discountPercent) : DEFAULT_DISCOUNT;
  const minStay = days[0] ? days[0].minStay : null;
  return {
    payments_ready: Boolean(await keyFor(p.id)),
    property: { id: p.id, name: p.name }, currency: p.currency,
    check_in: checkIn, check_out: checkOut, nights,
    rates: Math.round(rates), rates_basis: comparable.BASE_RATE_BASIS, cleaning, airbnb_markup: Number(p.airbnb_markup),
    airbnb_price: price,
    airbnb_total: airbnb,
    long_stay: stay ? { ...stay, airbnb_amount: stayOff } : null,
    discount_percent: discount,
    direct_total: roundTo10(airbnb * (1 - discount / 100)),
    available: taken.length === 0 && unpriced.length === 0,
    taken, unpriced,
    min_stay: minStay,
    below_min_stay: Boolean(minStay && nights < minStay),
  };
}

const PUBLIC_FIELDS = `id, token, property_id, to_char(check_in, 'YYYY-MM-DD') AS check_in, to_char(check_out, 'YYYY-MM-DD') AS check_out,
  adults, children, first_name, last_name, email, phone, amount_cents, airbnb_cents, currency, note, status,
  expires_at, paystack_reference, paid_at, smoobu_reservation_id, error, created_at, source, extends_smoobu_id,
  plan, deposit_cents, to_char(balance_due, 'YYYY-MM-DD') AS balance_due, balance_reference, balance_paid_at, balance_reminded,
  discount_cents, (SELECT dc.code FROM discount_codes dc WHERE dc.id = discount_code_id) AS discount_code`;

/** An open or pending link past its expiry reads as expired. */
function shape(row) {
  if (!row) return null;
  const expired = ['open', 'pending'].includes(row.status) && new Date(row.expires_at) < new Date();
  const deposit = row.plan === 'deposit';
  return {
    ...row, status: expired ? 'expired' : row.status, amount: row.amount_cents / 100, airbnb: row.airbnb_cents == null ? null : row.airbnb_cents / 100,
    deposit: deposit ? row.deposit_cents / 100 : null,
    balance: deposit ? balanceCents(row) / 100 : null,
    balance_open: deposit && row.status === 'booked' && !row.balance_paid_at,
    code_discount: row.discount_cents == null ? null : row.discount_cents / 100,
  };
}

async function createLink({ propertyId, checkIn, checkOut, adults = 2, children = 0, firstName, lastName = '', email, phone = null, amount, note = null, hours = DEFAULT_HOURS, createdBy = null, source = 'owner', plan = 'full', discountCodeId = null, discountCents = null, heardFrom = null, visitSource = null, extendsSmoobuId = null }) {
  const q = await quote({ propertyId, checkIn, checkOut, withCleaning: !extendsSmoobuId });
  if (!q.available) throw fail(q.taken.length ? `Not available: ${q.taken.join(', ')}` : `No price in Smoobu for ${q.unpriced.join(', ')}`, 409);
  if (!firstName || !String(firstName).trim()) throw fail('The guest\'s first name is needed');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email || '')) throw fail('A valid email is needed: Paystack sends the receipt there');
  const total = Number(amount);
  if (!Number.isFinite(total) || total < 100) throw fail('The amount must be at least 100');
  const a = Number(adults), c = Number(children);
  if (!Number.isInteger(a) || a < 1 || a > 20 || !Number.isInteger(c) || c < 0 || c > 20) throw fail('Check the number of guests');
  const h = Math.min(Math.max(Number(hours) || DEFAULT_HOURS, 1), 24 * 14);
  if (!['full', 'deposit'].includes(plan)) throw fail('Choose to pay in full or a deposit');
  const terms = plan === 'deposit' ? depositTerms(checkIn, total) : null;
  if (plan === 'deposit' && !terms) throw fail(`A deposit is possible when check-in is at least ${DEPOSIT_MIN_LEAD_DAYS} days away`);
  const token = crypto.randomBytes(18).toString('base64url');
  const row = await getOne(
    `INSERT INTO payment_links (token, property_id, check_in, check_out, adults, children, first_name, last_name, email, phone,
                                amount_cents, airbnb_cents, currency, note, expires_at, created_by, source, plan, deposit_cents, balance_due,
                                discount_code_id, discount_cents, heard_from, visit_source, extends_smoobu_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW() + make_interval(hours => $15), $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
     RETURNING ${PUBLIC_FIELDS}`,
    [token, propertyId, checkIn, checkOut, a, c, String(firstName).trim(), String(lastName || '').trim(), String(email).trim(),
      phone ? String(phone).trim() : null, Math.round(total * 100), Math.round(q.airbnb_total * 100), q.currency,
      note ? String(note).slice(0, 500) : null, h, createdBy, source === 'website' ? 'website' : 'owner',
      plan, terms ? Math.round(terms.deposit * 100) : null, terms ? terms.due : null,
      discountCodeId, discountCodeId && discountCents ? Math.round(discountCents) : null, heardFrom || null, visitSource ? String(visitSource).slice(0, 60) : null, extendsSmoobuId || null]
  );
  return { ...shape(row), quote: q };
}

async function listLinks(propertyIds = null) {
  const rows = await getAll(
    `SELECT ${PUBLIC_FIELDS}, (SELECT name FROM properties p WHERE p.id = l.property_id) AS property_name
       FROM payment_links l WHERE ($1::int[] IS NULL OR property_id = ANY($1::int[]))
      ORDER BY created_at DESC LIMIT 200`, [propertyIds]
  );
  return rows.map(shape);
}

const byId = async (id) => shape(await getOne(`SELECT ${PUBLIC_FIELDS} FROM payment_links WHERE id = $1`, [id]));
const byToken = async (token) => shape(await getOne(`SELECT ${PUBLIC_FIELDS} FROM payment_links WHERE token = $1`, [token]));

async function cancelLink(id) {
  const row = await getOne(
    `UPDATE payment_links SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND status IN ('open', 'pending') RETURNING id`, [id]
  );
  if (!row) throw fail('Only a link not yet paid can be cancelled', 409);
  return byId(id);
}

/** What the guest's page shows: the stay and its price, nothing of anyone else's. */
async function publicView(token) {
  const l = await byToken(token);
  if (!l) return null;
  const p = await getOne('SELECT name FROM properties WHERE id = $1', [l.property_id]);
  return {
    status: l.status, property: p ? p.name : '', first_name: l.first_name,
    check_in: l.check_in, check_out: l.check_out, nights: nightsBetween(l.check_in, l.check_out),
    adults: l.adults, children: l.children, amount: l.amount, currency: l.currency, expires_at: l.expires_at,
    plan: l.plan, deposit: l.deposit, balance: l.balance, balance_due: l.balance_due,
    balance_paid: Boolean(l.balance_paid_at), balance_open: l.balance_open,
  };
}

/**
 * Send the guest to Paystack. The dates are checked again first. One
 * payment per link: a guest who comes back is sent to the same checkout.
 */
async function startPayment(token, baseUrl) {
  const l = await byToken(token);
  if (!l) throw fail('Link not found', 404);
  if (l.status === 'pending' && l.paystack_reference) {
    const row = await getOne('SELECT authorization_url FROM payment_links WHERE id = $1', [l.id]);
    if (row.authorization_url) return row.authorization_url;
  }
  if (l.status !== 'open') throw fail('This link can no longer be paid', 409);
  const p = await propertyFor(l.property_id);
  const key = await keyFor(p.id);
  if (!key) throw fail('Payments are not set up for this property yet', 503);
  const days = await nightsInSmoobu(p, l.check_in, l.check_out);
  if (days.some((d) => !d.available)) throw fail('These dates have just been booked by someone else', 409);
  const reference = `dl${l.id}-${crypto.randomBytes(6).toString('hex')}`;
  const checkout = await paystack.initialize(key, {
    email: l.email, amountCents: firstCharge(l), currency: l.currency, reference,
    callbackUrl: `${baseUrl}/pay/${encodeURIComponent(token)}/return`,
    metadata: { payment_link: l.id, property: p.name, check_in: l.check_in, check_out: l.check_out, payment: l.plan === 'deposit' ? 'deposit' : 'full' },
  });
  const row = await getOne(
    `UPDATE payment_links SET status = 'pending', paystack_reference = $2, authorization_url = $3, updated_at = NOW()
      WHERE id = $1 AND status = 'open' RETURNING id`, [l.id, reference, checkout.authorizationUrl]
  );
  if (!row) throw fail('This link can no longer be paid', 409);
  return checkout.authorizationUrl;
}

/**
 * Turn a confirmed payment into a Smoobu booking — once. Called from the
 * guest's return from Paystack and from Paystack's webhook, in either
 * order or both at once: Paystack is asked first, then one caller claims
 * the link and the other finds it claimed.
 */
async function settle(reference, { notifyImpl } = {}) {
  const notify = notifyImpl || require('./notify').notify;
  const l = shape(await getOne(`SELECT ${PUBLIC_FIELDS} FROM payment_links WHERE paystack_reference = $1`, [reference]));
  if (!l) return settleBalance(reference, notify);
  if (!['open', 'pending', 'expired'].includes(l.status)) return l;
  const paid = await paystack.verify(await keyFor(l.property_id), reference);
  if (paid.status !== 'success') return l;
  if (paid.amountCents !== firstCharge(l) || paid.currency !== l.currency) {
    await run(`UPDATE payment_links SET status = 'paid_unbooked', paid_at = NOW(), error = $2, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'pending')`,
      [l.id, `Paid ${paid.amountCents / 100} ${paid.currency}, expected ${firstCharge(l) / 100} ${l.currency}`]);
    await tell(notify, l, 'direct_booking_failed', 'Direct payment does not match', `The amount paid differs from the link. Check Paystack before confirming.`);
    return byId(l.id);
  }
  const claimed = await getOne(
    `UPDATE payment_links SET status = 'booking', paid_at = NOW(), updated_at = NOW() WHERE id = $1 AND status IN ('open', 'pending') RETURNING id`, [l.id]
  );
  if (!claimed) return byId(l.id);
  return book(l, notify);
}

async function book(l, notify) {
  const p = await propertyFor(l.property_id);
  try {
    const days = await nightsInSmoobu(p, l.check_in, l.check_out);
    const taken = days.filter((d) => !d.available).map((d) => d.date);
    if (taken.length) throw new Error(`Paid, but these nights were booked meanwhile: ${taken.join(', ')}`);
    const apiKey = await getApiKeyForProperty(p.id);
    const channelId = await smoobu.directChannelId(apiKey);
    const deposit = l.plan === 'deposit';
    const paidLine = deposit
      ? `Deposit ${rand(l.deposit, l.currency)} paid via Paystack, reference ${l.paystack_reference}. Balance ${rand(l.balance, l.currency)} due by ${l.balance_due}${guestUrl(l.token) ? `, pay link ${guestUrl(l.token)}` : ''}.`
      : `Paid in full via Paystack, reference ${l.paystack_reference}.`;
    const res = await smoobu.createReservation({
      apartmentId: p.smoobu_id, channelId, arrivalDate: l.check_in, departureDate: l.check_out,
      firstName: l.first_name, lastName: l.last_name, email: l.email, phone: l.phone || undefined,
      adults: l.adults, children: l.children, price: l.amount, prepayment: deposit ? l.deposit : null,
      notice: `${l.extends_smoobu_id ? `Extension of booking ${l.extends_smoobu_id}. ` : ''}${l.source === 'website' ? 'Booked on the website. ' : ''}${l.discount_code ? `Returning-guest code ${l.discount_code}: ${rand(l.code_discount, l.currency)} off. ` : ''}${paidLine}${l.note ? ` ${l.note}` : ''}`,
    }, apiKey);
    const id = res && (res.id || (res.reservation && res.reservation.id));
    await run(`UPDATE payment_links SET status = 'booked', smoobu_reservation_id = $2, error = NULL, updated_at = NOW() WHERE id = $1`, [l.id, id || null]);
    // Paid-for extra nights: join them to the stay they extend, so the
    // clean moves to the new last day. Required here, not at the top:
    // stay-extensions builds on this module.
    if (l.extends_smoobu_id && id) {
      await require('./stay-extensions').afterBooked({ parentSmoobuId: Number(l.extends_smoobu_id), extensionSmoobuId: Number(id), checkOut: l.check_out })
        .catch((e) => console.error('extension link:', e.message));
    }
    await tell(notify, l, 'direct_booking_paid', `Direct booking paid: ${p.name}`, deposit
      ? `${l.first_name} paid a ${rand(l.deposit, l.currency)} deposit for ${l.check_in} to ${l.check_out}. Booked in Smoobu; the balance of ${rand(l.balance, l.currency)} is due by ${l.balance_due}.`
      : `${l.first_name} paid ${money(l)} for ${l.check_in} to ${l.check_out}. Booked in Smoobu.`);
  } catch (err) {
    const why = (err.response && err.response.data && (err.response.data.detail || err.response.data.title)) || err.message;
    await run(`UPDATE payment_links SET status = 'paid_unbooked', error = $2, updated_at = NOW() WHERE id = $1`, [l.id, String(why).slice(0, 500)]);
    await tell(notify, l, 'direct_booking_failed', `Paid but not booked: ${p.name}`,
      `${l.first_name} paid ${money(l)} for ${l.check_in} to ${l.check_out}, but the booking could not be created: ${why}`);
  }
  return byId(l.id);
}

/** Try the Smoobu booking again for a payment that is in but did not book. */
async function retryBooking(id, { notifyImpl } = {}) {
  const notify = notifyImpl || require('./notify').notify;
  const claimed = await getOne(`UPDATE payment_links SET status = 'booking', updated_at = NOW() WHERE id = $1 AND status = 'paid_unbooked' RETURNING id`, [id]);
  if (!claimed) throw fail('Only a paid link that did not book can be retried', 409);
  return book(await byId(id), notify);
}

const rand = (amount, currency = 'ZAR') => `${currency === 'ZAR' ? 'R' : `${currency} `}${Math.round(amount).toLocaleString('en-ZA')}`;
const money = (l) => rand(l.amount, l.currency);
/** The guest's own page for a link, where the balance is paid too. */
const guestUrl = (token) => {
  const base = (process.env.PUBLIC_BASE_URL || process.env.APP_URL || '').replace(/\/$/, '');
  return base ? `${base}/pay/${encodeURIComponent(token)}` : null;
};

async function tell(notify, l, event, title, body) {
  try {
    await notify({ event, title, body, propertyId: l.property_id, link: '/direct' });
  } catch (err) {
    console.error('payment-links: notify failed:', err.message);
  }
}

/** The link a Paystack reference belongs to — its first payment or its balance — for the webhook to find the account. */
const byReference = async (reference) => getOne('SELECT id, property_id FROM payment_links WHERE paystack_reference = $1 OR balance_reference = $1', [reference]);

/**
 * Send the guest to Paystack for the balance of a deposit booking. As with
 * the first payment, a guest who comes back is sent to the same checkout.
 */
async function startBalance(token, baseUrl) {
  const l = await byToken(token);
  if (!l) throw fail('Link not found', 404);
  if (!l.balance_open) throw fail('There is no balance to pay on this booking', 409);
  const row = await getOne('SELECT balance_authorization_url FROM payment_links WHERE id = $1', [l.id]);
  if (l.balance_reference && row.balance_authorization_url) return row.balance_authorization_url;
  const key = await keyFor(l.property_id);
  if (!key) throw fail('Payments are not set up for this property yet', 503);
  const p = await propertyFor(l.property_id);
  const reference = `db${l.id}-${crypto.randomBytes(6).toString('hex')}`;
  const checkout = await paystack.initialize(key, {
    email: l.email, amountCents: balanceCents(l), currency: l.currency, reference,
    callbackUrl: `${baseUrl}/pay/${encodeURIComponent(token)}/return`,
    metadata: { payment_link: l.id, property: p.name, check_in: l.check_in, check_out: l.check_out, payment: 'balance' },
  });
  const claimed = await getOne(
    `UPDATE payment_links SET balance_reference = $2, balance_authorization_url = $3, updated_at = NOW()
      WHERE id = $1 AND balance_reference IS NULL AND balance_paid_at IS NULL RETURNING id`, [l.id, reference, checkout.authorizationUrl]
  );
  if (claimed) return checkout.authorizationUrl;
  // Somebody started it a moment ago: use theirs.
  const again = await getOne('SELECT balance_authorization_url FROM payment_links WHERE id = $1', [l.id]);
  if (again && again.balance_authorization_url) return again.balance_authorization_url;
  throw fail('There is no balance to pay on this booking', 409);
}

/** A confirmed balance payment: recorded once, then the Smoobu booking marked paid. */
async function settleBalance(reference, notify) {
  const l = shape(await getOne(`SELECT ${PUBLIC_FIELDS} FROM payment_links WHERE balance_reference = $1`, [reference]));
  if (!l) return null;
  if (l.balance_paid_at) return l;
  const paid = await paystack.verify(await keyFor(l.property_id), reference);
  if (paid.status !== 'success') return l;
  const p = await propertyFor(l.property_id);
  if (paid.amountCents !== balanceCents(l) || paid.currency !== l.currency) {
    await tell(notify, l, 'direct_booking_failed', `Balance payment does not match: ${p.name}`,
      `${l.first_name} paid ${rand(paid.amountCents / 100, paid.currency)} towards the balance, expected ${rand(l.balance, l.currency)}. Check Paystack.`);
    return l;
  }
  const claimed = await getOne(
    `UPDATE payment_links SET balance_paid_at = NOW(), updated_at = NOW() WHERE id = $1 AND balance_paid_at IS NULL RETURNING id`, [l.id]
  );
  if (!claimed) return byId(l.id);
  let smoobuNote = 'Marked paid in Smoobu.';
  try {
    if (!l.smoobu_reservation_id) throw new Error('no Smoobu booking on the link');
    await smoobu.markReservationPaid(Number(l.smoobu_reservation_id), await getApiKeyForProperty(p.id));
  } catch (err) {
    const why = (err.response && err.response.data && (err.response.data.detail || err.response.data.title)) || err.message;
    smoobuNote = `Smoobu could not be updated (${why}); mark it paid there.`;
  }
  await tell(notify, l, 'direct_booking_paid', `Balance paid: ${p.name}`,
    `${l.first_name} paid the ${rand(l.balance, l.currency)} balance for ${l.check_in} to ${l.check_out}. ${smoobuNote}`);
  return byId(l.id);
}

/** Every payment a guest's return from Paystack may have finished, settled. */
async function settleForToken(token, { notifyImpl } = {}) {
  const row = await getOne('SELECT paystack_reference, balance_reference FROM payment_links WHERE token = $1', [token]);
  if (!row) return;
  if (row.paystack_reference) await settle(row.paystack_reference, { notifyImpl });
  if (row.balance_reference) await settle(row.balance_reference, { notifyImpl });
}

/**
 * How far the reminders for a balance should have got today: 1 within a
 * week of the due date, 2 within three days, 3 on the day, 4 once it has
 * passed (the owner is told; the guest gets nothing more from here).
 */
function reminderStage(due, today = todayYmd()) {
  const days = nightsBetween(today, due);
  if (days < 0) return 4;
  if (days === 0) return 3;
  if (days <= 3) return 2;
  if (days <= 7) return 1;
  return 0;
}

function reminderText(l, property, stage) {
  const when = stage === 3 ? 'is due today' : `is due by ${new Date(`${l.balance_due}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })}`;
  const arrive = new Date(`${l.check_in}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return {
    subject: `Balance for your stay at ${property}`,
    messageBody: `Hi ${l.first_name},\n\nThe balance of ${rand(l.balance, l.currency)} for your stay at ${property} from ${arrive} ${when}. `
      + `You can pay it securely by card here:\n${guestUrl(l.token)}\n\nThank you, and we look forward to welcoming you.`,
  };
}

/**
 * Once a day: remind guests with a balance open, and tell the owner when
 * one is overdue. Each stage is claimed before anything is sent, so a
 * stage is never sent twice; one that fails is reported to the owner
 * rather than retried. A booking cancelled in Smoobu gets nothing.
 */
async function remindBalances({ today = todayYmd(), notifyImpl } = {}) {
  const notify = notifyImpl || require('./notify').notify;
  const rows = await getAll(
    `SELECT ${PUBLIC_FIELDS} FROM payment_links l
      WHERE plan = 'deposit' AND status = 'booked' AND balance_paid_at IS NULL AND balance_reminded < 4
        AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.smoobu_id = l.smoobu_reservation_id AND b.status = 'cancelled')`
  );
  const sent = [];
  for (const l of rows.map(shape)) {
    const stage = reminderStage(l.balance_due, today);
    if (stage <= l.balance_reminded) continue;
    const claimed = await getOne(
      'UPDATE payment_links SET balance_reminded = $2, updated_at = NOW() WHERE id = $1 AND balance_reminded < $2 RETURNING id', [l.id, stage]
    );
    if (!claimed) continue;
    const p = await propertyFor(l.property_id);
    if (stage === 4) {
      await tell(notify, l, 'direct_booking_failed', `Balance overdue: ${p.name}`,
        `${l.first_name}'s balance of ${rand(l.balance, l.currency)} for ${l.check_in} to ${l.check_out} was due ${l.balance_due} and is not paid. The booking stands until you decide.`);
      sent.push({ id: l.id, stage });
      continue;
    }
    try {
      if (!l.smoobu_reservation_id) throw new Error('no Smoobu booking on the link');
      if (!guestUrl(l.token)) throw new Error('PUBLIC_BASE_URL is not set, so there is no link to send');
      await smoobu.sendMessageToGuest(Number(l.smoobu_reservation_id), reminderText(l, p.name, stage), await getApiKeyForProperty(p.id));
      sent.push({ id: l.id, stage });
    } catch (err) {
      const why = (err.response && err.response.data && (err.response.data.detail || err.response.data.title)) || err.message;
      await tell(notify, l, 'direct_booking_failed', `Balance reminder not sent: ${p.name}`,
        `The reminder to ${l.first_name} about the ${rand(l.balance, l.currency)} balance (due ${l.balance_due}) could not be sent: ${why}.`);
    }
  }
  return sent;
}

module.exports = {
  byReference, quote, createLink, listLinks, byId, cancelLink, publicView, startPayment, settle, retryBooking,
  depositTerms, startBalance, settleForToken, reminderStage, remindBalances,
  longStay, DEFAULT_DISCOUNT, DEPOSIT_PERCENT, BALANCE_DAYS_BEFORE, DEPOSIT_MIN_LEAD_DAYS,
};

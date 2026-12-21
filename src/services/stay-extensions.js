/**
 * Changing a booking: a longer stay, different details, or none at all.
 *
 * ## A longer stay
 *
 * Smoobu's API cannot move a booking's dates. So a guest who stays on
 * gets a second, direct booking that starts on the day the first one
 * ends — whatever channel the first one came through. An Airbnb guest
 * who asks for two more nights pays for them directly.
 *
 *   quote → (payment link → guest pays) or (booked at once) → Smoobu
 *
 * The extra nights are quoted the way any direct stay is (payment-links)
 * with two differences: there is no cleaning fee, because nobody cleans
 * between, and a stay shorter than Smoobu's minimum is fine, because one
 * more night is the commonest thing a guest asks for.
 *
 * Either the guest is sent a payment link and the booking is made once
 * it is paid, or — when they have paid by EFT or cash, or will — it is
 * booked straight away, marked paid or not.
 *
 * `booking_extensions` records that the two bookings are one stay
 * (stay-links), which is what keeps a cleaner from being sent on the day
 * the guests were going to leave.
 *
 * ## Details, and cancelling
 *
 * Only for a booking that is ours: a direct one, made here or on the
 * website. A channel's booking is the channel's to change — Smoobu's
 * docs do not say what an edit there does, and a cancellation made here
 * would not be one on Airbnb.
 */

const { getOne, run } = require('../db/database');
const smoobu = require('./smoobu');
const links = require('./payment-links');
const stayLinks = require('./stay-links');
const { getApiKeyForProperty } = require('./api-key-resolver');
const { isBlockedPlatform } = require('./analytics-calc');
const { mapSmoobuBooking } = require('./smoobu-mapper');
const { upsertBooking } = require('./booking-store');
const assignment = require('./cleaner-assignment');

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const ymd = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || '').slice(0, 10));
const today = () => new Date().toISOString().slice(0, 10);
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function rawOf(b) {
  const raw = b.raw_payload;
  if (!raw) return {};
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
  return raw;
}

async function bookingFor(smoobuId) {
  const id = Number(smoobuId);
  if (!Number.isInteger(id) || id <= 0) throw fail('That is not a booking');
  const b = await getOne(
    `SELECT b.*, p.name AS property_name, p.smoobu_id AS apartment_smoobu_id, COALESCE(p.base_currency, 'ZAR') AS property_currency
       FROM bookings b JOIN properties p ON p.id = b.property_id WHERE b.smoobu_id = $1`, [id]
  );
  if (!b) throw fail('No booking like that here', 404);
  return b;
}

/** The payment link that paid for this booking, if one did. */
const linkOf = (smoobuId) => getOne(
  `SELECT first_name, last_name, email, phone, amount_cents, currency, plan, deposit_cents, balance_paid_at
     FROM payment_links WHERE smoobu_reservation_id = $1 ORDER BY created_at DESC LIMIT 1`, [smoobuId]
);

/**
 * Ours to change: a direct booking. Told by its channel, by having been
 * paid through one of our links, or by being an extension made here.
 */
async function isOurs(b) {
  const platform = String(b.platform || '').toLowerCase();
  if (isBlockedPlatform(b.platform)) return false;
  if (/direct|homepage|website/.test(platform)) return true;
  if (await linkOf(b.smoobu_id)) return true;
  return Boolean(await stayLinks.parentOf(b.smoobu_id));
}

/** Who the guest is, from the best source there is for this booking. */
async function guestOf(b) {
  const l = await linkOf(b.smoobu_id);
  const raw = rawOf(b);
  const extra = await getOne('SELECT phone FROM booking_extras WHERE booking_smoobu_id = $1', [b.smoobu_id]);
  const [first, ...rest] = String(b.guest_name || '').trim().split(/\s+/);
  return {
    first_name: (l && l.first_name) || raw.firstname || first || 'Guest',
    last_name: (l && l.last_name) || raw.lastname || rest.join(' ') || '',
    email: (l && l.email) || raw.email || null,
    phone: (extra && extra.phone) || (l && l.phone) || raw.phone || null,
    adults: Number(raw.adults) || Number(b.num_guests) || 2,
    children: Number(raw.children) || Number(b.children) || 0,
  };
}

/** The checks every extension starts with; returns the booking. */
async function extendable(smoobuId, checkOut) {
  const b = await bookingFor(smoobuId);
  if (b.status !== 'confirmed') throw fail('That booking is not going ahead, so it cannot be extended', 409);
  if (isBlockedPlatform(b.platform)) throw fail('That is a block, not a guest\'s stay');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkOut || '')) throw fail('The new check-out must be YYYY-MM-DD');
  const ends = ymd(b.check_out);
  if (checkOut <= ends) throw fail(`The stay already runs to ${ends}; the new check-out must be later`);
  if (ends < today()) throw fail('That stay has ended. Make a new booking instead', 409);
  const later = await stayLinks.liveExtensionOf(b.smoobu_id);
  if (later) throw fail(`That stay was already extended${later.check_out ? ` to ${later.check_out}` : ''}: extend booking ${later.smoobu_id} instead`, 409);
  return b;
}

/**
 * What the extra nights would cost and whether they are free.
 *
 * `amount` is what is suggested: the direct price of those nights, with
 * no cleaning fee. The guest's contact details are not returned, only
 * whether there is an email — a payment link needs one.
 */
async function quoteExtension(smoobuId, { checkOut, discountPercent } = {}) {
  const b = await extendable(smoobuId, checkOut);
  const q = await links.quote({
    propertyId: b.property_id, checkIn: ymd(b.check_out), checkOut,
    discountPercent: discountPercent ?? links.DEFAULT_DISCOUNT, withCleaning: false,
  });
  const g = await guestOf(b);
  return {
    booking: {
      booking_id: Number(b.smoobu_id), property_id: b.property_id, property: b.property_name,
      guest: g.first_name, channel: b.platform || null, check_in: ymd(b.check_in), check_out: ymd(b.check_out),
    },
    extra_nights: q.nights, from: q.check_in, new_check_out: q.check_out,
    available: q.available, taken: q.taken, unpriced: q.unpriced,
    currency: q.currency, rates: q.rates, airbnb_total: q.airbnb_total, discount_percent: q.discount_percent,
    amount: q.direct_total,
    cleaning: 0,
    guest_has_email: Boolean(g.email),
    payments_ready: q.payments_ready,
  };
}

/** Write the booking as Smoobu now has it, without waiting for the webhook. */
async function refreshLocal(smoobuId, propertyId, apiKey) {
  try {
    const fresh = await smoobu.getBooking(smoobuId, apiKey);
    if (!fresh || !fresh.id) return false;
    await upsertBooking(run, mapSmoobuBooking(fresh), { propertyId });
    return true;
  } catch (err) {
    console.error(`booking ${smoobuId}: could not refresh from Smoobu: ${err.message}`);
    return false;
  }
}

/**
 * The two bookings are one stay from here on: record it, and take the
 * clean off the day the guests were going to leave. The clean for their
 * real last day is assigned the way every checkout's is.
 */
async function afterBooked({ parentSmoobuId, extensionSmoobuId, checkOut, userId = null }) {
  await run(
    `INSERT INTO booking_extensions (extension_smoobu_id, parent_smoobu_id, created_by) VALUES ($1, $2, $3)
     ON CONFLICT (extension_smoobu_id) DO NOTHING`, [extensionSmoobuId, parentSmoobuId, userId]
  );
  await assignment.releaseCleanForExtendedStay(parentSmoobuId, checkOut);
}

/**
 * Extend a stay to `checkOut`.
 *
 * pay 'link': a payment link for the extra nights; the booking is made
 * when the guest has paid (payment-links does that, and calls afterBooked).
 * pay 'paid' or 'unpaid': booked in Smoobu now.
 */
async function extend(smoobuId, { checkOut, amount, pay = 'link', email, phone, note, hours, userId = null } = {}) {
  if (!['link', 'paid', 'unpaid'].includes(pay)) throw fail('Choose a payment link, paid, or not yet paid');
  const b = await extendable(smoobuId, checkOut);
  const g = await guestOf(b);
  const from = ymd(b.check_out);

  if (pay === 'link') {
    const to = email || g.email;
    if (!to) throw fail('A payment link needs the guest\'s email address, and this booking has none. Give one, or book the nights without a link');
    const q = await links.quote({ propertyId: b.property_id, checkIn: from, checkOut, withCleaning: false });
    const link = await links.createLink({
      propertyId: b.property_id, checkIn: from, checkOut, adults: g.adults, children: g.children,
      firstName: g.first_name, lastName: g.last_name, email: to, phone: phone || g.phone,
      amount: amount ?? q.direct_total, note, hours, createdBy: userId, extendsSmoobuId: Number(b.smoobu_id),
    });
    return { mode: 'link', extends: Number(b.smoobu_id), link };
  }

  const q = await links.quote({ propertyId: b.property_id, checkIn: from, checkOut, withCleaning: false });
  if (q.taken.length) throw fail(`Not available: ${q.taken.join(', ')}`, 409);
  const total = Number(amount ?? q.direct_total);
  if (!Number.isFinite(total) || total < 0) throw fail('The amount must be a number, 0 or more');
  const apiKey = await getApiKeyForProperty(b.property_id);
  const channelId = await smoobu.directChannelId(apiKey);
  const paid = pay === 'paid';
  const res = await smoobu.createReservation({
    apartmentId: b.apartment_smoobu_id, channelId, arrivalDate: from, departureDate: checkOut,
    firstName: g.first_name, lastName: g.last_name, email: email || g.email || undefined, phone: phone || g.phone || undefined,
    adults: g.adults, children: g.children, price: total, paid,
    notice: `Extension of booking ${b.smoobu_id}. ${paid ? 'Paid directly to the host.' : 'Not yet paid.'}${note ? ` ${String(note).slice(0, 500)}` : ''}`,
  }, apiKey);
  const id = Number(res && (res.id || (res.reservation && res.reservation.id)));
  if (!id) throw fail('Smoobu did not confirm the booking; check Smoobu before trying again', 502);
  await afterBooked({ parentSmoobuId: Number(b.smoobu_id), extensionSmoobuId: id, checkOut, userId });
  if (await refreshLocal(id, b.property_id, apiKey)) {
    const row = await getOne('SELECT * FROM bookings WHERE smoobu_id = $1', [id]);
    if (row) await assignment.assignCleanerForCheckout(row).catch((e) => console.error('extension clean:', e.message));
  }
  return {
    mode: 'booked', extends: Number(b.smoobu_id), booking_id: id, property: b.property_name,
    check_in: from, check_out: checkOut, amount: total, currency: q.currency, paid,
  };
}

/** What may be changed on a booking, as the app names it → as Smoobu does. */
function changesFrom(c = {}) {
  const out = {};
  const int = (v, lo, hi, what) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw fail(`Check the number of ${what}`);
    return n;
  };
  if (c.adults !== undefined) out.adults = int(c.adults, 1, 20, 'adults');
  if (c.children !== undefined) out.children = int(c.children, 0, 20, 'children');
  if (c.guest_name !== undefined) {
    if (!String(c.guest_name).trim()) throw fail('The guest\'s name cannot be empty');
    out.guestName = String(c.guest_name).trim().slice(0, 120);
  }
  if (c.email !== undefined) {
    if (!EMAIL.test(String(c.email))) throw fail('That is not an email address');
    out.guestEmail = String(c.email).trim();
  }
  if (c.phone !== undefined) out.guestPhone = String(c.phone).trim().slice(0, 40);
  if (c.note !== undefined) out.notice = String(c.note).slice(0, 2000);
  for (const [key, field] of [['arrival_time', 'arrivalTime'], ['departure_time', 'departureTime']]) {
    if (c[key] === undefined) continue;
    if (!TIME.test(String(c[key]))) throw fail('Times are HH:MM, 24-hour, like 16:00');
    out[field] = String(c[key]);
  }
  if (c.price !== undefined) {
    const p = Number(c.price);
    if (!Number.isFinite(p) || p < 0) throw fail('The price must be a number, 0 or more');
    out.price = p;
  }
  if (c.paid !== undefined) out.priceStatus = c.paid ? 1 : 0;
  if (!Object.keys(out).length) throw fail('Nothing to change');
  return out;
}

/** Change a direct booking's details in Smoobu. Never its dates. */
async function update(smoobuId, changes) {
  const b = await bookingFor(smoobuId);
  if (b.status !== 'confirmed') throw fail('That booking is not going ahead', 409);
  if (!(await isOurs(b))) throw fail(`That booking came through ${b.platform || 'a channel'}; change it there`, 409);
  const fields = changesFrom(changes);
  const apiKey = await getApiKeyForProperty(b.property_id);
  await smoobu.updateReservation(Number(b.smoobu_id), fields, apiKey);
  await refreshLocal(Number(b.smoobu_id), b.property_id, apiKey);
  return { booking_id: Number(b.smoobu_id), property: b.property_name, changed: Object.keys(changes).filter((k) => changes[k] !== undefined) };
}

/**
 * Cancel a direct booking in Smoobu. The nights go back on sale on every
 * channel. Money is not moved: a guest who paid through a link is not
 * refunded by this, and the answer says what they paid so nobody
 * assumes otherwise.
 */
async function cancel(smoobuId) {
  const b = await bookingFor(smoobuId);
  if (b.status !== 'confirmed') throw fail('That booking is already cancelled', 409);
  if (!(await isOurs(b))) throw fail(`That booking came through ${b.platform || 'a channel'}; cancel it there`, 409);
  if (ymd(b.check_out) < today()) throw fail('That stay has ended', 409);
  const later = await stayLinks.liveExtensionOf(b.smoobu_id);
  if (later) throw fail(`This stay was extended by booking ${later.smoobu_id}; cancel that one first`, 409);

  const apiKey = await getApiKeyForProperty(b.property_id);
  await smoobu.cancelReservation(Number(b.smoobu_id), apiKey);
  await run("UPDATE bookings SET status = 'cancelled', modified_at = NOW() WHERE smoobu_id = $1", [b.smoobu_id]);
  await assignment.unassignCleanerFromBooking(Number(b.smoobu_id));

  // An extension that is off puts the checkout back where it was, and
  // that day needs its clean again.
  const parent = await stayLinks.parentOf(b.smoobu_id);
  if (parent) await assignment.reassignCleanerForBooking(parent).catch((e) => console.error('parent clean:', e.message));

  const l = await linkOf(b.smoobu_id);
  const paid = l ? (l.plan === 'deposit' && !l.balance_paid_at ? l.deposit_cents : l.amount_cents) / 100 : null;
  return {
    booking_id: Number(b.smoobu_id), property: b.property_name, cancelled: true,
    check_in: ymd(b.check_in), check_out: ymd(b.check_out),
    paid_through_link: paid, currency: l ? l.currency : null,
    refund: paid ? 'Not refunded: the payment stays in the payment account until you refund it there.' : null,
  };
}

module.exports = { quoteExtension, extend, update, cancel, afterBooked, isOurs, guestOf };

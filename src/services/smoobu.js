const axios = require('axios');
const { sign } = require('./smoobu-auth');

const BASE_URL = 'https://login.smoobu.com/api';

/**
 * A Smoobu client that signs what it sends.
 *
 * Every call in this app is built here, which is the only reason the
 * move off the `Api-Key` header is a small change: one function, one
 * interceptor, and the twenty call sites are untouched.
 *
 * With a secret configured each request is signed (see smoobu-auth).
 * Without one it falls back to the legacy header, so a deployment that
 * has not been given the new credentials keeps working until 25
 * September rather than failing the moment this ships.
 */
function getClient(apiKey) {
  const key = apiKey || process.env.SMOOBU_API_KEY;
  if (!key) throw new Error('No Smoobu API key available');
  const secret = process.env.SMOOBU_API_SECRET;

  const client = axios.create({
    baseURL: BASE_URL,
    headers: { 'Content-Type': 'application/json' },
  });

  if (!secret) {
    client.defaults.headers['Api-Key'] = key;
    return client;
  }

  client.interceptors.request.use((config) => {
    // The path as the server sees it, which includes the /api prefix
    // baseURL carries — sign what is sent, not what was typed here.
    const path = `/api${config.url}`;
    const { headers } = sign({
      method: config.method,
      path,
      params: config.params,
      body: config.data,
      key,
      secret,
    });
    Object.assign(config.headers, headers);
    return config;
  });

  return client;
}

// Fetch all apartments/properties
async function getProperties(apiKey) {
  const client = getClient(apiKey);
  const res = await client.get('/apartments');
  return res.data.apartments || [];
}

// Fetch all bookings, with optional date filters
async function getBookings({ from, to, page = 1, pageSize = 100 } = {}, apiKey) {
  const client = getClient(apiKey);
  const params = { page, pageSize };
  if (from) params.from = from;
  if (to) params.to = to;
  const res = await client.get('/reservations', { params });
  return res.data;
}

// Fetch a single booking by ID
async function getBooking(bookingId, apiKey) {
  const client = getClient(apiKey);
  const res = await client.get(`/reservations/${bookingId}`);
  return res.data;
}

// Fetch property details (rooms, beds, location, etc.)
async function getPropertyDetails(apartmentId, apiKey) {
  const client = getClient(apiKey);
  const res = await client.get(`/apartments/${apartmentId}`);
  return res.data;
}

// Get rates for a property in a date range
async function getRates(apartmentId, from, to, apiKey) {
  const client = getClient(apiKey);
  // start_date / end_date, not from / to.
  //
  // Smoobu answers `from`/`to` with 422 "Request has wrong structure" —
  // no hint as to which part is wrong. syncRates catches that per
  // property, logs it to a console nobody reads, and reports success for
  // the bookings half of the same run. So daily_rates has been empty in
  // production since the day it was written: every calendar cell showed
  // no price, and the ones that did were invented from base_price.
  const res = await client.get(`/rates`, {
    params: { apartments: [apartmentId], start_date: from, end_date: to },
  });
  return res.data;
}

// Get all bookings across a wide date range for analytics (paginated)
async function getAllBookings({ from, to } = {}, apiKey) {
  let allBookings = [];
  let page = 1;
  let hasMore = true;
  while (hasMore) {
    const data = await getBookings({ from, to, page, pageSize: 100 }, apiKey);
    const bookings = data.bookings || [];
    allBookings = allBookings.concat(bookings);
    hasMore = bookings.length >= 100;
    page++;
  }
  return allBookings;
}

/**
 * Write rates back to Smoobu.
 *
 * The shape here is not a guess. Sending `{apartments, from, to, price}`
 * was answered with 422 "Request has wrong structure" for every date of
 * every property, every night, and the caller logged only `err.message`
 * — "Request failed with status code 422" — throwing away the body that
 * explains it. So every price this app calculated stayed in our database
 * and never reached the channel manager.
 *
 * Asked directly, against an apartment id that does not exist so nothing
 * could be written, Smoobu says which shape it wants:
 *
 *   {apartments, from, to, price}                    wrong structure
 *   {apartments, operations:[{dates, price}]}        values are missing
 *   {apartments, operations:[{dates, daily_price}]}  accepted
 *
 * The signature is unchanged — one call per day, as the callers and
 * their tests expect. `dates` takes a list and this passes one, which
 * leaves batching available later without changing anything here.
 */
/**
 * Set one price across an explicit list of nights.
 *
 * `dates` is a list in Smoobu's own payload, so a month of nights is one
 * request. The list form matters beyond tidiness: a range with a booking
 * in the middle is not a range, and the caller filters those out before
 * calling — which a from/to pair cannot express.
 */
async function setRatesForDates(apartmentId, dates, pricePerNight, apiKey, minStay = null) {
  if (!dates || dates.length === 0) return null;
  const client = getClient(apiKey);

  // min_length_of_stay is confirmed, not assumed. Every dry probe hit
  // date validation before field validation, so the only way to tell an
  // honoured field from an ignored one was to write it and read it back:
  // 2027-03-28 went from 4 to 3 and back again.
  const operation = { dates, daily_price: pricePerNight };
  if (minStay != null) operation.min_length_of_stay = minStay;

  const res = await client.post('/rates', {
    apartments: [apartmentId],
    operations: [operation],
  });
  return res.data;
}

async function setRates(apartmentId, from, to, pricePerNight, apiKey) {
  const client = getClient(apiKey);

  // from..to inclusive, walked in UTC.
  //
  // Built from local midnight and read back with toISOString(), every
  // date east of Greenwich comes out as the day before — the rate would
  // be set on the wrong night, quietly, and only somewhere with a
  // positive offset. This runs in SAST.
  const dates = [];
  for (
    let d = new Date(`${from}T00:00:00Z`);
    d <= new Date(`${to}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    dates.push(d.toISOString().slice(0, 10));
  }

  const res = await client.post('/rates', {
    apartments: [apartmentId],
    operations: [{ dates, daily_price: pricePerNight }],
  });
  return res.data;
}


// Block dates (create a manual booking/block) to prevent new bookings
async function blockDates(apartmentId, from, to, note = '', apiKey) {
  const client = getClient(apiKey);
  const res = await client.post('/reservations', {
    apartmentId,
    arrivalDate: from,
    departureDate: to,
    channelId: 0, // Manual/block
    notice: note || 'Blocked - no cleaner available',
  });
  return res.data;
}

/**
 * A guest's booking, as a direct booking — paid in full, or (with
 * `prepayment`) a deposit paid and the rest still open.
 *
 * `channelId` is the account's own "Direct booking" channel (see
 * directChannelId); Smoobu numbers channels per account. Smoobu's own
 * `deposit` field is a security deposit, so a deposit on the stay is a
 * `prepayment` here.
 */
async function createReservation({
  apartmentId, channelId, arrivalDate, departureDate, firstName, lastName = '', email, phone,
  adults = 2, children = 0, price, notice = '', prepayment = null, paid = true,
}, apiKey) {
  const client = getClient(apiKey);
  const res = await client.post('/reservations', {
    apartmentId, channelId, arrivalDate, departureDate,
    firstName, lastName, email, phone, adults, children,
    price, priceStatus: prepayment == null && paid ? 1 : 0, notice,
    ...(prepayment == null ? {} : { prepayment, prepaymentStatus: 1 }),
  });
  return res.data;
}

/**
 * Change a booking. Only what Smoobu's API lets a booking change: who
 * and how many, the notes, the times, the price and whether it is paid.
 * Not the dates and not the property — Smoobu has no call for those,
 * which is why a longer stay is a second booking (stay-extensions).
 */
const UPDATABLE = ['arrivalTime', 'departureTime', 'price', 'priceStatus', 'guestName', 'guestEmail', 'guestPhone', 'notice', 'adults', 'children'];
async function updateReservation(reservationId, fields, apiKey) {
  const body = Object.fromEntries(UPDATABLE.filter((k) => fields[k] !== undefined).map((k) => [k, fields[k]]));
  if (!Object.keys(body).length) throw new Error('Nothing to change');
  const res = await getClient(apiKey).put(`/reservations/${reservationId}`, body);
  return res.data;
}

/** Cancel a booking. Smoobu keeps it, as a cancelled booking. */
async function cancelReservation(reservationId, apiKey) {
  const res = await getClient(apiKey).delete(`/reservations/${reservationId}`);
  return res.data;
}

/** A booking now paid in full: the balance after a deposit came in. */
async function markReservationPaid(reservationId, apiKey) {
  const client = getClient(apiKey);
  const res = await client.put(`/reservations/${reservationId}`, { priceStatus: 1 });
  return res.data;
}

/**
 * The account's "Direct booking" channel: SMOOBU_DIRECT_CHANNEL_ID when
 * set, else the channel of that name on the account's own bookings.
 */
let directChannel = null;
async function directChannelId(apiKey) {
  if (process.env.SMOOBU_DIRECT_CHANNEL_ID) return Number(process.env.SMOOBU_DIRECT_CHANNEL_ID);
  if (directChannel) return directChannel;
  const year = new Date().getUTCFullYear();
  const res = await getBookings({ from: `${year - 2}-01-01`, to: `${year + 1}-12-31`, pageSize: 100 }, apiKey);
  const hit = (res.bookings || []).find((b) => b.channel && /direct/i.test(b.channel.name || ''));
  if (!hit) throw new Error('No "Direct booking" channel found in Smoobu; set SMOOBU_DIRECT_CHANNEL_ID');
  directChannel = Number(hit.channel.id);
  return directChannel;
}

// Unblock dates (cancel a manual block reservation)
async function unblockDates(reservationId, apiKey) {
  const client = getClient(apiKey);
  const res = await client.delete(`/reservations/${reservationId}`);
  return res.data;
}

/**
 * Every conversation, newest activity first as Smoobu returns it.
 *
 * One thread per booking, carrying its latest message and when it was
 * written — the only timestamp the messaging API gives. `apartments`
 * filters to Smoobu apartment ids.
 */
async function getThreads({ page = 1, pageSize = 50, apartments = [] } = {}, apiKey) {
  const client = getClient(apiKey);
  const params = { page_number: page, page_size: pageSize };
  if (apartments.length) params.apartments = apartments;
  const res = await client.get('/threads', { params });
  return res.data;
}

/**
 * One booking's conversation, both sides. `type` 1 is from the guest,
 * 2 from you.
 *
 * `onlyRelatedToGuest` is false. Set to true it reads as "the guest
 * conversation, without system messages" and means "only what the
 * guest wrote": every reply — yours, Francesca's, a template Smoobu sent
 * — was left out, so a conversation showed four guest messages in a row
 * answering somebody who was not on the screen.
 */
async function getMessages(reservationId, { page = 1 } = {}, apiKey) {
  const client = getClient(apiKey);
  const res = await client.get(`/reservations/${reservationId}/messages`, {
    params: { page, onlyRelatedToGuest: false },
  });
  return res.data;
}

/**
 * Reply to a guest, through whichever channel they booked on.
 *
 * The documented send path. `sendGuestMessage` below posts to
 * `/reservations/{id}/messages`, which is the path for *reading* a
 * conversation; it is left exactly as it is because the check-in and
 * check-out crons depend on it, and correcting it could start sending
 * their default text to every arriving guest.
 */
async function sendMessageToGuest(reservationId, { subject = '', messageBody }, apiKey) {
  const client = getClient(apiKey);
  const res = await client.post(
    `/reservations/${reservationId}/messages/send-message-to-guest`,
    { subject, messageBody }
  );
  return res.data;
}

/**
 * Custom placeholders: values Smoobu's message templates can insert.
 *
 * Smoobu's API has no way to read or change the templates or the
 * automation that sends them. These are the part of an automated message
 * that can be changed from here. `type` 1 ties one to a booking, 2 to an
 * apartment (`foreignId` is that booking's or apartment's id); with no
 * type it is account-wide. `defaultValue` is used when no translation
 * matches the guest's language.
 */
async function getCustomPlaceholders(apiKey) {
  const res = await getClient(apiKey).get('/custom-placeholders');
  return (res.data && res.data.customPlaceholders) || [];
}

async function getCustomPlaceholder(id, apiKey) {
  const res = await getClient(apiKey).get(`/custom-placeholders/${id}`);
  return res.data;
}

async function createCustomPlaceholder({ key, defaultValue, type = null, foreignId = null }, apiKey) {
  const body = { key, defaultValue };
  if (type != null) { body.type = type; body.foreignId = foreignId; }
  const res = await getClient(apiKey).post('/custom-placeholders', body);
  return res.data;
}

/** Smoobu's update takes the whole placeholder, key included. */
async function updateCustomPlaceholder(id, { key, defaultValue, type = null, foreignId = null }, apiKey) {
  const body = { key, defaultValue };
  if (type != null) { body.type = type; body.foreignId = foreignId; }
  const res = await getClient(apiKey).post(`/custom-placeholders/${id}`, body);
  return res.data;
}

async function getPlaceholderTranslations(id, apiKey) {
  const res = await getClient(apiKey).get(`/custom-placeholders/${id}/translations`);
  return (res.data && res.data.translations) || [];
}

/** A translation for one language: updated when `translationId` is given, else created. */
async function setPlaceholderTranslation(id, translationId, { locale, value }, apiKey) {
  const path = translationId ?
    `/custom-placeholders/${id}/translations/${translationId}` :
    `/custom-placeholders/${id}/translations`;
  const res = await getClient(apiKey).post(path, { locale, value });
  return res.data;
}

// Send a message to a guest via Smoobu
async function sendGuestMessage(reservationId, subject, messageBody, apiKey) {
  const client = getClient(apiKey);
  const res = await client.post(`/reservations/${reservationId}/messages`, {
    subject,
    messageBody,
  });
  return res.data;
}

module.exports = {
  createReservation,
  updateReservation,
  cancelReservation,
  markReservationPaid,
  directChannelId,
  setRatesForDates,
  getProperties,
  getPropertyDetails,
  getBookings,
  getAllBookings,
  getBooking,
  getRates,
  setRates,
  blockDates,
  unblockDates,
  sendGuestMessage,
  getThreads,
  getMessages,
  sendMessageToGuest,
  getCustomPlaceholders,
  getCustomPlaceholder,
  createCustomPlaceholder,
  updateCustomPlaceholder,
  getPlaceholderTranslations,
  setPlaceholderTranslation,
};

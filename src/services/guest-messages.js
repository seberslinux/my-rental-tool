/**
 * Guest conversations, read from Smoobu and answered through it.
 *
 * Smoobu already brings every channel's messages into one place — an
 * Airbnb guest and a Booking.com guest land in the same inbox — so this
 * does not store conversations. It reads them when asked, and keeps only
 * what Smoobu cannot tell it: which conversation has a message nobody
 * here has read yet.
 *
 * ## Plain text only
 *
 * Messages arrive as text and as HTML, and sometimes the text is empty
 * and only the HTML is filled. The HTML is the guest's, or the channel's,
 * and it is never rendered: it is reduced to text here, so nothing a
 * guest typed can run in the app.
 */

const smoobu = require('./smoobu');
const { getAll, getOne, run } = require('../db/database');

/** HTML to readable text: line breaks kept, tags and entities gone. */
function stripHtml(html) {
  return String(html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The words of a message, from whichever field has them.
 *
 * The docs name the HTML field `htmlMessage` in one place and
 * `messageHtml` in the example beside it, so both are read.
 */
function textOf(m = {}) {
  const plain = String(m.message || m.text_content || '').trim();
  if (plain) return plain;
  return stripHtml(m.messageHtml || m.htmlMessage || m.html_content || '');
}

/** One message as the screen wants it. */
function normaliseMessage(m) {
  const text = textOf(m);
  return {
    id: Number(m.id),
    // 1 is the inbox — written by the guest. 2 is the outbox — by you.
    from: Number(m.type) === 1 ? 'guest' : 'you',
    subject: m.subject || '',
    text,
    // Not in Smoobu's documentation, but on every message the API sends:
    // "YYYY-MM-DD HH:MM:SS".
    at: m.createdAt || m.created_at || null,
    /**
     * Sent, but with no words the API will give.
     *
     * A guest's photo arrives this way — empty text, and no attachment
     * field at all, since Smoobu exposes none. It was
     * dropped, which made a guest look as if they had sent nothing. It is
     * kept and shown as something to open in the channel instead.
     */
    empty: !text,
  };
}

/**
 * The whole conversation for one booking, oldest first.
 *
 * Paged by Smoobu; read to the end, with a ceiling so a runaway thread
 * cannot hold a request open.
 */
async function conversation(bookingSmoobuId, apiKey, { maxPages = 10 } = {}) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const data = await smoobu.getMessages(bookingSmoobuId, { page }, apiKey);
    const rows = (data && data.messages) || [];
    out.push(...rows.map(normaliseMessage));
    const pages = Number(data && data.page_count) || 1;
    if (page >= pages || rows.length === 0) break;
  }
  // By when it was written, then by id for anything sent in the same second.
  return out.sort((a, b) =>
    String(a.at || '').localeCompare(String(b.at || '')) || a.id - b.id);
}

/**
 * Every conversation for these properties, newest activity first.
 *
 * `properties` are local rows; Smoobu filters by its own apartment ids,
 * and a thread for an apartment this account cannot see is dropped
 * rather than shown.
 */
async function threads(properties, apiKey, { maxPages = 5 } = {}) {
  const bySmoobu = new Map(properties.map((p) => [String(p.smoobu_id), p]));
  if (bySmoobu.size === 0) return [];

  const raw = [];
  for (let page = 1; page <= maxPages; page++) {
    const data = await smoobu.getThreads(
      { page, pageSize: 50, apartments: [...bySmoobu.keys()].map(Number) }, apiKey
    );
    const rows = (data && data.threads) || [];
    raw.push(...rows);
    const pages = Number(data && data.page_count) || 1;
    if (page >= pages || rows.length === 0) break;
  }

  const state = await getAll('SELECT * FROM guest_message_state');
  const unreadFor = new Map(state.map((s) => [String(s.booking_smoobu_id), s]));
  const stays = await staysFor(raw.map((t) => t.booking && t.booking.id).filter(Boolean));

  return raw
    .map((t) => {
      const property = bySmoobu.get(String(t.apartment && t.apartment.id));
      if (!property || !t.booking) return null;
      const latest = t.latest_message || {};
      const st = unreadFor.get(String(t.booking.id));
      const stay = stays.get(String(t.booking.id)) || {};
      const words = textOf(latest);
      const from = latestFrom(latest, st);
      return {
        booking_id: Number(t.booking.id),
        guest_name: t.booking.guest_name || 'Guest',
        property_id: property.id,
        property: property.name,
        check_in: stay.check_in ? String(stay.check_in).slice(0, 10) : null,
        check_out: stay.check_out ? String(stay.check_out).slice(0, 10) : null,
        channel: stay.platform || null,
        status: stay.status || null,
        latest: {
          id: Number(latest.id) || null,
          text: words.slice(0, 160),
          // "YYYY-MM-DD HH:MM:SS", Smoobu's own clock.
          at: latest.created_at || null,
          from,
        },
        needs_answer: needsAnswer({ id: Number(latest.id), from, text: words, at: latest.created_at }, st),
        unread: isUnread(st),
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(b.latest.at || '').localeCompare(String(a.latest.at || '')));
}

/** The stays these conversations are about, from this app's own bookings. */
async function staysFor(bookingSmoobuIds) {
  if (bookingSmoobuIds.length === 0) return new Map();
  const rows = await getAll(
    'SELECT smoobu_id, check_in, check_out, platform, status FROM bookings WHERE smoobu_id = ANY($1)',
    [bookingSmoobuIds.map(Number)]
  );
  return new Map(rows.map((r) => [String(r.smoobu_id), r]));
}

/**
 * Who wrote a thread's latest message: 'guest', 'you', or null when
 * nothing says.
 *
 * Smoobu's thread list does not document the direction of its latest
 * message, so its `type` is read when it is there (1 is the guest, as on
 * a conversation's messages) and otherwise the webhook's record decides:
 * the latest message is the guest's if it is the last one the webhook saw
 * a guest write.
 */
function latestFrom(latest, st) {
  const type = Number(latest && latest.type);
  if (type === 1) return 'guest';
  if (type === 2) return 'you';
  const id = Number(latest && latest.id);
  if (!id || !st || !st.last_guest_message_id) return null;
  return Number(st.last_guest_message_id) === id ? 'guest' : null;
}

/** A guest message has arrived that nobody here has opened since. */
function isUnread(st) {
  if (!st || !st.last_guest_message_id) return false;
  return Number(st.last_guest_message_id) > Number(st.read_through_id || 0);
}

/** The webhook saw a guest write. */
async function recordGuestMessage(bookingSmoobuId, messageId, propertyId) {
  counts.clear();
  await run(
    `INSERT INTO guest_message_state (booking_smoobu_id, property_id, last_guest_message_id, last_guest_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (booking_smoobu_id) DO UPDATE SET
       last_guest_message_id = GREATEST(COALESCE(guest_message_state.last_guest_message_id, 0), EXCLUDED.last_guest_message_id),
       last_guest_at = NOW(),
       property_id = COALESCE(EXCLUDED.property_id, guest_message_state.property_id)`,
    [bookingSmoobuId, propertyId, messageId]
  );
}

/**
 * Read up to here — by opening it, or by answering from anywhere.
 *
 * A reply sent from Airbnb or Smoobu directly arrives as a host message,
 * and a conversation somebody has answered is not waiting on them.
 */
async function markRead(bookingSmoobuId, throughId, propertyId = null) {
  if (!throughId) return;
  counts.clear();
  await run(
    `INSERT INTO guest_message_state (booking_smoobu_id, property_id, read_through_id, read_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (booking_smoobu_id) DO UPDATE SET
       read_through_id = GREATEST(COALESCE(guest_message_state.read_through_id, 0), EXCLUDED.read_through_id),
       read_at = NOW()`,
    [bookingSmoobuId, propertyId, throughId]
  );
}

/**
 * Whether a guest's last message wants an answer.
 *
 * "Thank you, see you soon!" does not, and listing it as waiting is how a
 * list stops being read. A question, a request or a problem always does,
 * thanks or no thanks; anything unclear counts as waiting, because a
 * missed question costs more than a line too many.
 */
const ASKS = /\?|\b(please|need|problem|issue|broken|leak(s|ing)?|not working|(does|is|do)n['’]?t|help (us|me)|can (you|we|i)|could (you|we|i)|let (us|me) know|bitte|brauche[n]?|kaputt|defekt|funktioniert|können|kannst|könnte[n]?)\b/i;
const CLOSES = /\b(thank(s| you)|thx|cheers|perfect|great|lovely|wonderful|awesome|noted|ok(ay)?|will do|see you|looking forward|danke|dankie|vielen dank|perfekt|super|alles klar|bis (bald|dann|morgen)|wir freuen uns)\b|^[^\p{L}\p{N}]+$/iu;
function wantsAnswer(text) {
  const t = String(text || '').trim();
  if (!t) return true; // a photo or file: somebody should look
  if (ASKS.test(t)) return true;
  return !(t.length <= 160 && CLOSES.test(t));
}

/**
 * Whether this last message still wants an answer. The host's own word on
 * it wins; otherwise it is read from the text, for two weeks. Give it the
 * whole text: a question often comes after the thank-you.
 */
function needsAnswer(message, st, { now = Date.now(), days = 14 } = {}) {
  if (!message || message.from !== 'guest' || !message.id) return false;
  if (st && Number(st.wanted_message_id) === message.id) return true;
  if (st && Number(st.settled_message_id) >= message.id) return false;
  if (String(message.at || '') < new Date(now - days * 864e5).toISOString().slice(0, 10)) return false;
  return wantsAnswer(message.text);
}

const stateOf = (bookingSmoobuId) => getOne('SELECT * FROM guest_message_state WHERE booking_smoobu_id = $1', [bookingSmoobuId]);

/** Out of a thread list: the guests waiting, longest wait first. */
const waitingForAnswer = (list) => list.filter((t) => t.needs_answer)
  .sort((a, b) => String(a.latest.at).localeCompare(String(b.latest.at)));

/** The host says this message needs no answer. The next one starts afresh. */
async function settle(bookingSmoobuId, messageId, propertyId) {
  counts.clear();
  await run(
    `INSERT INTO guest_message_state (booking_smoobu_id, property_id, settled_message_id) VALUES ($1, $2, $3)
     ON CONFLICT (booking_smoobu_id) DO UPDATE SET settled_message_id = EXCLUDED.settled_message_id, wanted_message_id = NULL`,
    [bookingSmoobuId, propertyId, messageId]
  );
}

/** The host says this message does need one, whatever it looked like. */
async function want(bookingSmoobuId, messageId, propertyId) {
  counts.clear();
  await run(
    `INSERT INTO guest_message_state (booking_smoobu_id, property_id, wanted_message_id) VALUES ($1, $2, $3)
     ON CONFLICT (booking_smoobu_id) DO UPDATE SET wanted_message_id = EXCLUDED.wanted_message_id, settled_message_id = NULL`,
    [bookingSmoobuId, propertyId, messageId]
  );
}

/**
 * How many guests are waiting, for the badge. An open app asks every
 * minute, so Smoobu is asked at most every five, or when something changed.
 */
const counts = new Map();
async function waitingCount(key, list, maxAge = 5 * 60 * 1000) {
  const known = counts.get(key);
  if (known && Date.now() - known.at < maxAge) return known.n;
  const n = waitingForAnswer(await list()).length;
  counts.set(key, { n, at: Date.now() });
  return n;
}

/** How many conversations are waiting, for the tab badge. */
async function unreadCount(propertyIds = null) {
  const rows = await getAll(
    propertyIds === null ?
      'SELECT * FROM guest_message_state' :
      'SELECT * FROM guest_message_state WHERE property_id = ANY($1)',
    propertyIds === null ? [] : [propertyIds]
  );
  return rows.filter(isUnread).length;
}

module.exports = {
  conversation, threads, recordGuestMessage, markRead, unreadCount,
  waitingForAnswer, wantsAnswer, needsAnswer, stateOf, settle, want, waitingCount,
  normaliseMessage, textOf, stripHtml, isUnread, latestFrom,
};

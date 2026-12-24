/**
 * What Claude can do with My Rental Tool. Every tool answers through the
 * app's own pages as the signed-in person (see internal.js), so a property
 * manager sees only their properties and the app's rules apply unchanged.
 */

const { z } = require('zod');
const { asUser } = require('./internal');
const comparable = require('../pricing/comparable');
const { registerPricing } = require('./pricing-tools');
const { registerOperations } = require('./operations-tools');
const { registerBookings } = require('./booking-tools');

// One sentence every price tool carries, so an agent compares like with like.
const DEFINITION = 'Prices are comparable_gross_nightly: what a guest pays on Airbnb per night, cleaning included and spread over the stay (2 nights unless stated), excluding Airbnb\'s guest service fee; compare only comparable_gross_nightly with comparable_gross_nightly, and read each figure\'s basis.';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

const PROPERTY_FIELDS = ['id', 'name', 'max_guests', 'bedrooms', 'base_price', 'base_currency', 'check_in_time', 'check_out_time', 'location'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const guestUrl = (token) => `${(process.env.PUBLIC_BASE_URL || process.env.APP_URL || '').replace(/\/$/, '')}/pay/${token}`;

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || null;
/** A booking a conversation is about, the way the tools give it: first name only, no contact details. */
const stayOf = (b) => ({
  booking_id: Number(b.smoobu_id), property_id: b.property_id, property: b.property, guest: firstName(b.guest_name),
  check_in: b.check_in ? String(b.check_in).slice(0, 10) : null, check_out: b.check_out ? String(b.check_out).slice(0, 10) : null,
  channel: b.platform || null, status: b.status || null, adults: b.adults ?? null, children: b.children ?? null,
  channel_link: b.channel_link || null,
});
const messageOf = (m) => ({ id: m.id, from: m.from, at: m.at, subject: m.subject || undefined, text: m.empty ? null : m.text, ...(m.empty ? { note: 'Sent with no text Smoobu can show (often a photo) — open it on the channel' } : {}) });
const bookingId = z.number().int().positive().describe('The booking\'s Smoobu id: booking_id from list_conversations');

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] });
const fail = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });

function register(server, { app, userOf }) {
  const call = async (extra, req) => {
    const res = await asUser(app, userOf(extra), req);
    if (res.status >= 400) {
      const msg = res.body && typeof res.body === 'object' ? res.body.error || JSON.stringify(res.body) : String(res.body);
      const err = new Error(msg || `Request failed (${res.status})`);
      err.toolResult = fail(err.message);
      throw err;
    }
    return res.body;
  };
  const tool = (name, config, fn) => server.registerTool(name, config, async (args, extra) => {
    try { return await fn(args, extra); } catch (err) { return err.toolResult || fail(err.message); }
  });
  const read = { readOnlyHint: true, openWorldHint: false };

  tool('list_properties', {
    title: 'Properties',
    description: 'The properties you manage: id, name, guests, bedrooms, base_price (Smoobu\'s minimum price floor, not a nightly rate — use get_rates for rates), currency. Use the id in other tools.',
    inputSchema: {},
    annotations: read,
  }, async (_a, extra) => ok((await call(extra, { url: '/api/properties' })).map((p) => ({
    ...pick(p, PROPERTY_FIELDS),
    base_price_basis: 'Smoobu minimum price (the floor below which rates may not go), not a nightly rate',
  }))));

  tool('get_performance', {
    title: 'Revenue and occupancy',
    description: 'Gross and net revenue (after commission, bank charges and VAT on them), nights, occupancy, ADR, RevPAR by month, by property and by channel; length-of-stay, lead-time, day-of-week and cancellation breakdowns; the same summary for the period before. Amounts in the display currency (ZAR), VAT-inclusive guest prices. adr_comparable gives ADR as Smoobu gross per night (cleaning included, so comparable with competitors) by channel and month, plus gross_ex_cleaning_nightly; direct bookings and 28+ night stays are listed apart, and bookings Smoobu has no price for are counted as price_unknown. Each night counts in the month it is slept, so months, properties and channels add up to the total; only adr_timeline and adr_comparable go by check-in month. predictions covers the next three months, whatever dates are asked for: booked now, and expected = booked plus what was booked after this same date last year, capped at the free nights; similar_pct is how full similar places are now and is not part of expected.',
    inputSchema: {
      from: day.optional().describe('First stay date, default a year ago'),
      to: day.optional().describe('Last stay date, default today'),
      property_id: z.number().int().optional().describe('One property; all of yours if left out'),
    },
    annotations: read,
  }, async ({ from, to, property_id }, extra) => {
    const d = await call(extra, { url: `/api/analytics/data?${qs({ from, to, property_id })}` });
    delete d.recent_reviews;
    return ok(d);
  });

  tool('list_bookings', {
    title: 'Bookings',
    description: 'Bookings that overlap a date range: property, dates, nights, channel, guests, gross and net payout, when it was booked and the lead time in days, and comparable_gross_nightly (gross ÷ nights, cleaning included; price_unknown where Smoobu has no price). Cancelled bookings and owner blocks are marked by status/channel. booking_id is the Smoobu id the booking tools (quote_extension, extend_stay, update_booking, cancel_booking) and the conversation tools take. Guest contact details are left out.',
    inputSchema: {
      from: day.optional().describe('Default 30 days ago'),
      to: day.optional().describe('Default a year ahead'),
      property_id: z.number().int().optional(),
      include_cancelled: z.boolean().optional(),
    },
    annotations: read,
  }, async ({ from = addDays(today(), -30), to = addDays(today(), 365), property_id, include_cancelled = false }, extra) => {
    const { bookings, display_currency } = await call(extra, { url: '/api/bookings' });
    const rows = bookings
      .filter((b) => String(b.check_out).slice(0, 10) >= from && String(b.check_in).slice(0, 10) <= to)
      .filter((b) => !property_id || b.property_id === property_id)
      .filter((b) => include_cancelled || b.status !== 'cancelled')
      .map((b) => ({
        id: b.id, booking_id: Number(b.smoobu_id), property_id: b.property_id, check_in: String(b.check_in).slice(0, 10), check_out: String(b.check_out).slice(0, 10),
        nights: b.length_of_stay, channel: b.platform, status: b.status, guest: String(b.guest_name || '').split(' ')[0] || null,
        adults: b.num_guests, children: b.children, gross: b.converted_total_price ?? b.total_price, net: b.net_payout,
        booked_on: b.created_at ? String(b.created_at).slice(0, 10) : null, lead_days: b.lead_time_days, country: b.guest_country || null,
        gross_basis: 'smoobu gross: the guest total for the stay incl. channel markup and cleaning, before commission, VAT-inclusive',
        ...comparable.fromBooking({ gross: b.converted_total_price ?? b.total_price, nights: b.length_of_stay, platform: b.platform }),
      }));
    return ok({ currency: display_currency, count: rows.length, bookings: rows });
  });

  tool('competitor_sales', {
    title: 'What the competitors sold',
    description: `Stays the competitor listings sold (read from their Airbnb calendars), with check-in, nights, lead days and estimated price, summed by week found, by stay month and season and by listing — next to your own sales (you_by_channel per channel) — plus the leaders and pricing suggestions. Only Airbnb and Booking.com stays under 28 nights are compared; direct bookings and long stays are in not_compared. A sale's price is comparable_gross_nightly over the nights it sold; suggestions compare on the 2-night basis. ${DEFINITION} Money is an estimate where marked.`,
    inputSchema: {
      property_id: z.number().int().optional(),
      weeks: z.number().int().min(1).max(52).optional().describe('Recent weeks of individual sales to include, default 6'),
    },
    annotations: read,
  }, async ({ property_id, weeks = 6 }, extra) => {
    const { properties } = await call(extra, { url: '/api/peers/analysis' });
    return ok(properties.filter((p) => !property_id || p.id === property_id).map((p) => ({ ...p, weeks: (p.weeks || []).slice(0, weeks) })));
  });

  tool('compare_prices', {
    title: 'Prices and occupancy against the competitors',
    description: `Per property, month by month for the coming months: how much of each competitor\'s calendar is sold versus yours, the benchmark and the peer median; and asking prices per night for coming weekends and weekdays (yours, each competitor\'s, and the median), with the Airbnb markup and average cleaning fee. Summary points list every tracked listing; a fully booked one is priced from the last price seen before its nights closed or its recent sales (estimated: true, price_source). Recent competitor sales included. ${DEFINITION}`,
    inputSchema: { property_id: z.number().int().optional() },
    annotations: read,
  }, async ({ property_id }, extra) => {
    const d = await call(extra, { url: '/api/peers' });
    // Each price with its labelled fields in place, and every tracked
    // listing on the chart, fully booked ones included (estimated).
    const merge = (cells, details) => cells.map((cell, i) => (cell ? { ...(details[i] || {}), ...cell, nightly_deprecated: 'use comparable_gross_nightly' } : null));
    const listing = ({ weekend_detail: wd = [], weekday_detail: dd = [], ...l }) => ({ ...l, weekend: merge(l.weekend || [], wd), weekday: merge(l.weekday || [], dd) });
    const keep = (p) => !property_id || p.id === property_id;
    return ok({
      ...d,
      basis: 'comparable_gross_nightly, cleaning over 2 nights, excl. guest service fee',
      properties: d.properties.filter(keep).map((p) => ({ ...p, own: p.own && listing(p.own), benchmark: p.benchmark && listing(p.benchmark), listings: (p.listings || []).map(listing) })),
      summary: (d.summary || []).filter(keep).map(({ all_points: all, points, ...sm }) => ({ ...sm, points: all || points })),
    });
  });

  tool('get_rates', {
    title: 'Nightly rates',
    description: `Your nightly base rates (price: the Smoobu base rate, before channel markup and without cleaning), minimum stays and availability per date as last read from Smoobu, and beside each the comparable_gross_nightly an Airbnb guest pays for a stay starting that day (the date's minimum stay unless stay_nights is given; each night's rate × (1 + markup), rounded up as Airbnb does, plus cleaning ÷ nights). ${DEFINITION}`,
    inputSchema: { property_id: z.number().int(), from: day.optional().describe('Default today'), to: day.optional().describe('Default 90 days ahead'), stay_nights: z.number().int().min(1).max(30).optional().describe('Stay length for the comparable price; default the date\'s minimum stay') },
    annotations: read,
  }, async ({ property_id, from = today(), to, stay_nights }, extra) => {
    const { rates } = await call(extra, { url: `/api/calendar/rates?${qs({ from, to: to || addDays(from, 90), stay_nights })}` });
    return ok(rates.filter((r) => r.property_id === property_id).map((r) => ({
      date: String(r.date).slice(0, 10), price: r.price, price_basis: r.price_basis, min_stay: r.min_stay, available: r.available,
      base_nightly: r.base_nightly, channel_nightly: r.channel_nightly, cleaning_per_night: r.cleaning_per_night,
      comparable_gross_nightly: r.comparable_gross_nightly, stay_nights: r.stay_nights, basis: r.basis,
    })));
  });

  tool('set_rates', {
    title: 'Change rates in Smoobu',
    description: 'Sets the nightly base rate (and optionally the minimum stay) for every night from `from` to `to` inclusive, in Smoobu — live, on every channel. Nights already booked are skipped; a rate below the property\'s minimum (base) price is refused. Confirm the dates and price with the user before calling.',
    inputSchema: {
      property_id: z.number().int(), from: day, to: day.optional().describe('Default: same as from'),
      price: z.number().positive().describe('Nightly Smoobu base rate in the property currency — before channel markup and without cleaning, not comparable_gross_nightly (use get_rates to see what it becomes for a guest)'),
      min_stay: z.number().int().min(1).max(30).optional().describe('Left out, minimum stays are not changed'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, async ({ property_id, from, to, price, min_stay }, extra) => ok(await call(extra, {
    method: 'PUT', url: `/api/properties/${property_id}/rates`, body: { from, to: to || from, price, min_stay },
  })));

  tool('quote_stay', {
    title: 'Quote a direct booking',
    description: `What a stay would cost on Airbnb and the direct price (10% below by default), whether the dates are free and meet the minimum stay. airbnb_price holds the labelled comparable fields for the stay (each night × (1 + markup) rounded up, plus cleaning ÷ nights); rates is the sum of Smoobu base rates, before markup. ${DEFINITION}`,
    inputSchema: { property_id: z.number().int(), check_in: day, check_out: day, discount_percent: z.number().min(0).max(50).optional() },
    annotations: read,
  }, async ({ property_id, check_in, check_out, discount_percent }, extra) => ok(await call(extra, {
    method: 'POST', url: '/api/payment-links/quote', body: { property_id, check_in, check_out, discount_percent },
  })));

  tool('create_payment_link', {
    title: 'Create a payment link',
    description: 'Creates a payment link for a direct booking: the guest pays the full amount through the property\'s payment account and the stay is booked in Smoobu once paid. Amount defaults to the quoted direct price. Returns the link to send the guest. Confirm the details with the user before calling.',
    inputSchema: {
      property_id: z.number().int(), check_in: day, check_out: day,
      first_name: z.string().min(1), last_name: z.string().optional(), email: z.string().email().optional(), phone: z.string().optional(),
      adults: z.number().int().min(1).optional(), children: z.number().int().min(0).optional(),
      amount: z.number().positive().optional().describe('Total in rand; default the quoted direct price'),
      note: z.string().optional(), hours: z.number().int().min(1).max(720).optional().describe('How long the link stays open'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (a, extra) => {
    const link = await call(extra, { method: 'POST', url: '/api/payment-links', body: a });
    return ok({ ...link, url: guestUrl(link.token) });
  });

  tool('list_conversations', {
    title: 'Guest conversations',
    description: 'Recent guest conversations from Smoobu (every channel), newest activity first: booking_id, guest first name, property, stay dates, channel, the last message\'s first words and time (Smoobu\'s clock, YYYY-MM-DD HH:MM:SS), who wrote it (last_from: guest, you, or null when Smoobu does not say) and needs_reply (the guest wrote last). unread is the app\'s own badge: a guest message nobody has opened in the app. Use read_conversation for the whole thread. Smoobu sends the automated arrival, day 2, checkout and review messages itself; they show here as yours.',
    inputSchema: {
      property_id: z.number().int().optional().describe('One property; all of yours if left out'),
      needs_reply: z.boolean().optional().describe('true: only conversations where the guest wrote last'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20'),
    },
    annotations: { ...read, openWorldHint: true },
  }, async ({ property_id, needs_reply, limit = 20 }, extra) => {
    const { threads } = await call(extra, { url: `/api/messages/threads?${qs({ property_id })}` });
    const rows = threads.map((t) => ({
      booking_id: t.booking_id, guest: firstName(t.guest_name), property_id: t.property_id, property: t.property,
      check_in: t.check_in, check_out: t.check_out, channel: t.channel,
      last_message: t.latest.text, last_at: t.latest.at, last_from: t.latest.from, needs_reply: t.latest.from === 'guest', unread: t.unread,
    })).filter((t) => !needs_reply || t.needs_reply);
    return ok({ count: rows.length, conversations: rows.slice(0, limit) });
  });

  tool('read_conversation', {
    title: 'Read a guest conversation',
    description: 'The whole conversation of one booking through Smoobu, oldest first, both directions (from: guest or you, at: Smoobu\'s clock), with the booking: property, stay dates, channel, status, adults and children, and for Airbnb a link to the conversation on Airbnb. A message Smoobu holds no text for (usually a photo) has text null. Reading here does not mark it read in the app.',
    inputSchema: { booking_id: bookingId },
    annotations: { ...read, openWorldHint: true },
  }, async ({ booking_id }, extra) => {
    const { booking, messages } = await call(extra, { url: `/api/messages/${booking_id}?peek=1` });
    const last = messages[messages.length - 1];
    return ok({ booking: stayOf(booking), needs_reply: Boolean(last && last.from === 'guest'), messages: messages.map(messageOf) });
  });

  tool('reply_to_guest', {
    title: 'Reply to a guest',
    description: 'Sends a message to the guest of one booking, in its Smoobu conversation — it reaches the guest at once through the channel they booked on (Airbnb, Booking.com, email) and cannot be taken back. Before calling, show the user the exact text you will send and the guest and booking it goes to, and call only once they have said yes to that text; if they change it, show it again. Plain text, at most 2000 characters. For replies the user asks for only: Smoobu sends the automated arrival, day 2, checkout and review messages itself. Returns the conversation as Smoobu now holds it.',
    inputSchema: {
      booking_id: bookingId,
      text: z.string().trim().min(1).max(2000).describe('The exact message the user approved, as it will reach the guest'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async ({ booking_id, text }, extra) => {
    const r = await call(extra, { method: 'POST', url: `/api/messages/${booking_id}`, body: { text } });
    return ok({
      sent: r.sent === true, booking: stayOf(r.booking), ...(r.warning ? { warning: r.warning } : {}),
      messages: r.messages ? r.messages.slice(-5).map(messageOf) : null,
    });
  });

  tool('list_auto_message_texts', {
    title: 'Texts in the automated messages',
    description: 'Smoobu sends the automated guest messages (booking confirmation, day before arrival, day 2, after checkout) from templates kept in Smoobu, and Smoobu\'s API cannot read or change a template or when it is sent — that is done in Smoobu itself. What can be changed from here are custom placeholders: named texts a template inserts (e.g. the Wi-Fi password, the key box code, parking directions), for the whole account, one property or one booking, with a translation per language. This lists them: id, key, value (the default text), applies_to (account, property or booking), translations, and whether you may change it. A placeholder only changes a message if its template uses that key.',
    inputSchema: { property_id: z.number().int().optional().describe('Only this property\'s (and account-wide) texts') },
    annotations: { ...read, openWorldHint: true },
  }, async ({ property_id }, extra) => ok(await call(extra, { url: `/api/auto-message-texts?${qs({ property_id })}` })));

  tool('set_auto_message_text', {
    title: 'Change a text in the automated messages',
    description: 'Changes one custom placeholder\'s text in Smoobu — its default, or one language\'s translation (locale) — so every automated message whose template uses it says the new text from then on, to every guest it applies to. Show the user the key, where it applies and the exact new text, and call only once they have said yes to it.',
    inputSchema: {
      id: z.number().int().positive().describe('From list_auto_message_texts'),
      value: z.string().max(2000).describe('The exact new text the user approved'),
      locale: z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/).optional().describe('A language code such as en or de to change only that translation; left out, the default text'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, async ({ id, value, locale }, extra) => ok(await call(extra, { method: 'PUT', url: `/api/auto-message-texts/${id}`, body: { value, locale } })));

  tool('add_auto_message_text', {
    title: 'Add a text for the automated messages',
    description: 'Adds a custom placeholder in Smoobu for one property (or, left out, the whole account). It changes no message until a template in Smoobu uses its key, which the user does in Smoobu itself; say so. Confirm the key, where it applies and the text with the user before calling.',
    inputSchema: {
      key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{1,49}$/).describe('e.g. wifi_password'),
      value: z.string().max(2000),
      property_id: z.number().int().optional().describe('Left out: the whole account'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (a, extra) => ok(await call(extra, { method: 'POST', url: '/api/auto-message-texts', body: a })));

  tool('get_next_booking_offer', {
    title: 'Next-booking offer',
    description: 'The invitation to book direct next time that Smoobu\'s automated messages insert through the [return_offer] placeholder: the discount percentage, the wording, the shared discount code and how often it was used, and the exact text each house\'s guests read. It reaches a guest only if a template in Smoobu contains [return_offer], which the user sets up in Smoobu itself. Admins only.',
    inputSchema: {},
    annotations: read,
  }, async (a, extra) => ok(await call(extra, { url: '/api/payment-links/return-offer' })));

  tool('set_next_booking_offer', {
    title: 'Change the next-booking offer',
    description: 'Sets the next-booking offer and writes it to Smoobu for every house that takes website bookings, so every automated message whose template contains [return_offer] says the new text from then on, to every guest. It sends no message itself. The text may use {house}, {percent}, {link} and {code} and must contain {link} or {code}; left out, the standard wording is used. A new shared code is made when the percentage changes or new_code is true, and the old code then stops working, including for guests who already received it. Show the user the percentage and the exact text and get a yes before calling. Admins only.',
    inputSchema: {
      percent: z.number().int().min(1).max(50),
      text: z.string().max(1200).optional().describe('The exact wording the user approved; left out, the standard wording'),
      new_code: z.boolean().optional().describe('true replaces the shared code; the old one stops working'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  }, async (a, extra) => ok(await call(extra, { method: 'POST', url: '/api/payment-links/return-offer', body: a })));

  tool('list_payment_links', {
    title: 'Payment links',
    description: 'Payment links and website bookings: guest, dates, amount, status (open, pending, booked, paid but not booked, expired, cancelled) and where each one came from.',
    inputSchema: { status: z.string().optional() },
    annotations: read,
  }, async ({ status }, extra) => {
    const { links } = await call(extra, { url: '/api/payment-links' });
    return ok(links.filter((l) => !status || l.status === status).map((l) => ({ ...l, amount_basis: 'total for the stay the guest pays directly, cleaning included', url: guestUrl(l.token) })));
  });

  registerPricing({ tool, call, ok, day, read });
  registerOperations({ tool, call, ok, qs, read });
  registerBookings({ tool, call, ok, day, read });
}

module.exports = { register };

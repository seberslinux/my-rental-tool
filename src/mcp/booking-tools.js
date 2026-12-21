/**
 * Claude's tools for changing a booking: a longer stay, its details, or
 * cancelling it.
 *
 * Each goes through the app's own route as the signed-in person, so the
 * rules are the app's (services/stay-extensions): any guest's stay can be
 * extended, but only a direct booking can be edited or cancelled. Every
 * one of these changes Smoobu, live, so each says to ask first.
 */

const { z } = require('zod');

const guestUrl = (token) => `${(process.env.PUBLIC_BASE_URL || process.env.APP_URL || '').replace(/\/$/, '')}/pay/${token}`;
/** A payment link as the tools give it: what to send, not the guest's details. */
const linkOf = (l) => ({
  id: l.id, url: guestUrl(l.token), status: l.status, check_in: l.check_in, check_out: l.check_out,
  amount: l.amount, currency: l.currency, expires_at: l.expires_at,
});

function registerBookings({ tool, call, ok, day, read }) {
  const bookingId = z.number().int().positive().describe('The booking\'s Smoobu id: booking_id from list_bookings, get_today or list_conversations');
  const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

  tool('quote_extension', {
    title: 'Quote a longer stay',
    description: 'What it would cost a guest to stay on until new_check_out, and whether those nights are free. Smoobu cannot move a booking\'s dates, so the extra nights become a second, direct booking that starts the day the current one ends — whatever channel the stay came through. amount is the suggested direct price for the extra nights (10% below the Airbnb price unless discount_percent says otherwise), with no cleaning fee because nobody cleans in between; the minimum stay does not apply. guest_has_email says whether a payment link can be sent without asking for an address.',
    inputSchema: { booking_id: bookingId, new_check_out: day, discount_percent: z.number().min(0).max(50).optional() },
    annotations: read,
  }, async ({ booking_id, new_check_out, discount_percent }, extra) => ok(await call(extra, {
    method: 'POST', url: `/api/bookings/${booking_id}/extension/quote`, body: { check_out: new_check_out, discount_percent },
  })));

  tool('extend_stay', {
    title: 'Extend a stay',
    description: 'Extends a guest\'s stay to new_check_out with a second, direct booking for the extra nights. pay "link" (default) makes a payment link to send the guest; the nights are booked in Smoobu only once it is paid, and are not held meanwhile. pay "paid" or "unpaid" books the nights in Smoobu at once — live on every channel\'s calendar — for a guest who has paid the host directly or will. amount defaults to the quote\'s. The clean moves to the new last day. Run quote_extension first and confirm the dates, the amount and how it is paid with the user before calling.',
    inputSchema: {
      booking_id: bookingId, new_check_out: day,
      pay: z.enum(['link', 'paid', 'unpaid']).optional(),
      amount: z.number().min(0).optional().describe('Total for the extra nights in rand; default the quoted amount'),
      email: z.string().email().optional().describe('Where the payment link\'s receipt goes, when the booking has no email'),
      note: z.string().optional(),
      hours: z.number().int().min(1).max(336).optional().describe('How long a payment link stays open; default 48'),
    },
    annotations: write,
  }, async ({ booking_id, new_check_out, ...rest }, extra) => {
    const out = await call(extra, { method: 'POST', url: `/api/bookings/${booking_id}/extension`, body: { check_out: new_check_out, ...rest } });
    return ok(out.mode === 'link' ? { mode: 'link', extends: out.extends, link: linkOf(out.link) } : out);
  });

  tool('update_booking', {
    title: 'Change a booking\'s details',
    description: 'Changes a direct booking in Smoobu: the number of adults or children, the guest\'s name, email or phone, the note, the arrival or departure time, the price, or whether it is paid. Fields left out are unchanged. It cannot change the dates (use extend_stay for a longer stay) or the property, and it refuses a booking that came through Airbnb, Booking.com or another channel — those are changed on the channel. Confirm the change with the user before calling.',
    inputSchema: {
      booking_id: bookingId,
      adults: z.number().int().min(1).max(20).optional(), children: z.number().int().min(0).max(20).optional(),
      guest_name: z.string().min(1).optional(), email: z.string().email().optional(), phone: z.string().optional(),
      note: z.string().optional(),
      arrival_time: z.string().regex(/^\d{2}:\d{2}$/).optional().describe('HH:MM, 24-hour'),
      departure_time: z.string().regex(/^\d{2}:\d{2}$/).optional().describe('HH:MM, 24-hour'),
      price: z.number().min(0).optional().describe('The stay\'s total in rand'),
      paid: z.boolean().optional(),
    },
    annotations: { ...write, idempotentHint: true },
  }, async ({ booking_id, ...changes }, extra) => ok(await call(extra, { method: 'PUT', url: `/api/bookings/${booking_id}`, body: changes })));

  tool('cancel_booking', {
    title: 'Cancel a direct booking',
    description: 'Cancels a direct booking in Smoobu. It cannot be undone: the nights go back on sale on every channel at once, and the cleaner is told the clean is off. It does not refund anything — paid_through_link is what the guest paid through a payment link, still to be refunded by the user in their payment account. It refuses a booking that came through a channel (cancel it there), a stay that has ended, and a stay that has an extension (cancel the extension first). Only call it when the user has said, for this booking, to cancel it.',
    inputSchema: { booking_id: bookingId },
    annotations: { ...write, destructiveHint: true },
  }, async ({ booking_id }, extra) => ok(await call(extra, { method: 'POST', url: `/api/bookings/${booking_id}/cancel` })));
}

module.exports = { registerBookings };

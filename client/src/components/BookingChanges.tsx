import React, { useState } from 'react';
import { Booking } from '../data/properties';

/**
 * Changing a stay from its sheet: a longer stay, or cancelling it.
 *
 * Smoobu cannot move a booking's dates, so staying on is a second, direct
 * booking for the extra nights — whatever channel the stay came through.
 * The server works out the price (no cleaning fee: nobody cleans in
 * between) and makes the booking; this only asks and shows the answer.
 */

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const rand = (n: number) => `R ${Math.round(n).toLocaleString('en-ZA')}`;
const pretty = (s: string) =>
  new Date(`${s}T00:00:00`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });

interface Quote {
  extra_nights: number;
  new_check_out: string;
  available: boolean;
  taken: string[];
  unpriced: string[];
  airbnb_total: number;
  discount_percent: number;
  amount: number;
  guest_has_email: boolean;
  payments_ready: boolean;
}

type Pay = 'link' | 'paid' | 'unpaid';

async function post(url: string, body?: unknown, method = 'POST') {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'That did not work');
  return data;
}

const button = 'w-full h-[44px] rounded-[10px] border border-[#DDDDDD] text-[14px] font-semibold text-[#222222] hover:bg-[#F7F7F7] disabled:opacity-50';
const primary = 'w-full h-[44px] rounded-[10px] bg-[#222222] text-white text-[14px] font-semibold disabled:opacity-50';
const input = 'w-full h-[44px] rounded-[10px] border border-[#DDDDDD] px-3 text-[14px] text-[#222222]';
const label = 'block text-[12px] font-semibold uppercase tracking-[0.3px] text-[#717171] mb-1';

export function ExtendStay({ booking, onChanged }: { booking: Booking; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const [checkOut, setCheckOut] = useState(ymd(addDays(booking.checkOut, 1)));
  const [quote, setQuote] = useState<Quote | null>(null);
  const [amount, setAmount] = useState('');
  const [pay, setPay] = useState<Pay>('link');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ mode: string; url?: string; check_out?: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const first = booking.name.split(' ')[0] || 'the guest';
  const base = `/api/bookings/${booking.smoobuId}/extension`;

  const getQuote = async (to: string) => {
    setCheckOut(to);
    setQuote(null);
    setError('');
    if (!to) return;
    setBusy(true);
    try {
      const q: Quote = await post(`${base}/quote`, { check_out: to });
      setQuote(q);
      setAmount(String(q.amount));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      const out = await post(base, {
        check_out: checkOut, amount: Number(amount), pay,
        ...(pay === 'link' && email ? { email } : {}),
      });
      setDone(out.mode === 'link' ? { mode: 'link', url: out.url } : { mode: 'booked', check_out: out.check_out });
      if (out.mode !== 'link' && onChanged) onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button onClick={() => { setOpen(true); getQuote(checkOut); }} className={`mt-3 ${button}`}>
        Extend stay
      </button>);
  }

  if (done) {
    return (
      <div className="mt-5 rounded-xl bg-[#F7F7F7] px-4 py-3">
        {done.mode === 'link' ?
        <>
            <p className="text-[14px] font-medium text-[#222222]">Payment link ready</p>
            <p className="text-[13px] text-[#717171] mt-0.5">
              Send it to {first}. The extra nights are booked once it is paid; they are not held until then.
            </p>
            <p className="mt-2 text-[13px] text-[#222222] break-all">{done.url}</p>
            <button
            onClick={() => { navigator.clipboard?.writeText(done.url || ''); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
            className={`mt-3 ${button}`}>
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </> :
        <>
            <p className="text-[14px] font-medium text-[#222222]">Stay extended</p>
            <p className="text-[13px] text-[#717171] mt-0.5">
              {first} now leaves on {done.check_out ? pretty(done.check_out) : 'the new date'}. The extra nights are a
              second booking in Smoobu, and the clean has moved to the new last day.
            </p>
          </>
        }
      </div>);
  }

  const blocked = quote && !quote.available;
  const needsEmail = pay === 'link' && quote && !quote.guest_has_email;
  const cannotPayByLink = pay === 'link' && quote && !quote.payments_ready;
  const ready = quote && quote.available && Number(amount) >= 0 && amount !== '' &&
    !(needsEmail && !email) && !cannotPayByLink;

  return (
    <div className="mt-5 rounded-xl border border-[#DDDDDD] px-4 py-4">
      <div className="flex items-center justify-between">
        <p className="text-[15px] font-semibold text-[#222222]">Extend stay</p>
        <button onClick={() => setOpen(false)} className="text-[13px] text-[#717171] underline underline-offset-2">Close</button>
      </div>
      <p className="text-[13px] text-[#717171] mt-1">
        The extra nights become a second, direct booking that starts on {pretty(ymd(booking.checkOut))}.
      </p>

      <label className={`${label} mt-4`} htmlFor="extend-checkout">New check-out</label>
      <input
        id="extend-checkout" type="date" className={input}
        min={ymd(addDays(booking.checkOut, 1))} value={checkOut}
        onChange={(e) => getQuote(e.target.value)} />

      {busy && !quote && <p className="mt-3 text-[13px] text-[#717171]">Checking the nights…</p>}

      {blocked &&
      <p className="mt-3 text-[13px] text-[#92400E]">
          {quote!.taken.length ?
        `Not free: ${quote!.taken.map(pretty).join(', ')} already taken.` :
        `No price in Smoobu for ${quote!.unpriced.map(pretty).join(', ')}.`}
        </p>
      }

      {quote && quote.available &&
      <>
          <p className="mt-3 text-[13px] text-[#717171]">
            {quote.extra_nights} extra night{quote.extra_nights === 1 ? '' : 's'}. On Airbnb they would
            cost {rand(quote.airbnb_total)}; {quote.discount_percent}% below that is {rand(quote.amount)}. No cleaning fee.
          </p>

          <label className={`${label} mt-4`} htmlFor="extend-amount">Amount for the extra nights (R)</label>
          <input
          id="extend-amount" type="number" min={0} step={10} inputMode="numeric" className={input}
          value={amount} onChange={(e) => setAmount(e.target.value)} />

          <p className={`${label} mt-4`}>How it is paid</p>
          <div className="space-y-2">
            {([
          ['link', 'Send a payment link', 'Booked once the guest has paid'],
          ['paid', 'Already paid to me', 'Booked now, marked paid'],
          ['unpaid', 'Will pay me later', 'Booked now, marked not paid']] as [Pay, string, string][]).
          map(([value, title, sub]) =>
          <label key={value} className="flex items-start gap-3 text-[14px] text-[#222222] cursor-pointer">
                <input type="radio" name="extend-pay" className="mt-1" checked={pay === value} onChange={() => setPay(value)} />
                <span>{title}<span className="block text-[13px] text-[#717171]">{sub}</span></span>
              </label>
          )}
          </div>

          {needsEmail &&
        <>
              <label className={`${label} mt-4`} htmlFor="extend-email">Guest's email, for the receipt</label>
              <input id="extend-email" type="email" className={input} value={email} onChange={(e) => setEmail(e.target.value)} />
            </>
        }
          {cannotPayByLink &&
        <p className="mt-3 text-[13px] text-[#92400E]">
              This property has no payment account connected, so a link cannot be paid. Book the nights directly instead.
            </p>
        }
        </>
      }

      {error && <p className="mt-3 text-[13px] text-[#C13515]">{error}</p>}

      <button onClick={confirm} disabled={!ready || busy} className={`mt-4 ${primary}`}>
        {busy && quote ? 'Working…' : pay === 'link' ? 'Create payment link' : `Book ${quote ? quote.extra_nights : ''} extra night${quote && quote.extra_nights === 1 ? '' : 's'} now`}
      </button>
    </div>);
}

/** Cancel a direct booking. Asked twice, because it cannot be undone. */
export function CancelBooking({ booking, onChanged }: { booking: Booking; onChanged?: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ paid_through_link: number | null } | null>(null);

  const cancel = async () => {
    setBusy(true);
    setError('');
    try {
      setResult(await post(`/api/bookings/${booking.smoobuId}/cancel`));
      if (onChanged) onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return (
      <p className="mt-5 text-[13px] text-[#717171] rounded-xl bg-[#F7F7F7] px-4 py-3">
        Booking cancelled. The nights are back on sale.
        {result.paid_through_link ? ` The guest paid ${rand(result.paid_through_link)} through a payment link; that is not refunded until you refund it in your payment account.` : ''}
      </p>);
  }

  if (!asking) {
    return (
      <button onClick={() => setAsking(true)} className="mt-5 w-full text-[13px] font-semibold text-[#C13515] underline underline-offset-2">
        Cancel this booking
      </button>);
  }

  return (
    // The question opens at the foot of the sheet, usually below the
    // fold: bring it into view, or the tap looks like it did nothing.
    <div ref={(el) => el?.scrollIntoView({ block: 'nearest' })} className="mt-5 rounded-xl border border-[#C13515] px-4 py-4">
      <p className="text-[14px] font-medium text-[#222222]">Cancel {booking.name.split(' ')[0]}'s booking?</p>
      <p className="text-[13px] text-[#717171] mt-1">
        It is cancelled in Smoobu and the nights go back on sale on every channel. This cannot be undone, and it does not refund anything.
      </p>
      {error && <p className="mt-2 text-[13px] text-[#C13515]">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button onClick={() => setAsking(false)} disabled={busy} className={button}>Keep it</button>
        <button onClick={cancel} disabled={busy} className="w-full h-[44px] rounded-[10px] bg-[#C13515] text-white text-[14px] font-semibold disabled:opacity-50">
          {busy ? 'Cancelling…' : 'Cancel booking'}
        </button>
      </div>
    </div>);
}

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { Property, dateKey, getRate } from '../data/properties';

/**
 * The open nights picked on the calendar, and what can be done with them.
 *
 * Every change goes to Smoobu first and is only drawn once Smoobu took
 * it, so each one is a second tap on a button that says what it does.
 */

const at = (iso: string) => new Date(`${iso}T00:00:00`);
const rand = (n: number) => `R${Math.round(n).toLocaleString('en-US')}`;
const say = (iso: string, month = true) => at(iso).toLocaleDateString('en-ZA', { day: 'numeric', ...(month ? { month: 'long' } : {}) });

async function send(url: string, method: string, body: unknown): Promise<{ error?: string; [k: string]: any }> {
  try {
    const res = await fetch(url, {
      method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    return res.ok ? out : { error: out.error || 'That did not work. Nothing was changed.' };
  } catch {
    return { error: 'No connection. Check the calendar before you try again.' };
  }
}

export function NightsPanel({ property, from, to, wholeGap, start = null, onClose, onChanged, onPaymentLink }: {
  property: Property;
  from: string;
  to: string;
  /** The nights fill the space between two stays, with nothing open beside them. */
  wholeGap: boolean;
  /** Opened from a button that already says what to do. */
  start?: 'price' | 'short' | null;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onPaymentLink: (propertyId: number, from: string, to: string) => void;
}) {
  const nights: string[] = [];
  for (const d = at(from); dateKey(d) <= to; d.setDate(d.getDate() + 1)) nights.push(dateKey(d));
  const rates = nights.map((n) => getRate(property.id, at(n)));
  const total = rates.reduce((t, r) => t + (r?.price || 0), 0);
  const min = Math.max(...rates.map((r) => r?.minStay || 1));
  const tooShort = wholeGap && min > nights.length && nights.length <= 6;
  const after = (() => { const d = at(to); d.setDate(d.getDate() + 1); return dateKey(d); })();

  const [doing, setDoing] = useState<'price' | 'block' | 'short' | null>(start === 'short' && !tooShort ? null : start);
  // Different prices have no one price to start from: offering the first
  // would put a Saturday at Friday's rate with a single tap.
  const prices = [...new Set(rates.map((r) => Math.round(r?.price || 0)))];
  const [price, setPrice] = useState(prices.length === 1 ? String(prices[0]) : '');
  const [minStay, setMinStay] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [blocked, setBlocked] = useState(false);

  const run = async (call: () => Promise<{ error?: string; [k: string]: any }>, said: (out: any) => string) => {
    setBusy(true);
    setError('');
    const out = await call();
    if (!out.error) await onChanged();
    setBusy(false);
    if (out.error) return setError(out.error);
    setDoing(null);
    setDone(said(out));
  };

  const count = `${nights.length} ${nights.length === 1 ? 'night' : 'nights'}`;
  const title = from === to ? say(from) : `${say(from, from.slice(0, 7) !== to.slice(0, 7))} to ${say(to)}`;
  const PRIMARY = 'h-11 px-4 rounded-[8px] bg-[#222222] text-white text-[14px] font-semibold disabled:opacity-50';
  const PLAIN = 'h-11 px-3.5 rounded-[8px] border border-[#D5D5D5] bg-white text-[#222222] text-[14px] font-semibold disabled:opacity-50';
  const INPUT = 'h-11 px-2.5 border border-[#D5D5D5] rounded-[8px] text-[16px] tabular-nums bg-white';
  const cancel = <button disabled={busy} onClick={() => { setDoing(null); setError(''); }} className={PLAIN}>Cancel</button>;

  return (
    <div className="fixed inset-x-0 bottom-[72px] lg:bottom-5 z-30 px-3 pointer-events-none">
      <section
        aria-label="Picked nights"
        className="pointer-events-auto max-w-[520px] mx-auto bg-white rounded-[12px] border border-[#EBEBEB] shadow-[0_6px_24px_rgba(0,0,0,0.14)] px-4 py-3.5">
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <p className="text-[15px] font-semibold text-[#222222]">{property.name}, {title}</p>
            <p className="text-[13px] text-[#666666]">
              {count}{blocked ? '' : ' open'}, {rand(total)}{nights.length > 1 ? ' in total' : ''}{min > 1 ? `. Minimum stay ${min} nights` : ''}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-11 h-11 -mt-2 -mr-3 flex items-center justify-center text-[#666666]">
            <X className="w-5 h-5" />
          </button>
        </div>

        {tooShort && !doing && !done &&
        <p className="mt-1 text-[13px] text-[#8A4B08]">Nobody can book this: the gap is shorter than the minimum stay.</p>
        }
        {error && <p role="alert" className="mt-2 text-[13px] text-[#991B1B]">{error}</p>}
        {done && <p role="status" className="mt-2 text-[13px] text-[#0F6E56]">{done}</p>}

        {!doing && !blocked &&
        <div className="flex flex-wrap gap-2 mt-3">
            {tooShort && !done &&
          <button onClick={() => { setDoing('short'); setDone(''); }} className={PRIMARY}>
                Allow {count}
              </button>
          }
            <button onClick={() => { setDoing('price'); setDone(''); }} className={tooShort && !done ? PLAIN : PRIMARY}>Change price</button>
            <button onClick={() => { setDoing('block'); setDone(''); }} className={PLAIN}>Block</button>
            <button onClick={() => onPaymentLink(property.id, from, after)} className={PLAIN}>Payment link</button>
          </div>
        }

        {doing === 'price' &&
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => send(`/api/properties/${property.id}/rates`, 'PUT', {
                from, to, price: Number(price), ...(minStay === '' ? {} : { min_stay: Number(minStay) }),
              }),
              (out) => `${out.nights} ${out.nights === 1 ? 'night' : 'nights'} set to ${rand(Number(price))}${out.skipped ? `, ${out.skipped} already booked` : ''}.`);
          }}>
            <div className="flex gap-3">
              <label className="text-[12px] text-[#666666]">Price a night
                <input autoFocus required type="number" inputMode="numeric" min={1} placeholder={prices.length > 1 ? 'Differs' : ''} value={price} onChange={(e) => setPrice(e.target.value)} className={`${INPUT} block w-[120px] mt-1`} />
              </label>
              <label className="text-[12px] text-[#666666]">Minimum stay
                <input type="number" inputMode="numeric" min={1} max={30} placeholder={String(min)} value={minStay} onChange={(e) => setMinStay(e.target.value)} className={`${INPUT} block w-[100px] mt-1`} />
              </label>
            </div>
            {prices.length > 1 &&
          <p className="mt-2 text-[13px] text-[#666666]">Now {rand(Math.min(...prices))} to {rand(Math.max(...prices))}. One price will apply to all {nights.length} nights.</p>
          }
            <div className="flex gap-2 mt-3">
              <button disabled={busy || !(Number(price) > 0)} className={PRIMARY}>{busy ? 'Sending…' : 'Change in Smoobu'}</button>
              {cancel}
            </div>
          </form>
        }

        {doing === 'block' &&
        <>
            <p className="mt-2 text-[13px] text-[#444444]">Nobody can book {nights.length === 1 ? 'this night' : `these ${count}`} on any channel until you open {nights.length === 1 ? 'it' : 'them'} again.</p>
            <div className="flex gap-2 mt-3">
              <button
              disabled={busy}
              onClick={() => run(
                () => send(`/api/properties/${property.id}/block`, 'POST', { from, to: after, reason: 'Blocked by the manager' }),
                () => { setBlocked(true); return 'Blocked. You can open it again from Home, under your properties.'; })}
              className={PRIMARY}>
                {busy ? 'Sending…' : `Block ${count}`}
              </button>
              {cancel}
            </div>
          </>
        }

        {doing === 'short' &&
        <>
            <p className="mt-2 text-[13px] text-[#444444]">Minimum stay goes from {min} to {nights.length}. The price stays the same.</p>
            <div className="flex gap-2 mt-3">
              <button
              disabled={busy}
              onClick={() => run(
                () => send('/api/home/short-stays', 'POST', { gaps: [{ property_id: property.id, date: from, nights: nights.length }] }),
                (out) => (out.changed || []).length ? 'Guests can book this gap now.' : 'Left alone: it is no longer open in Smoobu.')}
              className={PRIMARY}>
                {busy ? 'Sending…' : 'Change in Smoobu'}
              </button>
              {cancel}
            </div>
          </>
        }
      </section>
    </div>);

}

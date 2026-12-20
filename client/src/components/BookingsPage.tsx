import React, { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { apiGet } from '../data/session';

/**
 * Bookings: every stay in a list, each with what it is worth, what has
 * come in and what is still to come.
 *
 * The money is the Money page's: channel payouts on each channel's payout
 * rule, net of commission, bank charges and VAT; direct bookings from
 * their payment links, so a deposit's balance shows as due or overdue.
 */

type View = 'upcoming' | 'past' | 'due';
interface Row {
  booking_id: number; smoobu_id: number; property_id: number; property: string; guest: string; channel: string;
  check_in: string; check_out: string; nights: number; guests: number | null;
  total: number; net: number; paid: number; due: number;
  next: { date: string; amount: number; kind: 'payout' | 'payment' | 'deposit' | 'balance'; status: 'expected' | 'overdue' } | null;
  state: 'paid' | 'part' | 'due' | 'overdue';
}
interface List {
  currency: string; today: string; view: View;
  totals: { count: number; total: number; net: number; paid: number; due: number };
  bookings: Row[];
}

const CARD = 'bg-white rounded-[12px] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.03)]';
const COLOURS: Record<string, string> = { Airbnb: '#FF5A5F', 'Booking.com': '#003580', VRBO: '#1C4695', Direct: '#008A05' };
const VIEWS: { key: View; label: string }[] = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'past', label: 'Past' },
  { key: 'due', label: 'Money due' },
];

const money = (n: number, cur = 'ZAR') => `${cur === 'ZAR' ? 'R' : `${cur} `}${Math.round(n).toLocaleString('en-ZA')}`;
const short = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });

/** What is still to come, said plainly: who pays what, by when. */
function nextLine(r: Row, cur: string): string {
  if (!r.next) return '';
  const when = short(r.next.date);
  const amount = money(r.next.amount, cur);
  if (r.next.status === 'overdue') return `Balance ${amount} overdue since ${when}`;
  if (r.next.kind === 'payout') return `${r.channel} pays out ${amount} on ${when}`;
  if (r.next.kind === 'balance') return `Balance ${amount} due ${when}`;
  return `${amount} due ${when}`;
}

function StatePill({ r, cur }: { r: Row; cur: string }) {
  const styles = {
    paid: 'bg-[#E8F5E9] text-[#1B5E20]',
    part: 'bg-[#FFF8E1] text-[#7A4F01]',
    due: 'bg-[#F7F7F7] text-[#484848]',
    overdue: 'bg-[#FFEBEE] text-[#B71C1C]',
  }[r.state];
  const label = r.state === 'paid' ? (r.channel === 'Direct' ? 'Paid' : 'Paid out')
    : r.state === 'part' ? `${money(r.paid, cur)} paid`
      : r.state === 'overdue' ? 'Overdue' : 'To come';
  return <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${styles}`}>{label}</span>;
}

export function BookingsPage({ propertyId = 0, onOpenBooking }: { propertyId?: number; onOpenBooking?: (smoobuId: number) => void }) {
  const [view, setView] = useState<View>('upcoming');
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    let live = true;
    setData(null);
    const q = new URLSearchParams({ view });
    if (propertyId) q.set('property_id', String(propertyId));
    apiGet<List>(`/api/money/bookings?${q}`)
      .then((d) => { if (live) { setData(d); setError(''); } })
      .catch(() => { if (live) setError('Could not load the bookings.'); });
    return () => { live = false; };
  }, [view, propertyId]);

  const rows = useMemo(() => {
    const words = query.trim().toLowerCase();
    if (!data) return [];
    if (!words) return data.bookings;
    return data.bookings.filter((r) => `${r.guest} ${r.property} ${r.channel}`.toLowerCase().includes(words));
  }, [data, query]);

  const cur = data?.currency || 'ZAR';
  const sum = (k: 'total' | 'paid' | 'due') => rows.reduce((t, r) => t + r[k], 0);

  return (
    <div className="max-w-[900px] mx-auto px-4 py-4">
      <div className="flex gap-1 p-1 bg-[#F0F0F0] rounded-[10px] mb-3" role="tablist">
        {VIEWS.map((v) => (
          <button key={v.key} role="tab" aria-selected={view === v.key} onClick={() => setView(v.key)}
            className={`flex-1 h-[34px] rounded-[8px] text-[14px] font-semibold ${view === v.key ? 'bg-white text-[#222222] shadow-sm' : 'text-[#717171]'}`}>
            {v.label}
          </button>
        ))}
      </div>

      <div className="relative mb-3">
        <Search className="w-4 h-4 text-[#B0B0B0] absolute left-3 top-1/2 -translate-y-1/2" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a guest or house"
          aria-label="Find a guest or house"
          className="w-full h-[40px] pl-9 pr-3 rounded-[10px] border border-[#DDDDDD] text-[14px] bg-white" />
      </div>

      {error && <div className="text-[14px] text-[#C13515] py-2">{error}</div>}
      {!data && !error && <div className="text-[14px] text-[#717171] py-2">Loading…</div>}

      {data && (
        <>
          <div className="grid grid-cols-3 gap-2 mb-3">
            <div className={`${CARD} p-3`}>
              <div className="text-[12px] text-[#717171]">{rows.length === 1 ? '1 stay, worth' : `${rows.length} stays, worth`}</div>
              <div className="text-[18px] font-semibold tabular-nums">{money(sum('total'), cur)}</div>
            </div>
            <div className={`${CARD} p-3`}>
              <div className="text-[12px] text-[#717171]">Come in</div>
              <div className="text-[18px] font-semibold tabular-nums">{money(sum('paid'), cur)}</div>
            </div>
            <div className={`${CARD} p-3`}>
              <div className="text-[12px] text-[#717171]">Still to come</div>
              <div className={`text-[18px] font-semibold tabular-nums ${rows.some((r) => r.state === 'overdue') ? 'text-[#C13515]' : ''}`}>{money(sum('due'), cur)}</div>
            </div>
          </div>

          <div className={CARD}>
            {rows.length === 0 && (
              <div className="px-4 py-6 text-[14px] text-[#717171] text-center">
                {query ? 'No stay matches that.' : view === 'due' ? 'Nothing is owed. Every stay is paid.' : 'No stays here.'}
              </div>
            )}
            {rows.map((r, i) => (
              <button key={r.booking_id} onClick={() => onOpenBooking && onOpenBooking(r.smoobu_id)}
                className={`w-full text-left flex items-start gap-3 px-4 py-3 active:bg-[#F7F7F7] ${i > 0 ? 'border-t border-[#F0F0F0]' : ''}`}>
                <span className="mt-[6px] w-[8px] h-[8px] rounded-full shrink-0" style={{ background: COLOURS[r.channel] || '#B0B0B0' }}
                  aria-label={r.channel} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="flex-1 truncate text-[15px] font-semibold text-[#222222]">{r.guest || 'Guest'}</span>
                    <span className="shrink-0 text-[15px] font-semibold tabular-nums text-[#222222]">{money(r.total, cur)}</span>
                  </div>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="flex-1 truncate text-[12px] text-[#717171]">
                      {r.property} · {short(r.check_in)} – {short(r.check_out)} · {r.nights} {r.nights === 1 ? 'night' : 'nights'}
                      {r.guests ? ` · ${r.guests} ${r.guests === 1 ? 'guest' : 'guests'}` : ''} · {r.channel}
                    </span>
                    <StatePill r={r} cur={cur} />
                  </div>
                  {r.next && (
                    <div className={`text-[12px] mt-0.5 ${r.next.status === 'overdue' ? 'text-[#C13515] font-semibold' : 'text-[#484848]'}`}>
                      {nextLine(r, cur)}
                    </div>
                  )}
                  {r.channel !== 'Direct' && r.state === 'paid' && (
                    <div className="text-[12px] text-[#484848] mt-0.5">{money(r.paid, cur)} paid out, after fees</div>
                  )}
                </div>
              </button>
            ))}
          </div>
          <p className="text-[12px] text-[#B0B0B0] mt-2">
            Channel payouts are expected on each channel's payout rule, set on the Money page.
          </p>
        </>
      )}
    </div>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { ChannelType, shortHouse } from '../data/properties';
import { apiGet } from '../data/session';
import { ChannelIcon } from './ChannelIcon';

/**
 * Bookings: every stay by month, with what you keep from it.
 *
 * The money is the Money page's: channel payouts net of commission, bank
 * charges and VAT; direct bookings from their payment links, so a
 * deposit's balance shows when it is late. What is still to come has its
 * own view, "Money due".
 */

export type BookingsView = 'upcoming' | 'past' | 'due';
interface Row {
  booking_id: number; smoobu_id: number; property_id: number; property: string; guest: string; channel: string;
  check_in: string; check_out: string; nights: number; guests: number | null;
  total: number; net: number; paid: number; due: number;
  next: { date: string; amount: number; kind: 'payout' | 'payment' | 'deposit' | 'balance'; status: 'expected' | 'overdue' } | null;
  state: 'paid' | 'part' | 'due' | 'overdue';
}
interface List { currency: string; today: string; view: BookingsView; bookings: Row[] }

const VIEWS: { key: BookingsView; label: string }[] = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'past', label: 'Past' },
  { key: 'due', label: 'Money due' },
];
const TYPES: Record<string, ChannelType> = { Airbnb: 'airbnb', 'Booking.com': 'bcom', VRBO: 'vrbo', Direct: 'direct' };

const money = (n: number, cur = 'ZAR') => `${cur === 'ZAR' ? 'R' : `${cur} `}${Math.round(n).toLocaleString('en-US')}`;
const at = (iso: string) => new Date(`${iso}T12:00:00`);
// Built by hand: en-ZA writes "04 Jan".
const short = (iso: string) => `${at(iso).getDate()} ${at(iso).toLocaleDateString('en-ZA', { month: 'short' })}`;
/** "22 to 26 Dec", or "27 Dec to 5 Jan" over a month end. */
const dates = (a: string, b: string) => `${a.slice(0, 7) === b.slice(0, 7) ? at(a).getDate() : short(a)} to ${short(b)}`;

/** What is still to come, said plainly: who pays what, by when. */
function nextLine(r: Row, cur: string): string {
  if (!r.next) return '';
  const when = short(r.next.date);
  if (r.next.status === 'overdue') return `Balance ${money(r.next.amount, cur)} overdue since ${when}`;
  if (r.next.kind === 'payout') return `${r.channel === 'VRBO' ? 'Vrbo' : r.channel} pays out on ${when}`;
  return `${r.next.kind === 'balance' ? 'Balance due' : 'Due'} ${when}`;
}

/** Upcoming, past or money due. Sits in the top bar on a phone. */
export function BookingsFilter({ view, onChange, className = '' }: { view: BookingsView; onChange: (v: BookingsView) => void; className?: string }) {
  return (
    <div className={`relative ${className}`}>
      <select
        aria-label="Which bookings"
        value={view}
        onChange={(e) => onChange(e.target.value as BookingsView)}
        className="appearance-none w-full h-11 bg-[#F7F7F7] text-[15px] font-medium text-[#222222] rounded-[8px] pl-3 pr-9 border border-[#EBEBEB]">
        {VIEWS.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
      </select>
      <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#222222] pointer-events-none" strokeWidth={1.75} />
    </div>);

}

export function BookingsPage({ propertyId = 0, houses, view, query = '', onOpenBooking }: {
  propertyId?: number;
  /** Every house, so two that end alike keep their full names. */
  houses: { name: string }[];
  view: BookingsView;
  query?: string;
  onOpenBooking?: (smoobuId: number) => void;
}) {
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState('');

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

  const cur = data?.currency || 'ZAR';
  const groups = useMemo(() => {
    const words = query.trim().toLowerCase();
    const rows = (data?.bookings || []).filter((r) => `${r.guest} ${r.property} ${r.channel}`.toLowerCase().includes(words));
    if (view === 'past') rows.sort((a, b) => b.check_in.localeCompare(a.check_in));
    const year = data?.today.slice(0, 4);
    const out: { title: string; rows: Row[] }[] = [];
    rows.forEach((r) => {
      const day = view === 'due' && r.next ? r.next.date : r.check_in;
      const title = view === 'due' && r.state === 'overdue' ? 'Overdue'
        : at(day).toLocaleDateString('en-ZA', { month: 'long', ...(view === 'past' && day.slice(0, 4) !== year ? { year: 'numeric' } : {}) });
      if (out[out.length - 1]?.title !== title) out.push({ title, rows: [] });
      out[out.length - 1].rows.push(r);
    });
    return out;
  }, [data, query, view]);

  if (error) return <p className="text-[14px] text-[#8A4B08] py-4">{error}</p>;
  if (!data) return <p className="text-[14px] text-[#666666] py-4">Loading…</p>;
  if (groups.length === 0) {
    return (
      <p className="text-[14px] text-[#666666] py-8 text-center">
        {query ? 'No stay matches that.' : view === 'due' ? 'Nothing is owed. Every stay is paid.' : 'No stays here.'}
      </p>);

  }

  const all = groups.flatMap((g) => g.rows);
  const sum = (k: 'net' | 'paid' | 'due') => money(all.reduce((t, r) => t + r[k], 0), cur);
  return (
    <>
      {groups.map((g) =>
      <section key={`${g.title}${g.rows[0].booking_id}`} className="mb-[22px]">
          <div className="flex justify-between items-baseline gap-3 pt-2 pb-2">
            <h2 className="text-[15px] font-semibold text-[#222222]">{g.title}</h2>
            <span className="text-[13px] text-[#666666]">{view === 'due' ? 'Still to come' : 'What you keep'}</span>
          </div>
          <div className="bg-white border border-[#EBEBEB] rounded-[12px] overflow-hidden">
            {g.rows.map((r, i) => {
            const priced = r.total > 0 || r.net > 0;
            const late = r.state === 'overdue';
            return (
              <button
                key={r.booking_id}
                onClick={() => onOpenBooking && onOpenBooking(r.smoobu_id)}
                className={`w-full text-left flex gap-3 items-center px-4 py-3 text-[#222222] hover:bg-[#FAFAFA] ${i ? 'border-t border-[#F0F0F0]' : ''}`}>
                  <ChannelIcon type={TYPES[r.channel] || 'direct'} size={32} />
                  <span className="flex-1 min-w-0">
                    <span className="block truncate text-[15px] leading-[21px] font-medium">{(r.guest || 'Guest').split(' ')[0]}</span>
                    <span className="block text-[13px] leading-[18px] text-[#666666] mt-0.5">
                      {shortHouse(r.property, houses)}, {dates(r.check_in, r.check_out)}, {r.nights} {r.nights === 1 ? 'night' : 'nights'}
                    </span>
                    {!priced && <span className="block text-[13px] leading-[18px] text-[#8A4B08] mt-0.5">Price missing in Smoobu</span>}
                    {priced && (late || view === 'due') &&
                  <span className={`block text-[13px] leading-[18px] mt-0.5 ${late ? 'text-[#8A4B08]' : 'text-[#666666]'}`}>{nextLine(r, cur)}</span>
                  }
                  </span>
                  {priced && <span className="text-[15px] font-semibold whitespace-nowrap tabular-nums">{money(view === 'due' ? r.due : r.net, cur)}</span>}
                  <ChevronRight className="w-4 h-4 shrink-0 text-[#8A8A8A]" strokeWidth={1.75} />
                </button>);

          })}
          </div>
        </section>
      )}
      <p className="text-[13px] leading-[18px] text-[#666666]">
        {all.length === 1 ? '1 stay' : `${all.length} stays`}. You keep {sum('net')}: {sum('paid')} has come in and {sum('due')} is still to come.
      </p>
    </>);

}

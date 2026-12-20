import React, { useCallback, useEffect, useState } from 'react';
import { apiGet } from '../data/session';

/**
 * Money: what is coming in and when, then what came in each month.
 *
 * Channel payouts are expected on each channel's payout rule (Smoobu does
 * not say when Airbnb or Booking.com actually paid), net of commission,
 * bank charges and VAT. Direct bookings come from their payment links, so
 * a deposit's balance can be overdue.
 */

type Channel = 'Airbnb' | 'Booking.com' | 'VRBO';
interface Rule { from: 'check_in' | 'check_out'; days: number; }
interface Payout {
  date: string; property: string; property_id: number; guest: string; channel: string;
  check_in: string; check_out: string; amount: number; status: 'received' | 'expected' | 'overdue';
  kind: 'payout' | 'payment' | 'deposit' | 'balance'; booking_id: number;
}
interface Month { month: string; Airbnb: number; 'Booking.com': number; VRBO: number; Direct: number; total: number; }
interface Overview {
  currency: string; today: string; rules: Record<Channel, Rule>;
  totals: { overdue: number; next_7: number; next_14: number; next_30: number; this_month: number };
  upcoming: Payout[]; months: Month[];
}

const CARD = 'bg-white rounded-[12px] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.03)]';
const SECTION = 'text-[12px] font-semibold uppercase tracking-[0.5px] text-[#B0B0B0] pb-2';
const CHANNELS: Channel[] = ['Airbnb', 'Booking.com', 'VRBO'];
const COLOURS: Record<string, string> = { Airbnb: '#FF5A5F', 'Booking.com': '#003580', VRBO: '#1C4695', Direct: '#008A05' };

const money = (n: number, cur = 'ZAR') => `${cur === 'ZAR' ? 'R' : `${cur} `}${Math.round(n).toLocaleString('en-ZA')}`;
const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
const monthName = (ym: string) => new Date(`${ym}-15T12:00:00`).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' });
const what = (p: Payout) => (p.kind === 'balance' ? 'Balance' : p.kind === 'deposit' ? 'Deposit' : p.kind === 'payment' ? 'Paid direct' : 'Payout');

function Tile({ label, value, tone }: { label: string; value: string; tone?: 'bad' }) {
  return (
    <div className={`${CARD} p-3`}>
      <div className="text-[12px] text-[#717171]">{label}</div>
      <div className={`text-[20px] font-semibold tabular-nums ${tone === 'bad' ? 'text-[#C13515]' : 'text-[#222222]'}`}>{value}</div>
    </div>
  );
}

function Rules({ rules, onSaved }: { rules: Record<Channel, Rule>; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(rules);
  const [note, setNote] = useState('');
  useEffect(() => setDraft(rules), [rules]);
  const save = async () => {
    setNote('');
    const res = await fetch('/api/money/rules', {
      method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(j.error || 'Could not save'); return; }
    setNote('Saved'); onSaved();
  };
  return (
    <div className="text-[13px] text-[#717171] mt-3">
      <button onClick={() => setOpen(!open)} className="underline">{open ? 'Close' : 'When each channel pays out'}</button>
      {open && (
        <div className={`${CARD} p-3 mt-2 grid gap-2`}>
          {CHANNELS.map((c) => (
            <div key={c} className="flex items-center gap-2 flex-wrap text-[14px] text-[#222222]">
              <span className="w-[100px]">{c}</span>
              <input type="number" min={0} max={60} value={draft[c].days} aria-label={`${c} days`}
                onChange={(e) => setDraft({ ...draft, [c]: { ...draft[c], days: Number(e.target.value) } })}
                className="w-[64px] h-[32px] px-2 border border-[#DDDDDD] rounded-[8px]" />
              <span>days after</span>
              <select value={draft[c].from} aria-label={`${c} counted from`}
                onChange={(e) => setDraft({ ...draft, [c]: { ...draft[c], from: e.target.value as Rule['from'] } })}
                className="h-[32px] px-2 border border-[#DDDDDD] rounded-[8px] bg-white">
                <option value="check_in">check-in</option>
                <option value="check_out">check-out</option>
              </select>
            </div>
          ))}
          <div className="flex items-center gap-3">
            <button onClick={save} className="px-4 h-[32px] rounded-[8px] bg-[#222222] text-white text-[14px] font-semibold">Save</button>
            <span>{note}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export function MoneyPage({ propertyId = 0, isAdmin = false }: { propertyId?: number; isAdmin?: boolean }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    apiGet<Overview>(`/api/money${propertyId ? `?property_id=${propertyId}` : ''}`)
      .then((d) => { setData(d); setError(''); })
      .catch(() => setError('Could not load the money overview.'));
  }, [propertyId]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className="p-4 text-[14px] text-[#C13515]">{error}</div>;
  if (!data) return <div className="p-4 text-[14px] text-[#717171]">Loading…</div>;
  const cur = data.currency;

  // The payouts to come, grouped by the week they land in.
  const weeks: { label: string; items: Payout[] }[] = [];
  for (const p of data.upcoming) {
    const label = p.status === 'overdue' ? 'Overdue'
      : p.date <= addDays(data.today, 7) ? 'Next 7 days'
      : p.date <= addDays(data.today, 14) ? 'In 8 to 14 days'
      : p.date <= addDays(data.today, 30) ? 'In 15 to 30 days' : 'Later';
    let w = weeks.find((x) => x.label === label);
    if (!w) { w = { label, items: [] }; weeks.push(w); }
    w.items.push(p);
  }
  const order = ['Overdue', 'Next 7 days', 'In 8 to 14 days', 'In 15 to 30 days', 'Later'];
  weeks.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));

  return (
    <div className="max-w-[900px] mx-auto px-4 py-4">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mb-2">
        <Tile label="Overdue" value={money(data.totals.overdue, cur)} tone={data.totals.overdue > 0 ? 'bad' : undefined} />
        <Tile label="Next 7 days" value={money(data.totals.next_7, cur)} />
        <Tile label="Next 14 days" value={money(data.totals.next_14, cur)} />
        <Tile label="Next 30 days" value={money(data.totals.next_30, cur)} />
        <Tile label="In this month" value={money(data.totals.this_month, cur)} />
      </div>
      <div className="text-[12px] text-[#717171] mb-5">
        Net of commission, bank charges and VAT. Channel dates are expected from each channel's payout timing, not read from the bank.
        {isAdmin && <Rules rules={data.rules} onSaved={load} />}
      </div>

      <div className={SECTION}>Coming in</div>
      <div className={`${CARD} overflow-hidden mb-6`}>
        {weeks.length === 0 && <div className="p-4 text-[14px] text-[#717171]">Nothing expected in the next 90 days.</div>}
        {weeks.map((w) => (
          <div key={w.label}>
            <div className={`px-4 py-2 text-[12px] font-semibold ${w.label === 'Overdue' ? 'text-[#C13515] bg-[#FFF5F5]' : 'text-[#717171] bg-[#F7F7F7]'}`}>
              {w.label} · {money(w.items.reduce((s, p) => s + p.amount, 0), cur)}
            </div>
            {w.items.map((p, i) => (
              <div key={`${p.booking_id}-${p.kind}-${i}`} className="flex items-center gap-3 px-4 py-2.5 border-t border-[#F0F0F0] text-[14px]">
                <span className="w-[92px] shrink-0 text-[#717171] tabular-nums">{day(p.date)}</span>
                <span className="w-[8px] h-[8px] rounded-full shrink-0" style={{ background: COLOURS[p.channel] || '#B0B0B0' }} />
                <div className="flex-1 min-w-0">
                  <div className="truncate text-[#222222]">{p.guest || 'Guest'} · {p.property}</div>
                  <div className="text-[12px] text-[#717171]">{what(p)} · {p.channel} · stay {day(p.check_in)} to {day(p.check_out)}</div>
                </div>
                <span className={`tabular-nums font-semibold ${p.status === 'overdue' ? 'text-[#C13515]' : 'text-[#222222]'}`}>{money(p.amount, cur)}</span>
              </div>
            ))}
          </div>
        ))}
      </div>

      <div className={SECTION}>Came in, by month</div>
      <div className={`${CARD} overflow-x-auto`}>
        <table className="w-full text-[14px]">
          <thead>
            <tr className="text-[12px] text-[#717171] text-right">
              <th className="text-left px-4 py-2 font-normal">Month</th>
              {[...CHANNELS, 'Direct'].map((c) => <th key={c} className="px-3 py-2 font-normal">{c}</th>)}
              <th className="px-4 py-2 font-normal">Total</th>
            </tr>
          </thead>
          <tbody>
            {data.months.map((m) => (
              <tr key={m.month} className="border-t border-[#F0F0F0] text-right tabular-nums">
                <td className="text-left px-4 py-2">{monthName(m.month)}</td>
                {[...CHANNELS, 'Direct'].map((c) => <td key={c} className="px-3 py-2 text-[#717171]">{m[c as keyof Month] ? money(Number(m[c as keyof Month]), cur) : '–'}</td>)}
                <td className="px-4 py-2 font-semibold">{money(m.total, cur)}</td>
              </tr>
            ))}
            {data.months.length === 0 && <tr><td colSpan={6} className="px-4 py-3 text-[#717171]">Nothing yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function addDays(ymd: string, n: number) {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

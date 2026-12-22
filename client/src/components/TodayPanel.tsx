import React, { useCallback, useEffect, useState } from 'react';
import { LogIn, LogOut, AlertCircle, ArrowRight, RefreshCw, ShoppingCart, ChevronDown, ChevronRight, Brush, Wrench, Wallet, MessageCircle } from 'lucide-react';
import { apiGet, Unauthorized } from '../data/session';
import { PropertyRows, PropertyRow } from './PropertyRows';
import { RevenueAdvice } from './RevenueAdvice';
import { HomeOutlook } from './HomeOutlook';

/**
 * Home: your day first, then how you are doing.
 *
 *   Guests waiting      who wrote and has had no answer
 *   Coming up           who arrives and leaves, and who cleans
 *   House jobs          cleans, faults, money to collect
 *   Your properties     who is in each house now
 *   How you are doing   against last year and similar places
 *   Worth changing      three things at most
 *   Still to sell       the nights nobody has bought yet
 *
 * There is no list of warnings. "Needs you" was mostly a cleaner who does
 * not use the app and settings somebody had already decided on, and a list
 * that is usually wrong is one people stop reading. What was real in it
 * sits with the thing it is about: a clean with nobody on it is on that
 * departure, an open fault is on the next arrival.
 *
 * The day comes from one call. Waiting guests and the outlook come from
 * two slower ones, so neither can hold up the list of arrivals.
 */

interface Need {key: string;action: {property_id?: number;date?: string;};}
interface Risk {key: string;tone: 'red' | 'amber';text: string;nav?: string;}
interface House {
  cleans: number;cleans_until: string | null;
  faults: {id: number;title: string;property: string;}[];
}
interface HolidaySoon {
  name: string;label: string;kind: 'public' | 'school';
  start: string;end: string;days_away: number;
}
interface Money {
  holidays: HolidaySoon[];
  open_nights_30: number;occupancy_30: number;booked_revenue_30: number;
  /** What the arrivals leave after the channel's cut. */
  kept_30?: number;
  /** Taken off sale: not sold, and not sellable either. */
  blocked_nights_30?: number;
}
interface Supply {
  id: number;property: string | null;item: string;amount: string;
  notes: string;who: string | null;asked: string;
}
interface UpcomingRow {
  key: string;kind: 'in' | 'out';when: string;date: string;
  guest: string;property: string;property_id: number;
  cleaner: {name: string;status: string;} | null;
  time?: string;smoobu_id?: number;nights?: number;guests?: number | null;
  faults?: string[];
  /** Arriving with no clean arranged since the last guests left. */
  no_clean?: boolean;
}
interface Waiting {
  booking_id: number;guest_name: string;property: string;
  check_in: string | null;check_out: string | null;
  latest: {id: number;text: string;at: string | null;};
}

export const CARD = 'bg-white rounded-[12px] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.03)]';
export const HEADING = 'text-[12px] font-semibold uppercase tracking-[0.5px] text-[#8A8A8A] pb-2';
const LINE = 'border-t border-[#F0F0F0]';
/** Rows of Coming up before the rest folds away. */
const FIRST_ROWS = 3;

const day = (s: string) => new Date(`${s}T00:00:00`);
const shortDay = (s: string) => day(s).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
const rand = (n: number) => `R${Math.round(n).toLocaleString('en-US')}`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const first = (name: string) => name.trim().split(/\s+/)[0] || 'Guest';

/** "asked at 14:52", or the day once it is not today. */
function wrote(at: string | null) {
  const d = at ? new Date(at.replace(' ', 'T')) : null;
  if (!d || Number.isNaN(d.getTime())) return 'wrote';
  if (d.toDateString() === new Date().toDateString()) {
    return `wrote at ${d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}`;
  }
  return `wrote on ${d.toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' })}`;
}

function stayOf(w: Waiting) {
  if (!w.check_in || !w.check_out) return w.property;
  const today = new Date().toISOString().slice(0, 10);
  if (w.check_out < today) return `${w.property} · left ${shortDay(w.check_out)}`;
  if (w.check_in <= today) return `${w.property} · staying until ${shortDay(w.check_out)}`;
  return `${w.property} · arrives ${shortDay(w.check_in)}`;
}

/** By day, because that is how it is planned. Departures come first: the clean happens between. */
function groupByDay(rows: UpcomingRow[]) {
  const out: {date: string;label: string;rows: UpcomingRow[];}[] = [];
  for (const r of rows) {
    let g = out.find((x) => x.date === r.date);
    if (!g) {
      const label = r.when === 'today' || r.when === 'already left' ? 'Today' :
      r.when === 'tomorrow' ? 'Tomorrow' :
      day(r.date).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'short' });
      g = { date: r.date, label, rows: [] };
      out.push(g);
    }
    g.rows.push(r);
  }
  return out;
}

export function TodayPanel({ onGoToDay, onNeedsChange, onNavigate, propertyId = 0, onOpenBooking, onOpenRates }: {
  onGoToDay?: (propertyId: number, date: string) => void;
  /** The property picked at the top of Home. */
  propertyId?: number;
  /** Open a booking's own sheet, by Smoobu id. */
  onOpenBooking?: (smoobuId: number) => void;
  /** Open the rates of one property. */
  onOpenRates?: (propertyId: number) => void;
  /** How many things need somebody, for the tab badge. */
  onNeedsChange?: (count: number | null) => void;
  /** Somewhere to send a row that is not about a particular day. */
  onNavigate?: (tab: string) => void;
}) {
  const [needs, setNeeds] = useState<Need[]>([]);
  const [supplies, setSupplies] = useState<Supply[]>([]);
  const [properties, setProperties] = useState<PropertyRow[]>([]);
  const [upcoming, setUpcoming] = useState<UpcomingRow[] | null>(null);
  const [money, setMoney] = useState<Money | null>(null);
  const [house, setHouse] = useState<House | null>(null);
  const [balances, setBalances] = useState<Risk[]>([]);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [waitingFailed, setWaitingFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
  const only = propertyId ? `?property_id=${propertyId}` : '';

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{
        needs: Need[];properties: PropertyRow[];upcoming: UpcomingRow[];money: Money | null;
        supplies: Supply[];summary: {risks: Risk[];} | null;house?: House;
      }>(`/api/dashboard/today${only}`);
      setNeeds(data.needs || []);
      setSupplies(data.supplies || []);
      setProperties(data.properties || []);
      setUpcoming(data.upcoming || []);
      setMoney(data.money || null);
      setHouse(data.house || null);
      setBalances((data.summary?.risks || []).filter((r) => r.key.startsWith('balance:')));
      setFailed(false);
    } catch (e) {
      // Not knowing what is coming is not the same as nothing coming, and
      // must not be drawn as a quiet day.
      if (!(e instanceof Unauthorized)) setFailed(true);
    }
  }, [only]);

  const loadWaiting = useCallback(async () => {
    try {
      const d = await apiGet<{waiting: Waiting[];}>(`/api/home/waiting${only}`);
      setWaiting(d.waiting || []);
      setWaitingFailed(false);
    } catch (e) {
      if (!(e instanceof Unauthorized)) setWaitingFailed(true);
    }
  }, [only]);

  useEffect(() => { setShowAll(false); load(); loadWaiting(); }, [load, loadWaiting]);

  // The badge: guests waiting, cleans in the next two days with nobody on
  // them, and balances past their date. Only from the whole picture, since
  // the badge itself is not filtered by property.
  useEffect(() => {
    if (!onNeedsChange || propertyId) return;
    onNeedsChange(failed ? null :
    waiting.length + needs.filter((n) => n.key.startsWith('unstaffed:')).length + balances.filter((b) => b.tone === 'red').length);
  }, [needs, waiting, balances, failed, onNeedsChange, propertyId]);

  const settle = async (w: Waiting) => {
    setBusy(`waiting:${w.booking_id}`);
    setError('');
    const res = await fetch(`/api/home/waiting/${w.booking_id}/settled`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ message_id: w.latest.id }),
    }).catch(() => null);
    setBusy(null);
    if (!res || !res.ok) { setError('Could not save that. Try again.'); return; }
    setWaiting((list) => list.filter((x) => x.booking_id !== w.booking_id));
  };

  const bought = async (s: Supply) => {
    setBusy(`supply:${s.id}`);
    setError('');
    const res = await fetch(`/api/supplies/${s.id}/purchased`, { method: 'PATCH', credentials: 'same-origin' }).catch(() => null);
    setBusy(null);
    if (!res || !res.ok) { setError('Could not tick that off. Try again.'); return; }
    load();
  };

  const rows = upcoming || [];
  const shown = showAll || rows.length <= FIRST_ROWS + 1 ? rows : rows.slice(0, FIRST_ROWS);
  const rest = rows.slice(shown.length);
  // An arrival nobody is cleaning for, unless the departure before it is
  // on the list and already says so.
  const unclean = (b: UpcomingRow) => b.kind === 'in' && b.no_clean &&
  !rows.some((o) => o.kind === 'out' && !o.cleaner && o.property_id === b.property_id && o.date <= b.date);

  const jobs = [
  ...(house && house.cleans > 0 ? [{
    key: 'cleans', Icon: Brush, title: 'Cleaners', nav: 'cleaners',
    text: `${plural(house.cleans, 'clean')} until ${house.cleans_until ? day(house.cleans_until).toLocaleDateString('en-ZA', { weekday: 'long' }) : 'next week'}` }] : []),
  ...(house && house.faults.length > 0 ? [{
    key: 'faults', Icon: Wrench, title: 'To do', nav: 'todo',
    text: `${house.faults.length} open: ${house.faults[0].title}, ${house.faults[0].property}${house.faults.length > 1 ? ` and ${house.faults.length - 1} more` : ''}` }] : []),
  ...balances.map((b) => ({ key: b.key, Icon: Wallet, title: 'Balance to collect', nav: b.nav || 'direct', text: b.text }))];

  const open30 = money ? Math.max(0, money.open_nights_30 - (money.blocked_nights_30 || 0)) : 0;

  return (
    <>
      {error && <p role="alert" className="mb-3 text-[13px] text-[#991B1B]">{error}</p>}

      {(waiting.length > 0 || waitingFailed) &&
      <section className="mb-6">
          <h2 className={HEADING}>{waiting.length > 0 ? `${plural(waiting.length, 'guest')} waiting for an answer` : 'Guests waiting'}</h2>
          <div className={`${CARD} overflow-hidden`}>
            {waitingFailed && waiting.length === 0 ?
          <div className="px-4 py-3 flex items-center gap-2">
                <MessageCircle className="w-4 h-4 text-[#717171] shrink-0" />
                <span className="flex-1 text-[14px] text-[#717171]">Could not check your messages.</span>
                <button onClick={loadWaiting} className="text-[13px] font-semibold text-[#D70466]">Try again</button>
              </div> :
          waiting.map((w, i) =>
          <div key={w.booking_id} className={`px-4 py-3 ${i > 0 ? LINE : ''}`}>
                <button onClick={() => onOpenBooking && onOpenBooking(w.booking_id)} className="block w-full text-left">
                  <span className="block text-[15px] font-medium text-[#222222] leading-snug">{first(w.guest_name)} {wrote(w.latest.at)}</span>
                  <span className="block text-[13px] text-[#717171] leading-snug">{stayOf(w)}</span>
                  <span className="block mt-1.5 text-[14px] text-[#222222] leading-snug line-clamp-3 break-words">
                    {w.latest.text ? `“${w.latest.text}”` : 'Sent a photo or file'}
                  </span>
                </button>
                <div className="mt-2.5 flex items-center gap-4">
                  <button onClick={() => onOpenBooking && onOpenBooking(w.booking_id)}
              className="h-[36px] px-4 rounded-[8px] bg-[#222222] text-white text-[13px] font-semibold">Answer</button>
                  <button onClick={() => settle(w)} disabled={busy === `waiting:${w.booking_id}`}
              className="h-[36px] text-[13px] font-semibold text-[#717171] disabled:opacity-50">No answer needed</button>
                </div>
              </div>
          )}
          </div>
        </section>
      }

      <section className="mb-6">
        <h2 className={HEADING}>Coming up</h2>
        <div className={`${CARD} overflow-hidden`}>
          {failed ?
          <div className="px-4 py-3 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-[#D93900] shrink-0" />
              <span className="text-[14px] text-[#222222] flex-1">Could not load your day.</span>
              <button onClick={load} className="shrink-0 flex items-center gap-1 text-[13px] font-semibold text-[#D70466]">
                <RefreshCw className="w-3.5 h-3.5" /> Try again
              </button>
            </div> :
          upcoming === null ?
          <p className="px-4 py-3 text-[14px] text-[#717171]">Loading…</p> :
          rows.length === 0 ?
          <p className="px-4 py-3 text-[14px] text-[#717171]">Nobody arrives or leaves in the next 7 days.</p> :

          <>
              {groupByDay(shown).map((g, gi) =>
            <div key={g.date} className={gi > 0 ? LINE : ''}>
                  <div className="px-4 pt-3 text-[12px] font-medium text-[#717171]">{g.label}</div>
                  {g.rows.map((b) =>
              <div key={b.key} className="px-4 py-2.5 flex items-start gap-3">
                      <span className="w-[42px] shrink-0 text-[14px] text-[#222222] tabular-nums pt-[1px]">{b.time || ''}</span>
                      <div className="flex-1 min-w-0">
                        <button className="block w-full text-left" onClick={() => b.smoobu_id && onOpenBooking && onOpenBooking(b.smoobu_id)}>
                          <span className="flex items-center gap-1.5 text-[15px] font-medium text-[#222222] leading-snug">
                            {b.kind === 'in' ?
                      <LogIn className="w-[13px] h-[13px] text-[#008A7E] shrink-0" strokeWidth={2.5} /> :
                      <LogOut className="w-[13px] h-[13px] text-[#B8651B] shrink-0" strokeWidth={2.5} />}
                            {b.guest} {b.kind === 'in' ? 'arrives' : b.when === 'already left' ? 'has left' : 'leaves'}
                          </span>
                          <span className="block text-[13px] text-[#717171] leading-snug">
                            {[b.property, b.guests ? plural(b.guests, 'guest') : '',
                      b.kind === 'in' && b.nights ? plural(b.nights, 'night') : '',
                      b.cleaner ? `Cleaner: ${b.cleaner.name}` : ''].filter(Boolean).join(' · ')}
                          </span>
                        </button>
                        {(b.kind === 'out' && !b.cleaner || unclean(b)) &&
                  <button onClick={() => onGoToDay && onGoToDay(b.property_id, b.date)}
                  className="mt-0.5 py-1 text-[13px] font-semibold text-[#D70466]">
                            {b.kind === 'out' ? 'Choose a cleaner' : 'No clean planned. Choose a cleaner'}
                          </button>
                  }
                        {(b.faults || []).length > 0 &&
                  <button onClick={() => onNavigate && onNavigate('todo')} className="mt-0.5 py-1 block text-left text-[13px] text-[#92400E]">
                            Still open: {b.faults![0]}{b.faults!.length > 1 ? ` and ${b.faults!.length - 1} more` : ''}
                          </button>
                  }
                      </div>
                    </div>
              )}
                </div>
            )}
              {rest.length > 0 &&
            <button onClick={() => setShowAll(true)} className={`w-full px-4 py-3 ${LINE} flex items-center gap-2 text-left`}>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[14px] font-medium text-[#222222]">
                      {rest.length} more until {day(rest[rest.length - 1].date).toLocaleDateString('en-ZA', { weekday: 'long' })}
                    </span>
                    <span className="block text-[13px] text-[#717171] truncate">{[...new Set(rest.map((r) => first(r.guest)))].join(', ')}</span>
                  </span>
                  <ChevronDown className="w-4 h-4 text-[#8A8A8A]" />
                </button>
            }
            </>
          }
        </div>
      </section>

      {!failed && jobs.length > 0 &&
      <section className="mb-6">
          <h2 className={HEADING}>House jobs</h2>
          <div className={`${CARD} overflow-hidden`}>
            {jobs.map((j, i) =>
          <button key={j.key} onClick={() => onNavigate && onNavigate(j.nav)}
          className={`w-full text-left flex items-center gap-3 px-4 py-3 ${i > 0 ? LINE : ''}`}>
                <j.Icon className="w-4 h-4 text-[#717171] shrink-0" />
                <span className="flex-1 min-w-0">
                  <span className="block text-[15px] font-medium text-[#222222] leading-snug">{j.title}</span>
                  <span className="block text-[13px] text-[#717171] leading-snug">{j.text}</span>
                </span>
                <ChevronRight className="w-4 h-4 text-[#B0B0B0] shrink-0" />
              </button>
          )}
          </div>
        </section>
      }

      {/* Only when something has run out. */}
      {!failed && supplies.length > 0 &&
      <section className="mb-6">
          <h2 className={HEADING}>Supplies needed</h2>
          <div className={`${CARD} overflow-hidden`}>
            {supplies.map((s, i) =>
          <div key={s.id} className={`flex items-center gap-3 px-4 py-3 ${i > 0 ? LINE : ''}`}>
                <ShoppingCart className="w-4 h-4 text-[#717171] shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-[15px] font-medium text-[#222222] leading-snug">{s.item}</div>
                  <div className="text-[13px] text-[#717171] leading-snug">
                    {[s.amount, s.property, s.who, s.asked, s.notes].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <button disabled={busy === `supply:${s.id}`} onClick={() => bought(s)}
            className="shrink-0 py-1 text-[13px] font-semibold text-[#D70466] disabled:opacity-50">
                  {busy === `supply:${s.id}` ? 'Saving…' : 'Mark as bought'}
                </button>
              </div>
          )}
          </div>
        </section>
      }

      {!failed && <PropertyRows rows={properties} onChanged={load} onOpenBooking={onOpenBooking} />}

      <HomeOutlook propertyId={propertyId} onNavigate={onNavigate} onOpenRates={onOpenRates} />

      {!failed && money &&
      <section className="mb-6">
          <h2 className={HEADING}>Still to sell, next 30 days</h2>
          <div className={`${CARD} overflow-hidden`}>
            <button onClick={() => onNavigate && onNavigate('rates')} className="w-full text-left px-4 py-3 flex items-center gap-3">
              <span className="flex-1 min-w-0">
                <span className="block text-[17px] font-semibold text-[#222222] leading-snug">
                  {open30 === 0 ? 'Fully booked' : `${plural(open30, 'night')} open`}
                </span>
                <span className="block text-[13px] text-[#717171] leading-snug">
                  {money.occupancy_30}% booked · {rand(money.kept_30 ?? money.booked_revenue_30)} to you from guests arriving
                  {(money.blocked_nights_30 || 0) > 0 && ` · ${plural(money.blocked_nights_30!, 'night')} blocked`}
                </span>
                {money.holidays.length > 0 &&
              <span className="block mt-1 text-[13px] text-[#717171] leading-snug">
                    Holidays: {[...new Set(money.holidays.map((h) => `${h.name} (${h.label})`))].slice(0, 3).join(', ')}
                  </span>
              }
              </span>
              <ArrowRight className="w-4 h-4 text-[#B0B0B0] shrink-0" />
            </button>
            <RevenueAdvice propertyId={propertyId} folded />
          </div>
        </section>
      }
    </>);

}

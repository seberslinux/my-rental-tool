import React, { useEffect, useMemo, useRef, useState } from 'react';
import { UserX } from 'lucide-react';
import {
  Booking, CleaningDay, Property, TODAY, cleanForBooking, dateKey, getRate, holidayOn, isDateCovered, schoolHolidaysOn, shortHouse } from
'../data/properties';
import { CHANNEL, ChannelIcon, StayMark } from './ChannelIcon';
import { NightsPanel } from './NightsPanel';

/**
 * The calendar: days run down, houses stand side by side.
 *
 * One row is one night, so a stay is as tall as it is long and a gap
 * between two stays is as tall as what is left to sell. Tap a stay for
 * the booking, an open night for its price, a date for cleaning.
 */

const ROW = 33;
const STEP = 60;

/** A block made in this app that Smoobu has not sent back as a stay yet. */
export interface Block { id: number; property_id: number; from: string; to: string; can_release: boolean }

interface Props {
  properties: Property[];
  /** Already narrowed to the channel asked for. */
  bookings: Booking[];
  blocks: Block[];
  /** Open repairs by house. */
  faults: Record<number, string[]>;
  cleaningDays: Record<string, CleaningDay>;
  showSchoolHolidays: boolean;
  /** YYYY-MM-DD to start at. */
  start: string;
  onStart: (iso: string) => void;
  onBookingClick: (b: Booking) => void;
  onDayClick: (iso: string) => void;
  /** Prices or blocks changed: read them again. */
  onChanged: () => Promise<void>;
  onPaymentLink: (propertyId: number, from: string, to: string) => void;
}

export const at = (iso: string) => new Date(`${iso}T00:00:00`);
export const plus = (iso: string, n: number) => {
  const d = at(iso);
  d.setDate(d.getDate() + n);
  return dateKey(d);
};
const apart = (a: string, b: string) => Math.round((at(b).getTime() - at(a).getTime()) / 86400000);
const rand = (n: number) => `R${Math.round(n).toLocaleString('en-US')}`;
/** The date column fits about ten letters: "Christmas", "Goodwill", "Human Rights". */
const shortName = (name: string) =>
/stephen/i.test(name) ? 'Goodwill' : name.replace(/^Day of (the )?/i, '').replace(/('s)? Day$/i, '');
const monthOf = (iso: string) => at(iso).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' });

export function CalendarDays({
  properties, bookings, blocks, faults, cleaningDays, showSchoolHolidays, start, onStart, onBookingClick, onDayClick, onChanged, onPaymentLink
}: Props) {
  const today = dateKey(TODAY);
  const [count, setCount] = useState(STEP);
  const [picked, setPicked] = useState<{ propertyId: number; from: string; to: string } | null>(null);
  const [top, setTop] = useState(start);
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => { setCount(STEP); setPicked(null); setTop(start); }, [start]);

  // The heading names the month under it, not the one the list began with.
  useEffect(() => {
    const scroller = grid.current?.closest('main');
    if (!scroller) return;
    const read = () => {
      if (!grid.current) return;
      const past = scroller.getBoundingClientRect().top + 44 - grid.current.getBoundingClientRect().top;
      setTop(plus(start, Math.max(0, Math.min(count - 1, Math.floor(past / ROW)))));
    };
    scroller.addEventListener('scroll', read, { passive: true });
    return () => scroller.removeEventListener('scroll', read);
  }, [start, count]);

  const days = useMemo(() => Array.from({ length: count }, (_, i) => plus(start, i)), [start, count]);
  const months = useMemo(() => {
    const first = new Date(TODAY.getFullYear(), TODAY.getMonth() - 12, 1);
    return Array.from({ length: 25 }, (_, i) => dateKey(new Date(first.getFullYear(), first.getMonth() + i, 1)));
  }, []);
  const columns = `76px repeat(${properties.length}, minmax(0, 1fr))`;
  const narrow = properties.length > 2;

  const blockedOn = (propertyId: number, iso: string) =>
  blocks.some((b) => b.property_id === propertyId && b.from <= iso && iso < b.to);
  const isOpen = (propertyId: number, iso: string) => {
    if (iso < today || isDateCovered(at(iso), propertyId) || blockedOn(propertyId, iso)) return false;
    const rate = getRate(propertyId, at(iso));
    return !!rate && rate.available;
  };

  /** One tap picks a night, a second one in the same open stretch the nights between. */
  const pick = (propertyId: number, iso: string) => {
    if (picked && picked.propertyId === propertyId) {
      if (picked.from === iso && picked.to === iso) return setPicked(null);
      if (picked.from === picked.to) {
        const [from, to] = iso < picked.from ? [iso, picked.from] : [picked.from, iso];
        const run = Array.from({ length: apart(from, to) + 1 }, (_, i) => plus(from, i));
        if (run.every((d) => isOpen(propertyId, d))) return setPicked({ propertyId, from, to });
      }
    }
    setPicked({ propertyId, from: iso, to: iso });
  };

  /** Where a stay sits in the days shown, or nothing if it is outside them. */
  const span = (from: string, to: string) => {
    const a = Math.max(0, apart(start, from));
    const z = Math.min(count, apart(start, to));
    return z > a ? { gridRow: `${a + 1} / ${z + 1}`, nights: z - a } : null;
  };

  // Something broken belongs to whoever is there now, or arrives next.
  const nextStay = new Map<number, string>();
  for (const p of properties) {
    if (!faults[p.id]?.length) continue;
    const next = bookings.
    filter((b) => b.propId === p.id && b.type !== 'blocked' && dateKey(b.checkOut) > today).
    sort((a, b) => a.checkIn.getTime() - b.checkIn.getTime())[0];
    if (next) nextStay.set(p.id, next.id);
  }

  return (
    <>
      <div className="bg-white rounded-[12px] border border-[#EBEBEB] pr-1.5">
        <div
          className="sticky top-0 z-20 bg-white rounded-t-[12px] border-b border-[#F0F0F0] grid gap-x-1.5 h-11 items-center text-[13px] font-semibold text-[#222222]"
          style={{ gridTemplateColumns: columns }}>
          <select
            aria-label="Go to month"
            value={`${top.slice(0, 7)}-01`}
            onChange={(e) => onStart(e.target.value.slice(0, 7) === today.slice(0, 7) ? today : e.target.value)}
            className="ml-2.5 w-[66px] h-11 bg-transparent border-none p-0 font-semibold cursor-pointer appearance-none">
            {months.map((m) => <option key={m} value={m}>{monthOf(m)}</option>)}
          </select>
          {properties.map((p) => <span key={p.id} className="pl-2 truncate" title={p.name}>{shortHouse(p.name, properties)}</span>)}
        </div>

        <div
          ref={grid}
          className="grid gap-x-1.5"
          style={{ gridTemplateColumns: columns, gridTemplateRows: `repeat(${count}, ${ROW}px)` }}>
          {days.map((iso, i) => {
            const d = at(iso);
            const weekend = d.getDay() === 0 || d.getDay() === 6;
            const holiday = holidayOn(d);
            const terms = showSchoolHolidays ? schoolHolidaysOn(d) : [];
            const starts = terms.filter((t) => t.start === iso || i === 0);
            const label = holiday ? shortName(holiday.name) : starts.length ? `${starts.map((t) => t.label).join(', ')}` : '';
            return (
              <React.Fragment key={iso}>
                <div
                  className={i ? 'border-t border-[#F0F0F0]' : ''}
                  style={{ gridColumn: '1 / -1', gridRow: i + 1, background: weekend ? '#FAFAFA' : '#fff' }} />
                <button
                  onClick={() => onDayClick(iso)}
                  title={[holiday?.name, ...terms.map((t) => `${t.name}, ${t.label}`)].filter(Boolean).join('\n') || undefined}
                  aria-label={`${d.toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' })}${label ? `, ${label}` : ''}: cleaning and price`}
                  className={`pl-2.5 text-left leading-4 whitespace-nowrap min-w-0 overflow-hidden`}
                  style={{ gridColumn: 1, gridRow: i + 1, borderLeft: `3px solid ${terms.length ? '#E4CF9A' : 'transparent'}`, paddingLeft: 7 }}>
                  <span className="inline-block w-[30px] text-[12px] text-[#666666]">{d.toLocaleDateString('en-ZA', { weekday: 'short' })}</span>
                  <span className={`text-[14px] font-semibold ${iso === today ? 'bg-[#222222] text-white rounded-[10px] px-1.5' : 'text-[#222222]'}`}>
                    {d.getDate()}{d.getDate() === 1 ? ` ${d.toLocaleDateString('en-ZA', { month: 'short' })}` : ''}
                  </span>
                  {label && <span className="block text-[10px] leading-3 text-[#666666] truncate">{label}</span>}
                </button>

                {properties.map((p, c) => {
                  const rate = getRate(p.id, d);
                  if (!rate || isDateCovered(d, p.id) || blockedOn(p.id, iso)) return null;
                  const place = { gridColumn: c + 2, gridRow: i + 1, marginTop: 1 };
                  if (!rate.available || iso < today) {
                    return (
                      <span key={p.id} style={place} className="flex items-center justify-center text-[12px] text-[#A0A0A0]">
                        {iso < today ? '' : 'Closed'}
                      </span>);

                  }
                  const on = !!picked && picked.propertyId === p.id && picked.from <= iso && iso <= picked.to;
                  return (
                    <button
                      key={p.id}
                      onClick={() => pick(p.id, iso)}
                      aria-pressed={on}
                      aria-label={`${p.name}, open night ${d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'long' })}, ${rand(rate.price)}`}
                      style={place}
                      className={`text-[13px] tabular-nums ${on ? 'bg-[#EFEFEF] font-semibold text-[#222222]' : 'text-[#666666] hover:bg-[#F7F7F7]'}`}>
                      {rand(rate.price)}
                    </button>);

                })}
              </React.Fragment>);

          })}

          {properties.flatMap((p, c) => [
          ...bookings.filter((b) => b.propId === p.id).map((b) => {
            const place = span(dateKey(b.checkIn), dateKey(b.checkOut));
            if (!place) return null;
            const blocked = b.type === 'blocked';
            const out = dateKey(b.checkOut);
            const clean = blocked ? null : cleanForBooking(b);
            // Only a checkout close enough to act on, and only when nobody was asked.
            const uncovered = !blocked && !clean && out >= today && apart(today, out) <= 7 &&
            (cleaningDays[out]?.unmet || []).some((u) => u.property_id === p.id);
            const broken = nextStay.get(p.id) === b.id ? faults[p.id] : [];
            const price = b.total > 0 ? rand(b.total) : 'No price';
            // With three houses there is only room for them beside the price.
            const marks =
            <span className="ml-auto flex gap-1 shrink-0">
              {broken.length > 0 && <StayMark name="wrench" className="text-[#8A4B08]" label={`To fix: ${broken.join(', ')}`} />}
              {clean && <StayMark name="brush" className="text-[#7A7A7A]" label={`Cleaner: ${clean.cleaner_name}`} />}
              {uncovered && <UserX className="w-3.5 h-3.5 text-[#8A4B08]" aria-label="No cleaner yet" />}
            </span>;
            return (
              <button
                key={b.id}
                onClick={() => onBookingClick(b)}
                aria-label={blocked ? `${p.name}, blocked` : `${b.name}, ${CHANNEL[b.type].name}, ${price}`}
                className={`rounded-[8px] text-left overflow-hidden flex flex-col justify-start text-[#222222] hover:brightness-95 ${place.nights > 1 ? 'p-2' : 'px-2 py-1'}`}
                style={{ gridColumn: c + 2, gridRow: place.gridRow, margin: '2px 0 1px', background: CHANNEL[b.type].shade }}>
                <span className="flex items-center gap-[7px] w-full min-w-0">
                  <ChannelIcon type={b.type} />
                  <span className={`text-[14px] leading-5 font-semibold truncate ${blocked ? 'text-[#666666]' : ''}`}>
                    {blocked ? 'Blocked' : b.name.split(' ')[0]}
                  </span>
                  {(place.nights === 1 || !narrow) && marks}
                </span>
                {!blocked && place.nights > 1 &&
                <span className={`flex items-center gap-1.5 text-[13px] leading-[18px] w-full min-w-0 ${narrow ? '' : 'pl-[27px]'} text-[#555555]`}>
                    <span className="truncate">{price}</span>
                    {narrow && marks}
                  </span>
                }
              </button>);

          }),
          // Drawn only until the sync brings the block back as a stay.
          ...blocks.filter((k) => k.property_id === p.id && !isDateCovered(at(k.from), p.id)).map((k) => {
            const place = span(k.from, k.to);
            return place &&
            <div
              key={`block-${k.id}`}
              className="rounded-[8px] px-2 py-1 text-[14px] leading-5 font-semibold text-[#666666]"
              style={{ gridColumn: c + 2, gridRow: place.gridRow, margin: '2px 0 1px', background: CHANNEL.blocked.shade }}>
                  Blocked
                </div>;

          })])}
        </div>

        <button
          onClick={() => setCount((n) => n + STEP)}
          className="w-full h-11 border-t border-[#F0F0F0] text-[13px] font-medium text-[#666666] hover:text-[#222222]">
          Show more days
        </button>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-1 pt-3 text-[12px] text-[#666666]">
        <span className="flex items-center gap-1.5"><StayMark name="brush" className="text-[#7A7A7A]" />Cleaner chosen</span>
        <span className="flex items-center gap-1.5"><UserX className="w-3.5 h-3.5 text-[#8A4B08]" />No cleaner yet</span>
        <span className="flex items-center gap-1.5"><StayMark name="wrench" className="text-[#8A4B08]" />Something to fix</span>
        <span>Tap a price to change it, a date for cleaning</span>
      </div>

      {picked &&
      <>
        {/* Room to scroll the last rows out from under the panel. */}
        <div className="h-[220px]" />
        <NightsPanel
          key={`${picked.propertyId}-${picked.from}-${picked.to}`}
          property={properties.find((p) => p.id === picked.propertyId)!}
          from={picked.from}
          to={picked.to}
          wholeGap={!isOpen(picked.propertyId, plus(picked.from, -1)) && !isOpen(picked.propertyId, plus(picked.to, 1))}
          onClose={() => setPicked(null)}
          onChanged={onChanged}
          onPaymentLink={onPaymentLink} />
      </>
      }
    </>);

}

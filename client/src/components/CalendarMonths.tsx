import React from 'react';
import { Booking, ChannelType, Property, TODAY, dateKey, shortHouse } from '../data/properties';
import { CHANNEL, ChannelIcon } from './ChannelIcon';

/**
 * What each month is worth, how full it is, and who sold it: a bar is
 * the month, and each colour in it the nights one channel sold.
 *
 * The value is what guests pay, the same figure as on the calendar. A
 * stay that runs over a month end is shared out by night.
 */

const MONTHS = 12;
const CHANNELS: ChannelType[] = ['airbnb', 'bcom', 'vrbo', 'direct'];
const rand = (n: number) => `R${Math.round(n).toLocaleString('en-US')}`;
const DAY = 86400000;

export function CalendarMonths({ properties, bookings, onOpen }: {
  properties: Property[];
  bookings: Booking[];
  onOpen: (iso: string) => void;
}) {
  const shown = new Set(properties.map((p) => p.id));
  const stays = bookings.filter((b) => b.type !== 'blocked' && shown.has(b.propId));
  const months = Array.from({ length: MONTHS }, (_, i) => {
    const from = new Date(TODAY.getFullYear(), TODAY.getMonth() + i, 1);
    const to = new Date(TODAY.getFullYear(), TODAY.getMonth() + i + 1, 1);
    const days = Math.round((to.getTime() - from.getTime()) / DAY);
    const nightsIn = (b: Booking) =>
    Math.max(0, Math.round((Math.min(b.checkOut.getTime(), to.getTime()) - Math.max(b.checkIn.getTime(), from.getTime())) / DAY));
    const here = stays.filter((b) => nightsIn(b) > 0);
    return {
      from,
      value: here.reduce((t, b) => {
        const all = Math.round((b.checkOut.getTime() - b.checkIn.getTime()) / DAY);
        return t + b.total * nightsIn(b) / Math.max(1, all);
      }, 0),
      missing: here.filter((b) => !(b.total > 0)),
      full: properties.map((p) => {
        const sold = CHANNELS.map((type) => ({
          type, pct: 100 * here.filter((b) => b.propId === p.id && b.type === type).reduce((t, b) => t + nightsIn(b), 0) / days,
        })).filter((s) => s.pct > 0);
        return { p, sold, pct: Math.min(100, Math.round(sold.reduce((t, s) => t + s.pct, 0))) };
      }),
    };
  });

  const names = new Map(properties.map((p) => [p.id, shortHouse(p.name, properties)]));
  // One width for every row, so the bars line up.
  const columns = [...names.values()].some((n) => n.length > 6) ? 'grid-cols-[96px_1fr_38px]' : 'grid-cols-[42px_1fr_38px]';
  const inUse = CHANNELS.filter((c) => months.some((m) => m.full.some((f) => f.sold.some((s) => s.type === c))));

  return (
    <>
      <div className="flex justify-between items-baseline gap-3 pb-2 pt-2">
        <h2 className="text-[15px] font-semibold text-[#222222]">Booking value and nights booked</h2>
        <span className="text-[13px] text-[#666666]">Guest total</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 pb-3 text-[13px] text-[#222222]">
        {inUse.map((c) =>
        <span key={c} className="flex items-center gap-1.5"><span aria-hidden="true" className="flex"><ChannelIcon type={c} size={16} /></span>{CHANNEL[c].name}</span>
        )}
      </div>
      <div className="bg-white border border-[#EBEBEB] rounded-[12px] overflow-hidden">
        {months.map((m, i) =>
        <button
          key={m.from.getTime()}
          onClick={() => onOpen(i === 0 ? dateKey(TODAY) : dateKey(m.from))}
          className={`w-full text-left px-4 pt-3 pb-3.5 hover:bg-[#FAFAFA] ${i ? 'border-t border-[#F0F0F0]' : ''}`}>
            <span className="flex justify-between text-[15px] font-semibold text-[#222222] pb-1.5">
              <span>{m.from.toLocaleDateString('en-ZA', { month: 'long' })}</span>
              <span className="tabular-nums">{rand(m.value)}</span>
            </span>
            {m.full.map(({ p, pct, sold }) =>
          <span key={p.id} className={`grid ${columns} gap-2.5 items-center text-[13px] leading-5 text-[#666666]`}>
                <span className="truncate" title={p.name}>{names.get(p.id)}</span>
                <span
              role="img"
              aria-label={sold.map((s) => `${CHANNEL[s.type].name} ${Math.round(s.pct)}%`).join(', ') || 'Nothing booked'}
              title={sold.map((s) => `${CHANNEL[s.type].name} ${Math.round(s.pct)}%`).join(', ')}
              className="flex gap-px h-2 rounded-full bg-[#EFEFEF] overflow-hidden">
                  {sold.map((s) => <span key={s.type} className="h-full" style={{ width: `${s.pct}%`, background: CHANNEL[s.type].colour }} />)}
                </span>
                <span className="text-right tabular-nums">{pct}%</span>
              </span>
          )}
            {m.missing.length > 0 &&
          <span className="block text-[12px] text-[#666666] pt-1.5">{m.missing.length} {m.missing.every((b) => b.type === 'vrbo') ? 'Vrbo ' : ''}{m.missing.length === 1 ? 'price' : 'prices'} missing</span>
          }
          </button>
        )}
      </div>
    </>);

}

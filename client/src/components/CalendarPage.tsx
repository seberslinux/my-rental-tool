import React, { useCallback, useEffect, useState } from 'react';
import { Search, SlidersHorizontal } from 'lucide-react';
import { Booking, ChannelType, CleaningDay, Property, TODAY, dailyRates, dateKey } from '../data/properties';
import { apiGet } from '../data/session';
import { BookingsFilter, BookingsPage, BookingsView } from './BookingsPage';
import { Block, CalendarDays, plus } from './CalendarDays';
import { CalendarMonths } from './CalendarMonths';
import { CHANNEL } from './ChannelIcon';

export type View = 'days' | 'months' | 'bookings';
const VIEWS: { key: View; label: string }[] = [
{ key: 'days', label: 'Days' }, { key: 'months', label: 'Months' }, { key: 'bookings', label: 'Bookings' }];

/** Calendar: the days, the months, and the list of bookings. */
export function CalendarPage({
  view, onView, bookingsView, onBookingsView, properties, bookings, propertyId, onPropertyChange, cleaningDays, onBookingClick, onOpenBooking, onDayClick, onChanged, onPaymentLink
}: {
  view: View;
  onView: (v: View) => void;
  bookingsView: BookingsView;
  onBookingsView: (v: BookingsView) => void;
  properties: Property[];
  bookings: Booking[];
  /** 0 is every house. */
  propertyId: number;
  onPropertyChange: (id: number) => void;
  cleaningDays: Record<string, CleaningDay>;
  onBookingClick: (b: Booking) => void;
  onOpenBooking: (smoobuId: number) => void;
  onDayClick: (iso: string, propertyId: number) => void;
  onChanged: () => Promise<void>;
  onPaymentLink: (propertyId: number, from: string, to: string) => void;
}) {
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [start, setStart] = useState(dateKey(TODAY));
  const [options, setOptions] = useState(false);
  const [channel, setChannel] = useState<ChannelType | 'all'>('all');
  const [school, setSchool] = useState(false);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [faults, setFaults] = useState<Record<number, string[]>>({});

  // Extras on the grid: without them it still shows every stay and price.
  const loadBlocks = useCallback(() =>
  apiGet<{ id: number; blocks: Omit<Block, 'property_id'>[] }[]>('/api/properties/cleaning-status').
  then((rows) => setBlocks(rows.flatMap((r) => r.blocks.filter((b) => b.to).map((b) => ({ ...b, property_id: r.id }))))).
  catch(() => {}), []);
  useEffect(() => {
    loadBlocks();
    apiGet<{ property_id: number; title: string; status: string }[]>('/api/maintenance').
    then((rows) => {
      const open: Record<number, string[]> = {};
      rows.filter((r) => r.status !== 'resolved').forEach((r) => { (open[r.property_id] = open[r.property_id] || []).push(r.title); });
      setFaults(open);
    }).
    catch(() => {});
  }, [loadBlocks]);

  // A house with no stay and no price would only be an empty column.
  const used = properties.filter((p) => bookings.some((b) => b.propId === p.id) || Object.keys(dailyRates[p.id] || {}).length > 0);
  const shown = propertyId ? properties.filter((p) => p.id === propertyId) : used.length ? used : properties;
  const filtered = channel !== 'all' || school || propertyId > 0;

  return (
    <div className="mx-auto px-4 py-4 max-w-[560px]">
      <div className="flex flex-wrap items-center gap-2 pb-3.5">
        <div className="flex gap-2" role="tablist" aria-label="Calendar view">
          {VIEWS.map((v) =>
          <button
            key={v.key}
            role="tab"
            aria-selected={view === v.key}
            onClick={() => onView(v.key)}
            className={`h-11 px-3.5 rounded-full border text-[13px] font-semibold ${view === v.key ? 'bg-[#222222] border-[#222222] text-white' : 'bg-white border-[#D5D5D5] text-[#222222]'}`}>
              {v.label}
            </button>
          )}
        </div>
        {view === 'days' &&
        <button
          onClick={() => setOptions(!options)}
          aria-expanded={options}
          aria-label="What to show"
          className={`relative ml-auto w-11 h-11 rounded-full border flex items-center justify-center ${options ? 'border-[#222222]' : 'border-[#D5D5D5]'} bg-white text-[#222222]`}>
            <SlidersHorizontal className="w-[18px] h-[18px]" strokeWidth={1.75} />
            {filtered && <span className="absolute top-0 right-0 w-2.5 h-2.5 rounded-full bg-[#222222] border-2 border-white" />}
          </button>
        }
        {view === 'days' && options &&
        <div className="w-full flex flex-wrap items-center gap-x-5 gap-y-2 text-[14px] text-[#222222]">
            {/* The top bar has this on a wide screen. */}
            {properties.length > 1 &&
          <select
            aria-label="House"
            value={propertyId}
            onChange={(e) => onPropertyChange(Number(e.target.value))}
            className="lg:hidden h-11 px-3 rounded-[8px] border border-[#D5D5D5] bg-white">
                <option value={0}>All houses</option>
                {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
          }
            <select
            aria-label="Channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value as ChannelType | 'all')}
            className="h-11 px-3 rounded-[8px] border border-[#D5D5D5] bg-white">
              <option value="all">All channels</option>
              {(Object.keys(CHANNEL) as ChannelType[]).map((c) => <option key={c} value={c}>{CHANNEL[c].name}</option>)}
            </select>
            <label className="flex items-center gap-2 h-11">
              <input type="checkbox" checked={school} onChange={(e) => setSchool(e.target.checked)} className="w-5 h-5 accent-[#222222]" />
              School holidays
            </label>
            <button onClick={() => setStart(plus(start, -30))} className="h-11 font-semibold underline underline-offset-4">Earlier days</button>
          </div>
        }
        {view === 'bookings' &&
        <button
          onClick={() => { setFinding(!finding); setQuery(''); }}
          aria-expanded={finding}
          aria-label="Find a guest or house"
          className={`ml-auto w-11 h-11 rounded-full border flex items-center justify-center ${finding ? 'border-[#222222]' : 'border-[#D5D5D5]'} bg-white text-[#222222]`}>
            <Search className="w-[18px] h-[18px]" strokeWidth={1.75} />
          </button>
        }
        {/* On a phone this is in the top bar. */}
        {view === 'bookings' && <BookingsFilter view={bookingsView} onChange={onBookingsView} className="hidden lg:block w-full" />}
        {view === 'bookings' && finding &&
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Guest or house"
          aria-label="Guest or house"
          className="w-full h-11 px-3 rounded-[8px] border border-[#D5D5D5] bg-white text-[16px] text-[#222222]" />
        }
      </div>

      {view === 'days' &&
      <CalendarDays
        properties={shown}
        bookings={channel === 'all' ? bookings : bookings.filter((b) => b.type === channel)}
        blocks={blocks}
        faults={faults}
        cleaningDays={cleaningDays}
        showSchoolHolidays={school}
        start={start}
        onStart={setStart}
        onBookingClick={onBookingClick}
        onDayClick={(iso) => onDayClick(iso, propertyId || shown[0]?.id || 0)}
        onChanged={async () => { await Promise.all([onChanged(), loadBlocks()]); }}
        onPaymentLink={onPaymentLink} />
      }
      {view === 'months' &&
      <CalendarMonths properties={shown} bookings={bookings} onOpen={(iso) => { setStart(iso); onView('days'); }} />
      }
      {view === 'bookings' && <BookingsPage propertyId={propertyId} houses={properties} view={bookingsView} query={query} onOpenBooking={onOpenBooking} />}
    </div>);

}

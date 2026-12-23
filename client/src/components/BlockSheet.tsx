import React, { useEffect } from 'react';
import { Booking, dateKey, holidaysDuring, properties } from '../data/properties';
import { BTN, NOTE, count, span } from './PricingParts';

/**
 * Dates that are blocked, not booked. A guest's stay has its own page
 * (StayPage); a block only has dates, and perhaps somebody to send.
 */
export function BlockSheet({ booking, onClose, onRequestCleaner }: {
  booking: Booking | null; onClose: () => void; onRequestCleaner: (date: string, propertyId: number) => void;
}) {
  useEffect(() => {
    if (!booking) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [booking, onClose]);
  if (!booking) return null;
  const from = dateKey(booking.checkIn);
  const to = dateKey(booking.checkOut);
  // A block over a holiday is a peak week taken off sale.
  const holidays = holidaysDuring(booking);
  return (
    <>
      <div className="fixed inset-0 bg-black/30 z-[60]" onClick={onClose} />
      <div
        role="dialog" aria-modal="true" aria-label="Blocked dates"
        className="fixed z-[70] bg-white shadow-2xl inset-x-0 bottom-0 rounded-t-[16px] px-4 pt-5 pb-8 max-h-[88vh] overflow-y-auto
                   sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:w-[min(420px,calc(100vw-3rem))] sm:rounded-[16px] sm:p-6">
        <h2 className="text-[20px] leading-7 font-semibold text-[#222222]">{booking.name}</h2>
        <p className={NOTE}>{properties.find((p) => p.id === booking.propId)?.name}, {span(from, to)}, {count(Math.round((Date.parse(to) - Date.parse(from)) / 864e5), 'night')}</p>
        <p className={`${NOTE} mt-2`}>These dates are blocked and not for sale.</p>
        {holidays.length > 0 && <p className={NOTE}>During {holidays.slice(0, 3).map((h) => `${h.name} (${h.label})`).join(', ')}{holidays.length > 3 && ` and ${holidays.length - 3} more`}</p>}
        <div className="flex flex-wrap gap-2 mt-4">
          <button type="button" onClick={() => onRequestCleaner(from, booking.propId)} className={BTN}>Choose a cleaner</button>
          <button type="button" onClick={onClose} className={BTN}>Close</button>
        </div>
      </div>
    </>);

}

import React from 'react';
import { ChannelType } from '../data/properties';

/**
 * Who sold a stay: the icon, and the light shade behind it.
 *
 * Shades rather than solid bars: a calendar is mostly bookings, and in
 * full channel colours it was too loud to read. Vrbo and Booking.com are
 * both blue, so Vrbo's is a clear sky blue and Booking.com's a pale navy.
 */
export const CHANNEL: Record<ChannelType, { name: string; colour: string; shade: string }> = {
  airbnb: { name: 'Airbnb', colour: '#FF385C', shade: '#FFF0F2' },
  bcom: { name: 'Booking.com', colour: '#003580', shade: '#EDF1F7' },
  vrbo: { name: 'Vrbo', colour: '#1668E3', shade: '#D3EEFF' },
  direct: { name: 'Direct', colour: '#0B6B52', shade: '#E3F4EC' },
  blocked: { name: 'Blocked', colour: '#8A8A8A', shade: '#F0F0F0' },
};

export function ChannelIcon({ type, size = 20 }: { type: ChannelType; size?: number }) {
  if (type === 'blocked') return null;
  const glyph = Math.round(size * (type === 'airbnb' ? 0.7 : 0.58));
  return (
    <span
      role="img"
      aria-label={CHANNEL[type].name}
      className="rounded-full text-white inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size, background: CHANNEL[type].colour }}>
      {type === 'airbnb' &&
      <svg aria-hidden="true" width={glyph} height={glyph} viewBox="0 0 448 512" fill="currentColor">
          <path d="M224 373.12c-25.24-31.67-40.08-59.43-45-83.18c-22.55-88 112.61-88 90.06 0c-5.45 24.25-20.29 52-45 83.18zm138.15 73.23c-42.06 18.31-83.67-10.88-119.3-50.47c103.9-130.07 46.11-200-18.85-200c-54.92 0-85.16 46.51-73.28 100.5c6.93 29.19 25.23 62.39 54.43 99.5c-32.53 36.05-60.55 52.69-85.15 54.92c-50 7.43-89.11-41.06-71.3-91.09c15.1-39.16 111.72-231.18 115.87-241.56c15.75-30.07 25.56-57.4 59.38-57.4c32.34 0 43.4 25.94 60.37 59.87c36 70.62 89.35 177.48 114.84 239.09c13.17 33.07-1.37 71.29-37.01 86.64m47-136.12C280.27 35.93 273.13 32 224 32c-45.52 0-64.87 31.67-84.66 72.79C33.18 317.1 22.89 347.19 22 349.81C-3.22 419.14 48.74 480 111.63 480c21.71 0 60.61-6.06 112.37-62.4c58.68 63.78 101.26 62.4 112.37 62.4c62.89.05 114.85-60.86 89.61-130.19c.02-3.89-16.82-38.9-16.82-39.58z" />
        </svg>
      }
      {type === 'bcom' &&
      <svg aria-hidden="true" width={glyph} height={glyph} viewBox="0 0 3.036 3.037" fill="currentColor">
          <path d="M1.113 2.524h-.51v-.61c0-.13.05-.2.162-.214h.35a.38.38 0 0 1 .41.411c0 .26-.157.415-.41.415zM.602.875v-.16c0-.14.06-.208.19-.216h.262c.224 0 .36.134.36.36 0 .17-.092.37-.35.37h-.46zm1.164.61l-.092-.052.08-.07c.094-.08.25-.262.25-.575 0-.48-.372-.79-.947-.79h-.73a.32.32 0 0 0-.309.317v2.72H1.07c.64 0 1.052-.348 1.052-.888 0-.29-.133-.54-.358-.665" />
          <circle cx="2.655" cy="2.67" r=".367" />
        </svg>
      }
      {(type === 'vrbo' || type === 'direct') &&
      <span aria-hidden="true" className="font-extrabold leading-none" style={{ fontSize: Math.round(size * 0.55) }}>
          {type === 'vrbo' ? 'V' : 'D'}
        </span>
      }
    </span>);

}

/** The two marks on a stay, drawn as in the design. */
const MARKS = {
  brush: <><path d="M14 3l7 7-6 3-4-4z"/><path d="M11 9l-7 7 1 5 5-1 5-7"/></>,
  wrench: <><path d="M15 4a5 5 0 0 0-5 6.500L4 16.500 7.500 20l6-6A5 5 0 0 0 20 9l-3 2-3-3z"/></>,
};
export function StayMark({ name, label, className = '' }: { name: keyof typeof MARKS; label?: string; className?: string }) {
  return (
    <svg
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
      strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}>
      {MARKS[name]}
    </svg>);

}

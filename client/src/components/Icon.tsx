import React from 'react';

/** The app's own line icons, as drawn in the design. */
const PATHS = {
  home: <><path d="M3 10.5 12 3l9 7.5V21H3z"/><path d="M9 21v-7h6v7"/></>,
  cal: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></>,
  msg: <><path d="M4 5h16v12H9l-5 4z"/></>,
  chart: <><path d="M5 21V10M12 21V4M19 21v-7"/></>,
  bell: <><path d="M6 17V11a6 6 0 0 1 12 0v6l2 1H4zM10 21h4"/></>,
  gear: <><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="3"/><circle cx="8" cy="17" r="3"/></>,
  left: <><path d="M15 5l-7 7 7 7"/></>,
  right: <><path d="M9 5l7 7-7 7"/></>,
  down: <><path d="M5 9l7 7 7-7"/></>,
  tag: <><path d="M3 12V3h9l9 9-9 9z"/><path d="M8 8v.01"/></>,
  link: <><path d="M9 15l6-6M8 11l-3 3a4 4 0 0 0 5 5l3-3M16 13l3-3a4 4 0 0 0-5-5l-3 3"/></>,
  star: <><path d="M12 3l2.800 5.800 6.200.900-4.500 4.400 1.100 6.200L12 17.400 6.400 20.300l1.100-6.200L3 9.700l6.200-.900z"/></>,
  globe: <><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c4 5 4 13 0 18M12 3c-4 5-4 13 0 18"/></>,
  wallet: <><rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18M16 15h2"/></>,
  users: <><circle cx="9" cy="8" r="4"/><path d="M2 21c0-5 14-5 14 0M16 4a4 4 0 0 1 0 8M18 15c3 1 4 3 4 6"/></>,
  wifi: <><path d="M3 9c5-5 13-5 18 0M6 13c4-3 8-3 12 0M10 17c1-1 3-1 4 0"/></>,
  exit: <><path d="M14 4H5v16h9M10 12h10M16 8l4 4-4 4"/></>,
  wrench: <><path d="M15 4a5 5 0 0 0-5 6.500L4 16.500 7.500 20l6-6A5 5 0 0 0 20 9l-3 2-3-3z"/></>,
  cart: <><path d="M3 4h2l2.500 11h10L20 7H6"/><circle cx="9" cy="19.500" r="1.200"/><circle cx="16" cy="19.500" r="1.200"/></>,
  check: <><path d="M4 12l5 5L20 6"/></>,
  send: <><path d="M4 12L20 4l-5 16-3-7z"/></>,
  spark: <><path d="M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z"/></>,
  refresh: <><path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/></>,
};
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, stroke = 1.75, className = '' }: { name: IconName; size?: number; stroke?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}>
      {PATHS[name]}
    </svg>);

}

import React, { useState } from 'react';
import { cash } from './PricingParts';
import { shortName } from './peersShared';

/**
 * Price across, nights taken up: every competitor a grey dot, the
 * benchmark blue, us red. The dashed lines are the middle of the group, so
 * the corner a house sits in says fuller or emptier, cheaper or dearer.
 *
 * Nights taken are read from Airbnb the same way for everybody. The price
 * is the average asking price over the stays read for the next five weeks.
 */

export interface PeerWindow { days: number; own: number | null; benchmark: number | null; median: number | null }
export interface PeerPoint { name: string; occupancy: number; price: number; is_own: boolean; is_benchmark: boolean; revenue?: number }
export interface PeerSummaryRow {
  id: number; name: string; currency?: string; benchmark_name: string | null; windows: PeerWindow[];
  points?: PeerPoint[]; median_price?: number | null; revenue_days?: number; price_basis?: string;
}

const X0 = 34, X1 = 320, Y0 = 14, Y1 = 170;
const T = { fontSize: 11, fill: '#5F5F5F' };

export function PositionChart({ row }: { row: PeerSummaryRow }) {
  const [everyone, setEveryone] = useState(false);
  const [picked, setPicked] = useState<PeerPoint | null>(null);
  const points = row.points || [];
  const middle = row.median_price || null;
  const full = row.windows.find((w) => w.days === 30)?.median ?? null;
  if (points.length < 2 || !middle) return null;

  // More than twice the middle price: left out at first, or everybody else
  // is squeezed into a corner.
  const dear = points.filter((p) => !p.is_own && !p.is_benchmark && p.price > middle * 2);
  const shown = everyone ? points : points.filter((p) => !dear.includes(p));
  const prices = [...shown.map((p) => p.price), middle];
  const lo = Math.max(0, Math.floor(Math.min(...prices) * 0.95 / 500) * 500), hi = Math.ceil(Math.max(...prices) * 1.05 / 500) * 500;
  const low = Math.max(0, Math.floor((Math.min(...shown.map((p) => p.occupancy), full ?? 100) - 5) / 20) * 20);
  const x = (v: number) => X0 + (v - lo) / (hi - lo) * (X1 - X0), y = (v: number) => Y1 - (v - low) / (100 - low) * (Y1 - Y0);
  const rank = (p: PeerPoint) => p.is_own ? 2 : p.is_benchmark ? 1 : 0;
  const colour = (p: PeerPoint) => ['#BDBDBD', '#1F5F9E', '#D91C45'][rank(p)];
  const star = shown.some((p) => p.is_benchmark && !p.is_own);
  const c = row.currency;

  return (
    <div className="px-4 py-3.5">
      <svg role="group" aria-label="Price and nights taken of each house" width="100%" viewBox="0 0 326 206" className="block font-sans max-w-[420px] mx-auto">
        <path d={`M${X0} ${Y0}V${Y1}H${X1}`} fill="none" stroke="#D5D5D5" />
        <path d={`M${x(middle)} ${Y0}V${Y1}${full == null ? '' : `M${X0} ${y(full)}H${X1}`}`} stroke="#8A8A8A" strokeDasharray="4 3" />
        {[100, (100 + low) / 2, low].map((v) => <text key={v} x={28} y={v === 100 ? 18 : v === low ? 170 : y(v) + 4} textAnchor="end" {...T}>{Math.round(v)}%</text>)}
        <text x={X0} y={186} {...T}>{cash(lo, c)}</text>
        <text x={X1} y={186} textAnchor="end" {...T}>{cash(hi, c)}</text>
        <text x={177} y={202} textAnchor="middle" {...T}>Price a night</text>
        <text x={38} y={164} {...T}>Emptier, cheaper</text>
        <text x={318} y={164} textAnchor="end" {...T}>Emptier, dearer</text>
        {[...shown].sort((a, b) => rank(a) - rank(b)).map((p) =>
        <g key={p.name} role="button" tabIndex={0} aria-label={`${p.is_own ? 'You' : p.name}: ${p.occupancy}% taken, ${cash(p.price, c)} a night`} className="cursor-pointer"
        onClick={() => setPicked(p)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPicked(p); } }}>
            <circle cx={x(p.price)} cy={y(p.occupancy)} r={13} fill="transparent" />
            <circle cx={x(p.price)} cy={y(p.occupancy)} r={rank(p) ? 8 : 6} fill={colour(p)} stroke={picked === p ? '#222222' : '#fff'} strokeWidth={1.5} />
          </g>
        )}
      </svg>
      {picked &&
      <p role="status" className="mt-2 text-[13px] leading-[18px] text-[#222222]">
          <b className="font-semibold">{picked.is_own ? 'You' : picked.name}</b>: {picked.occupancy}% taken, {cash(picked.price, c)} a night, {picked.revenue ? `${picked.is_own ? '' : 'about '}${cash(picked.revenue, c)} in the next ${row.revenue_days || 30} days` : 'nothing booked'}
        </p>
      }
      <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 mt-2.5 text-[12px] text-[#5A5A5A]">
        {[['You', '#D91C45'], ...(star && row.benchmark_name ? [[shortName(row.benchmark_name), '#1F5F9E']] : []), ['Others', '#BDBDBD']].map(([n, f]) =>
        <span key={n} className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: f }} />{n}</span>
        )}
      </div>
      <p className="mt-2 text-[12px] leading-[17px] text-[#666666]">
        Dashed lines are the middle of the group. Tap a dot to see the house.
        {dear.length > 0 && !everyone && ` The ${dear.length === 1 ? 'most expensive house is' : `${dear.length} most expensive houses are`} left out.`}
        {dear.length > 0 && <> <button type="button" onClick={() => { setEveryone(!everyone); setPicked(null); }} className="font-semibold text-[#D91C45]">{everyone ? 'Leave out the most expensive' : 'Show all'}</button></>}
      </p>
    </div>);

}

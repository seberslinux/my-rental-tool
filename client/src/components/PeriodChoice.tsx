import React, { useState } from 'react';
import { Period, lastMonths, year } from '../data/analytics';
import { Icon } from './Icon';
import { Field, INPUT } from './PricingParts';

/** Which house, and over what time: one button that opens both choices. */
export function PeriodChoice({ houses, house, onHouse, period, onPeriod, years }: {
  houses: { id: number; name: string }[]; house: number; onHouse: (id: number) => void;
  period: Period; onPeriod: (p: Period) => void; years: number[];
}) {
  const [open, setOpen] = useState(false);
  const name = houses.find((h) => h.id === house)?.name || 'All properties';
  const ranges = [...years.map(year), ...[3, 6, 12].map(lastMonths)];
  const own = (from: string, to: string) => {
    if (!from || !to) return;
    const [a, b] = from <= to ? [from, to] : [to, from];
    onPeriod({ id: 'own', label: a === b ? months(a) : `${months(a)} to ${months(b)}`, from: a, to: b });
  };
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full h-11 flex items-center justify-between gap-2 bg-[#F7F7F7] text-[15px] font-medium text-[#222222] rounded-[8px] px-3 border border-[#EBEBEB]">
        <span className="truncate">{name}, {period.label}</span>
        <Icon name="down" size={16} className={open ? 'rotate-180' : ''} />
      </button>
      {open &&
      <div className="mt-2 p-3 rounded-[8px] border border-[#EBEBEB] bg-white flex flex-col gap-3">
          <Field label="House">
            <select value={house} onChange={(e) => onHouse(Number(e.target.value))} className={INPUT}>
              <option value={0}>All properties</option>
              {houses.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </select>
          </Field>
          <Field label="Time">
            <select
            value={period.id} className={INPUT}
            onChange={(e) => { const p = ranges.find((r) => r.id === e.target.value); if (p) onPeriod(p); else own(period.from, period.to); }}>
              {ranges.map((r) => <option key={r.id} value={r.id}>{r.label[0].toUpperCase() + r.label.slice(1)}</option>)}
              <option value="own">Choose months</option>
            </select>
          </Field>
          {period.id === 'own' &&
        <div className="flex flex-col sm:flex-row gap-3">
              <Field label="From"><input type="month" value={period.from} onChange={(e) => own(e.target.value, period.to)} className={INPUT} /></Field>
              <Field label="To"><input type="month" value={period.to} onChange={(e) => own(period.from, e.target.value)} className={INPUT} /></Field>
            </div>
        }
        </div>
      }
    </div>);

}
const months = (k: string) => new Date(`${k}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

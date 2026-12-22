import React from 'react';
import { Icon } from './Icon';

/** The pieces the Pricing and Competitors pages are built from. */

export const PAGE = 'mx-auto max-w-[560px] px-4 pt-[22px] pb-5';
export const BTN = 'inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-[8px] text-[14px] font-semibold border border-[#D5D5D5] bg-white text-[#222222] disabled:opacity-50';
export const BTN_MAIN = 'inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-[8px] text-[14px] font-semibold bg-[#D91C45] text-white disabled:opacity-50';
export const INPUT = 'w-full min-w-0 h-11 border border-[#C9C9C9] rounded-[8px] px-2.5 text-[16px] text-[#222222] bg-white tabular-nums';
export const NOTE = 'text-[13px] leading-[19px] text-[#666666]';

const SIGNS: Record<string, string> = { ZAR: 'R', EUR: '€', USD: '$', GBP: '£' };
export const cash = (n: number | null | undefined, currency = 'ZAR') =>
  n == null ? '–' : `${SIGNS[currency] || `${currency} `}${Math.round(n).toLocaleString('en-US')}`;
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const pct = (n: number | null | undefined) => (n == null ? '–' : `${Math.round(n * 100) / 100}%`);

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const parts = (iso: string) => { const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`); return { wd: DAYS[d.getUTCDay()], d: d.getUTCDate(), m: MONTHS[d.getUTCMonth()], y: d.getUTCFullYear() }; };
/** "28 December", or "Mon 28 December". */
export const date = (iso: string, weekday = false) => { const p = parts(iso); return `${weekday ? `${p.wd} ` : ''}${p.d} ${p.m}`; };
export const shortDate = (iso: string) => { const p = parts(iso); return `${p.d} ${p.m.slice(0, 3)}`; };
export const monthOf = (iso: string) => parts(`${iso.slice(0, 7)}-01`).m;
export const nextDay = (iso: string, by = 1) => new Date(Date.parse(`${iso}T00:00:00Z`) + by * 864e5).toISOString().slice(0, 10);
/** "9 to 12 January", "30 January to 2 February"; with the weekday when asked. */
export const span = (from: string, to: string, weekday = false) => {
  if (from === to) return date(from, weekday);
  const a = parts(from);
  return `${weekday ? `${a.wd} ` : ''}${a.d}${from.slice(0, 7) === to.slice(0, 7) ? '' : ` ${a.m}`} to ${date(to, weekday)}`;
};

/** One call that changes something. Never throws: an error comes back as text. */
export async function send(url: string, method: string, body?: unknown): Promise<{ error?: string; [k: string]: any }> {
  try {
    const res = await fetch(url, {
      method, credentials: 'same-origin',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const out = await res.json().catch(() => ({}));
    return res.ok ? { ...out, error: undefined } : { ...out, error: out.error || 'That did not work. Try again.' };
  } catch {
    return { error: 'No connection. Reload the page to see what was saved.' };
  }
}

export function Stats({ items }: { items: { value: string; label: string }[] }) {
  return (
    <div className="px-4 py-3.5 grid gap-3" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {items.map((t) =>
      <div key={t.label}>
          <p className="text-[22px] leading-7 font-semibold text-[#222222]">{t.value}</p>
          <p className="text-[12px] leading-4 text-[#666666] mt-0.5">{t.label}</p>
        </div>
      )}
    </div>);

}

/** A row with a title, grey lines under it, and something on the right. */
export function Row({ title, lines = [], right, onClick, expanded, icon, children }: {
  title: React.ReactNode; lines?: (React.ReactNode | false | null | undefined)[]; right?: React.ReactNode;
  onClick?: () => void; expanded?: boolean; icon?: React.ReactNode; children?: React.ReactNode;
}) {
  const body = (
    <>
      {icon}
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] leading-[21px] font-medium text-[#222222]">{title}</span>
        {lines.filter(Boolean).map((l, i) => <span key={i} className="block text-[13px] leading-[18px] text-[#666666] mt-0.5">{l}</span>)}
      </span>
      {right != null && <span className="text-[15px] leading-[21px] font-semibold text-[#222222] whitespace-nowrap tabular-nums">{right}</span>}
      {onClick && right == null && <Icon name={expanded ? 'down' : 'right'} size={16} className="text-[#8A8A8A] self-center" />}
    </>);
  const look = 'w-full text-left flex gap-3 items-start px-4 py-3';
  return (
    <div>
      {onClick ?
      <button type="button" onClick={onClick} aria-expanded={expanded} className={`${look} hover:bg-[#FAFAFA]`}>{body}</button> :
      <div className={look}>{body}</div>}
      {children && <div className="px-4 pb-3.5">{children}</div>}
    </div>);

}

export function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onChange} className="shrink-0 w-12 h-11 flex items-center">
      <span className={`relative block w-12 h-7 rounded-full ${on ? 'bg-[#0B6B52]' : 'bg-[#BDBDBD]'}`}>
        <span className={`absolute top-[3px] w-[22px] h-[22px] rounded-full bg-white ${on ? 'right-[3px]' : 'left-[3px]'}`} />
      </span>
    </button>);

}

export function Field({ label, unit, children }: { label: string; unit?: string; children: React.ReactNode }) {
  return (
    <label className="block flex-1 min-w-0">
      <span className="block text-[13px] leading-[17px] text-[#666666] mb-1">{label}</span>
      <span className="flex items-center gap-1.5">{children}{unit && <span className="text-[13px] text-[#666666] whitespace-nowrap">{unit}</span>}</span>
    </label>);

}

/** A price: written with its comma, kept as a plain number. */
export function Amount({ value, onChange, ...rest }: { value: number | string | null | undefined; onChange: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const shown = value == null || value === '' ? '' : Number(value).toLocaleString('en-US');
  return <input {...rest} type="text" inputMode="numeric" autoComplete="off" value={shown} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} className={INPUT} />;
}

/** Two or three choices as round buttons, the picked one black. */
export function Chips<T extends string>({ options, value, onChange, label, className = '' }: {
  options: [T, string][]; value: T; onChange: (v: T) => void; label: string; className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={`flex flex-wrap gap-2 ${className}`}>
      {options.map(([id, name]) =>
      <button
        key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}
        className={`min-h-[44px] px-3.5 rounded-full border text-[13px] font-semibold ${value === id ? 'bg-[#222222] border-[#222222] text-white' : 'bg-white border-[#D5D5D5] text-[#222222]'}`}>
          {name}
        </button>
      )}
    </div>);

}

export function PricingTabs({ value, onChange }: { value: 'rates' | 'peers'; onChange: (tab: string) => void }) {
  return <Chips label="Pricing or competitors" className="-mt-1.5 mb-[22px]" options={[['rates', 'Pricing'], ['peers', 'Competitors']]} value={value} onChange={onChange} />;
}

export interface TableRow { key: string; cells: React.ReactNode[]; mine?: boolean; more?: React.ReactNode }
/** Figures in columns. A row with `more` opens in place. */
export function Table({ cols, head, rows }: { cols: string; head: string[]; rows: TableRow[] }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const line = 'grid gap-2 items-center px-4 py-2.5 w-full';
  const cell = (i: number) => `min-w-0 tabular-nums ${i ? 'text-right' : 'text-left'}`;
  return (
    <div>
      <div className={`${line} text-[12px] leading-[14px] text-[#666666]`} style={{ gridTemplateColumns: cols }}>
        {head.map((h, i) => <span key={i} className={cell(i)}>{h}</span>)}
      </div>
      {rows.map((r, n) => {
        const inside = r.cells.map((c, i) => <span key={i} className={cell(i)}>{c}</span>);
        const look = `${line} text-[13px] leading-[18px] text-[#222222] ${r.mine ? 'bg-[#F1F6FB] font-semibold' : ''} ${n ? 'border-t border-[#F0F0F0]' : ''}`;
        return (
          <React.Fragment key={r.key}>
            {r.more ?
            <button type="button" aria-expanded={open === r.key} onClick={() => setOpen(open === r.key ? null : r.key)} className={look} style={{ gridTemplateColumns: cols }}>{inside}</button> :
            <div className={look} style={{ gridTemplateColumns: cols }}>{inside}</div>}
            {r.more && open === r.key && <div className="px-4 pt-1 pb-3 text-[13px] leading-[19px] text-[#666666]">{r.more}</div>}
          </React.Fragment>);

      })}
    </div>);

}

/** What is about to happen, and the button that does it. */
export function Confirm({ title, text, action, busy, onYes, onNo }: {
  title: string; text: React.ReactNode; action: string; busy?: boolean; onYes: () => void; onNo: () => void;
}) {
  return (
    <div role="alertdialog" aria-label={title} className="rounded-[8px] bg-[#F7F7F7] p-3.5 mt-1">
      <p className="text-[15px] font-semibold text-[#222222]">{title}</p>
      <div className={`${NOTE} mt-1`}>{text}</div>
      <div className="flex flex-wrap gap-2 mt-3">
        <button type="button" disabled={busy} onClick={onYes} className={BTN_MAIN}>{busy ? 'One moment…' : action}</button>
        <button type="button" disabled={busy} onClick={onNo} className={BTN}>Cancel</button>
      </div>
    </div>);

}

export function Said({ error, done }: { error?: string; done?: string }) {
  if (error) return <p role="alert" className="mb-3 text-[13px] text-[#991B1B]">{error}</p>;
  return done ? <p role="status" className="mb-3 text-[13px] text-[#0B5C47]">{done}</p> : null;
}

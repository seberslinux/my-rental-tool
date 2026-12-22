import React, { useState } from 'react';
import { useLoad } from '../data/direct';
import { Copy } from './DirectBookingPage';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, Chips, Field, INPUT, NOTE, PAGE, Row, Stats, Table, cash, count, date, monthOf } from './PricingParts';

/**
 * Website: who visits scarboroughgetaways.com, where they come from, and
 * what that brings in bookings.
 *
 * From the app's own visitor counter (src/services/site-analytics.js): no
 * cookies and no banner, so every visitor is counted. A visitor counts
 * once a day; "where from" is the site, app or ad link of their first page.
 */

interface Report {
  from: string; to: string;
  totals: {
    visitors: number; pageviews: number; book_clicks: number; picked_dates: number; started_payment: number;
    enquiries: number; bookings: number; booked_value: number; conversion: number | null;
  };
  days: { day: string; visitors: number }[];
  sources: { source: string; visitors: number; book_clicks: number; bookings: number }[];
  unmatched_bookings: number;
  pages: { path: string; views: number }[];
  campaigns: { source: string; campaign: string; visitors: number; book_clicks: number }[];
  devices: Kind[]; languages: Kind[]; countries: Kind[];
  website_url: string | null; booking_base_url: string | null; booking_pages: { path: string; name: string }[];
}
/** Visitors of one kind; a null key is a visit from before it was recorded. */
interface Kind { key: string | null; visitors: number; book_clicks: number }

const BLUE = '#3A6EA5';
const WEBSITE_PAGES: [string, string][] = [['/', 'Home'], ['/the-scarborough-loft/', 'Scarborough Loft'], ['/hill-top-lodge/', 'Hilltop Lodge']];
const PAGE_NAMES: Record<string, string> = {
  ...Object.fromEntries(WEBSITE_PAGES), '/book/the-loft': 'Loft booking page', '/book/hill-top-lodge': 'Lodge booking page',
};
const DEVICES: Record<string, string> = { phone: 'Phone', tablet: 'Tablet', desktop: 'Computer' };
const SHORT: Record<string, string> = { GB: 'UK', US: 'US' };
const named = (type: 'region' | 'language') => {
  let names: Intl.DisplayNames | null = null;
  try { names = new Intl.DisplayNames(['en'], { type }); } catch { /* an old browser: the code itself */ }
  return (code: string) => { try { return names?.of(code) || code; } catch { return code; } };
};
const region = named('region');
const country = (code: string) => SHORT[code] || region(code);
const language = named('language');
const sourceName = (s: string) => (s === 'Direct' ? 'Typed the address' : s);
const share = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);

export function WebsitePage() {
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const { data, failed, load } = useLoad<Report>(`/api/website-analytics?days=${days}`);
  const t = data?.totals;
  return (
    <div className={PAGE}>
      <Chips label="Period" className="-mt-1.5 mb-[22px]" options={[['7', '7 days'], ['30', '30 days'], ['90', '90 days']]} value={days} onChange={setDays} />
      {failed && <div className="flex items-center gap-3 mb-[22px]"><p className={`${NOTE} flex-1`}>Could not read the website’s numbers just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>}
      {!data && !failed && <p role="status" className={NOTE}>Reading the numbers…</p>}
      {data && t && !failed &&
      <>
          <Group title="Visitors" right={t.pageviews ? `${count(t.pageviews, 'page')} viewed` : undefined}>
            <Stats items={[{ value: String(t.visitors), label: t.visitors === 1 ? 'visitor' : 'visitors' }, { value: String(t.book_clicks), label: 'looked at dates' }, { value: String(t.bookings), label: 'booked' }]} />
            {t.visitors === 0 && t.bookings === 0 ?
          <Row title="No visits in these days" lines={['Try a longer period.']} /> :
          <Row title={!t.bookings ? 'No bookings on the website' : t.conversion == null ? `${count(t.bookings, 'booking')}` : `${t.conversion >= 5 ? Math.round(t.conversion) : t.conversion}% of visitors booked`}
          lines={[`${t.bookings ? `Worth ${cash(t.booked_value)}. ` : ''}${t.enquiries ? `${t.enquiries} chose WhatsApp or email.` : 'Nobody chose WhatsApp or email.'}`]} />}
            {t.visitors > 0 && <div className="px-4 py-3.5"><DayBars days={data.days} /></div>}
          </Group>
          {t.visitors > 0 && <Steps t={t} />}
          {(data.sources.length > 0 || data.unmatched_bookings > 0) &&
        <Group title="Where they came from" note={data.unmatched_bookings > 0 ? 'Not known: they booked from a visit the app could not match, for example on another device.' : undefined}>
              <Table cols="1.6fr 1fr 1fr 1fr" head={['', 'Visitors', 'Looked', 'Booked']} rows={[
          ...data.sources.map((s) => ({ key: s.source, cells: [sourceName(s.source), s.visitors, s.book_clicks, s.bookings] })),
          ...(data.unmatched_bookings > 0 ? [{ key: ' unknown', cells: ['Not known', '–', '–', data.unmatched_bookings] }] : [])]} />
            </Group>
        }
          <Ads d={data} />
          {data.pages.length > 0 &&
        <Group title="Top pages">
              {data.pages.map((p) => <Row key={p.path} title={PAGE_NAMES[p.path] || data.booking_pages.find((b) => b.path === p.path)?.name || <span className="break-all">{p.path}</span>} right={count(p.views, 'view')} />)}
            </Group>
        }
          {t.visitors > 0 &&
        <Group title="Who visits" note="Counted without cookies. Each visitor counts once a day.">
              <Who title="Country" kinds={data.countries} name={country} note="Where the visitor’s network is registered, which can differ from where they are." />
              <Who title="Device" kinds={data.devices} name={(k) => DEVICES[k] || k} />
              <Who title="Language" kinds={data.languages} name={language} />
            </Group>
        }
        </>
      }
    </div>);

}

/** Visitors a day. Seven days name each day; longer periods only some. */
function DayBars({ days }: { days: Report['days'] }) {
  const W = 326, step = W / days.length, bar = step * 0.64;
  const top = Math.max(1, ...days.map((d) => d.visitors));
  const every = Math.ceil(days.length / 7);
  const from = monthOf(days[0].day), to = monthOf(days[days.length - 1].day);
  const best = days.reduce((a, b) => (b.visitors > a.visitors ? b : a));
  return (
    <>
      <svg role="img" aria-label={`Visitors a day. Most on ${date(best.day)}: ${best.visitors}`} width="100%" viewBox={`0 0 ${W} 92`} className="block">
        <path d={`M0 70H${W}`} stroke="#D5D5D5" />
        {days.map((d, i) => {
          const h = d.visitors / top * 64;
          const x = i * step + step / 2;
          return (
            <g key={d.day}>
              <title>{`${date(d.day)}: ${count(d.visitors, 'visitor')}`}</title>
              <rect x={i * step} y={0} width={step} height={92} fill="transparent" />
              {h > 0 && <rect x={x - bar / 2} y={70 - h} width={bar} height={h} fill={BLUE} />}
              {(days.length - 1 - i) % every === 0 && <text x={Math.min(Math.max(x, 7), W - 7)} y={86} textAnchor="middle" fontSize={11} fill="#5F5F5F">{Number(d.day.slice(8))}</text>}
            </g>);

        })}
      </svg>
      <p className="mt-1.5 text-[12px] leading-4 text-[#666666]">Visitors a day, {from === to ? from : `${from} to ${to}`}</p>
    </>);

}

/** The way to a booking, step by step, and where most people stop. */
function Steps({ t }: { t: Report['totals'] }) {
  const steps: [string, number][] = [['Visited the website', t.visitors], ['Looked at dates', t.book_clicks], ['Picked dates, saw a price', t.picked_dates], ['Started payment', t.started_payment], ['Booked', t.bookings]];
  const lost = steps.map(([, n], i) => (i ? steps[i - 1][1] - n : 0));
  const worst = Math.max(...lost);
  // Someone who books on another day or device is not in the steps before, so a later one can be larger.
  const uneven = lost.some((n) => n < 0);
  return (
    <Group title="Where people stop" note={uneven ? 'A step can be larger than the one before when someone books on another day or device.' : undefined}>
      <div className="px-4 py-3.5 flex flex-col gap-3">
        {steps.map(([label, n], i) => {
          const before = i ? steps[i - 1][1] : 0;
          return (
            <div key={label}>
              <div className="flex justify-between gap-3 text-[14px] leading-[18px] text-[#222222]">
                <span>{label}</span>
                <span className="font-semibold whitespace-nowrap tabular-nums">{n}{before > 0 && n <= before && <span className="font-normal text-[#666666]"> {share(n, before)}% went on</span>}</span>
              </div>
              <span className="block h-2.5 rounded-[5px] bg-[#F0F0F0] mt-[5px] overflow-hidden"><span className="block h-2.5 rounded-[5px]" style={{ background: BLUE, width: `${Math.min(100, share(n, t.visitors))}%` }} /></span>
              {i > 0 && worst > 0 && lost.indexOf(worst) === i && <p className="mt-1 text-[12px] leading-4 text-[#8A4B08]">Biggest drop: {worst} left here</p>}
            </div>);

        })}
      </div>
    </Group>);

}

const PLACES: [string, string][] = [['instagram', 'Instagram'], ['facebook', 'Facebook'], ['google', 'Google'], ['whatsapp', 'WhatsApp'], ['email', 'Email'], ['qr', 'Printed code'], ['other', 'Somewhere else']];

/** Links with a name in them, so each ad or post is counted apart. */
function Ads({ d }: { d: Report }) {
  const [making, setMaking] = useState(false);
  const pages = [
  ...(d.website_url ? WEBSITE_PAGES.map(([path, name]) => ({ name, url: d.website_url!.replace(/\/$/, '') + path })) : []),
  ...d.booking_pages.map((p) => ({ name: PAGE_NAMES[p.path] || p.name, url: (d.booking_base_url || window.location.origin) + p.path }))];
  const [page, setPage] = useState('');
  const [place, setPlace] = useState('instagram');
  const [other, setOther] = useState('');
  const [name, setName] = useState('');
  const source = place === 'other' ? other.trim() : place;
  const target = page || pages[0]?.url || '';
  const link = target && source && name.trim() ? `${target}?utm_source=${encodeURIComponent(source)}&utm_campaign=${encodeURIComponent(name.trim())}` : '';
  const some = d.campaigns.length > 0;
  return (
    <Group title="Ads and posts">
      {some && <Table cols="1.6fr 1fr 1fr" head={['', 'Visitors', 'Looked']} rows={d.campaigns.map((c) => ({ key: `${c.source} ${c.campaign}`, cells: [<>{c.campaign}<span className="block text-[12px] leading-4 text-[#666666]">{sourceName(c.source)}</span></>, c.visitors, c.book_clicks] }))} />}
      <Row
        icon={<span className="w-8 h-8 rounded-full bg-[#F0F0F0] text-[#5A5A5A] flex items-center justify-center shrink-0"><Icon name="link" size={17} /></span>}
        title={some ? 'Add another ad or post' : 'No tagged links yet'} lines={['Make a link for each ad or post to see which one brings guests.']}>
        <div className="pl-11">
          {!making ? <button type="button" disabled={!pages.length} onClick={() => setMaking(true)} className={BTN}>Make a link</button> :
          <div className="flex flex-col gap-3">
              <Field label="Page to open"><select value={target} onChange={(e) => setPage(e.target.value)} className={INPUT}>{pages.map((p) => <option key={p.url} value={p.url}>{p.name}</option>)}</select></Field>
              <Field label="Where you post it"><select value={place} onChange={(e) => setPlace(e.target.value)} className={INPUT}>{PLACES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
              {place === 'other' && <Field label="Which place"><input value={other} maxLength={60} onChange={(e) => setOther(e.target.value)} className={INPUT} /></Field>}
              <Field label="Name of the ad or post"><input value={name} maxLength={100} placeholder="Summer photo" onChange={(e) => setName(e.target.value)} className={INPUT} /></Field>
              {link && <p className={`${NOTE} break-all`}>{link}</p>}
              <div className="flex flex-wrap gap-2">
                {link && <Copy text={link}>Copy link</Copy>}
                <button type="button" onClick={() => setMaking(false)} className={BTN}>Close</button>
              </div>
            </div>
          }
        </div>
      </Row>
    </Group>);

}

/** Visitors split one way: the largest on one line, all of them when opened. */
function Who({ title, kinds, name, note }: { title: string; kinds: Kind[]; name: (key: string) => string; note?: string }) {
  const [open, setOpen] = useState(false);
  const total = kinds.reduce((s, k) => s + k.visitors, 0);
  const label = (k: Kind) => (k.key ? name(k.key) : 'Not known');
  const line = kinds.slice(0, 4).map((k, i) => {
    const l = label(k);
    return `${i && (title === 'Device' || !k.key) ? l.toLowerCase() : l} ${share(k.visitors, total)}%`;
  }).join(', ');
  return (
    <div>
      <Row title={title} lines={[line]} onClick={() => setOpen(!open)} expanded={open} />
      {open &&
      <div className="pb-2">
          <Table cols="1.6fr 1fr 1fr" head={['', 'Visitors', 'Looked']} rows={kinds.map((k) => ({ key: k.key || ' none', cells: [label(k), k.visitors, k.book_clicks] }))} />
          {note && <p className={`${NOTE} px-4 pt-1 pb-1`}>{note}</p>}
        </div>
      }
    </div>);

}

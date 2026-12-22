import React, { useCallback, useEffect, useState } from 'react';
import { AnalyticsData, Highlight, Period, csvUrl, loadAnalytics, monthsIn, yearBefore } from '../data/analytics';
import { shortHouse } from '../data/properties';
import { Unauthorized } from '../data/session';
import { Group } from './MenuList';
import { BTN, Chips, NOTE, PAGE, Row, Stats, Table, cash, count, monthOf } from './PricingParts';

/**
 * Analytics: what the year brought in, and who brought it.
 *
 * Two ways of counting meet here. The totals at the top spread a stay over
 * its nights, as Home and Business do. The months go by arrival, so a
 * booking is found in one month and not in pieces; the note under the
 * chart says so when long stays make that visible.
 */

type Tab = 'overview' | 'income' | 'occupancy' | 'guests';
interface Props { d: AnalyticsData; period: Period; houses: { id: number; name: string }[]; propertyId: number }

const BLUE = '#3A6EA5';
const LIGHT = '#8DB2D6';
const GREY = '#5A5A5A';
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const share = (a: number, b: number) => (b > 0 ? Math.round((100 * a) / b) : 0);
const one = (n: number) => String(Math.round(n * 10) / 10);
const channelName = (c: string) => (c === 'VRBO' ? 'Vrbo' : c);
const thisMonth = () => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`; };
const listed = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** "May", "May to July". */
const runOf = (from: string, to: string) => (from === to ? monthOf(from) : `${monthOf(from)} to ${monthOf(to)}`);
const signed = (now: number, before: number) => {
  if (!(before > 0)) return '–';
  const n = Math.round((100 * (now - before)) / before);
  return n > 0 ? `+${n}%` : n < 0 ? `−${-n}%` : '0%';
};
/** Nights taken of all the nights there were, over every house. */
const fullOf = ({ d, period }: Props) => {
  const months = monthsIn(period);
  const days = months.reduce((s, k) => s + new Date(Number(k.slice(0, 4)), Number(k.slice(5)), 0).getDate(), 0) * d.summary.properties_count;
  return { days, pct: share(d.summary.total_nights, days) };
};

/** Months a stay of four weeks or more fills but is not counted in. */
function longStayNote(d: AnalyticsData, period: Period): string {
  const shown = new Set(monthsIn(period));
  const start = new Map<string, Set<string>>();
  for (const s of d.long_stays) {
    const at = s.check_in.slice(0, 7);
    const last = new Date(Date.parse(`${s.check_out}T00:00:00Z`) - 864e5).toISOString().slice(0, 7);
    if (!shown.has(at)) continue;
    for (const k of shown) if (k > at && k <= last) start.set(at, (start.get(at) || new Set()).add(k));
  }
  const said = [...start].map(([at, ks]) => { const k = [...ks].sort(); return `Long stays that fill ${runOf(k[0], k[k.length - 1])} show in ${monthOf(at)}.`; });
  return ['A stay counts in the month it starts.', ...said].join(' ');
}

export function AnalyticsPage({ propertyId, period, houses }: { propertyId: number; period: Period; houses: { id: number; name: string }[] }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [data, setData] = useState<{ d: AnalyticsData; period: Period; propertyId: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async (live: () => boolean = () => true) => {
    setFailed(false);
    try {
      const d = await loadAnalytics(propertyId, period);
      if (live()) setData({ d, period, propertyId });
    } catch (e) {
      if (live() && !(e instanceof Unauthorized)) setFailed(true);
    }
  }, [propertyId, period]);
  useEffect(() => { let live = true; load(() => live); return () => { live = false; }; }, [load]);

  // The old figures stay up, greyed, until the new ones are in: never
  // last year's numbers under this year's name.
  const stale = !!data && (data.period !== period || data.propertyId !== propertyId);
  const props = data && { ...data, houses };
  return (
    <div className={PAGE}>
      <Chips label="Part of Analytics" className="-mt-1.5 mb-[22px] !gap-1.5 [&>button]:px-3" value={tab} onChange={setTab}
      options={[['overview', 'Overview'], ['income', 'Income'], ['occupancy', 'Occupancy'], ['guests', 'Guests']]} />
      {failed ?
      <div className="flex items-center gap-3">
          <p className={`${NOTE} flex-1`}>Could not read the figures just now.</p>
          <button type="button" onClick={() => load()} className={BTN}>Try again</button>
        </div> :
      !props ? <p role="status" className={NOTE}>Reading the figures…</p> :
      <div className={stale ? 'opacity-40' : ''} aria-busy={stale}>
          {props.d.summary.total_bookings === 0 ? <p className={NOTE}>No bookings in this time.</p> :
        tab === 'overview' ? <Overview {...props} /> :
        tab === 'income' ? <Income {...props} /> :
        tab === 'occupancy' ? <Occupancy {...props} /> :
        <Guests {...props} />}
        </div>
      }
    </div>);

}

function Overview(props: Props) {
  const { d, period } = props;
  const c = d.display_currency;
  const s = d.summary;
  const { days, pct } = fullOf(props);
  const current = period.from <= thisMonth() && thisMonth() <= period.to;
  const prior = d.prior_summary;
  // A year still running is set against the same days last year.
  // One that has not begun is still filling up, so it gets no verdict.
  const pair = !prior || period.from > thisMonth() ? null : current ? prior.so_far && [prior.so_far.this_year, prior.so_far.last_year] : prior.net_revenue > 0 ? [s.net_revenue, prior.net_revenue] : null;
  const diff = pair && Math.round((100 * (pair[0] - pair[1])) / pair[1]);
  const than = !/^\d{4}$/.test(period.id) ? 'the same time a year earlier' : current ? 'last year so far' : 'the year before';
  const when = period.id === String(new Date().getFullYear()) ? 'This year' : period.label[0].toUpperCase() + period.label.slice(1);
  return (
    <>
      <Group title={when} note={s.price_unknown.bookings ? `${count(s.price_unknown.bookings, 'booking')} without a price in Smoobu ${s.price_unknown.bookings === 1 ? 'counts' : 'count'} as R0.` : undefined}>
        <Stats items={[{ value: cash(s.total_revenue, c), label: 'from guests' }, { value: cash(s.net_revenue, c), label: 'you keep after fees' }]} />
        <Stats items={[
        { value: `${pct}%`, label: 'nights booked' }, { value: String(s.total_bookings), label: s.total_bookings === 1 ? 'booking' : 'bookings' },
        { value: cash(days ? s.total_revenue / days : 0, c), label: 'per night available' }]} />
        {pair && diff != null &&
        <Row
          title={diff === 0 ? `The same income as ${than}` : `${Math.abs(diff)}% ${diff > 0 ? 'more' : 'less'} income than ${than}`}
          lines={[`${cash(pair[0], c)} against ${cash(pair[1], c)}, after fees`]} />
        }
      </Group>

      <Group title="Month by month">
        <div className="px-4 py-3.5">
          <MonthChart {...props} />
          <p className="mt-2 text-[12px] leading-[17px] text-[#666666]">{longStayNote(d, period)}</p>
        </div>
      </Group>

      {d.highlights.length > 0 &&
      <Group title="What stands out">
          {d.highlights.map((h) => { const w = words(h, c); return <Row key={h.kind} title={w.title} lines={[w.text]} />; })}
        </Group>
      }

      {current && d.predictions.length > 0 &&
      <Group title="Expected next" right="From the same months before">
          {d.predictions.slice(0, 3).map((p) => <Row key={p.month} title={monthOf(p.month)} lines={[`About ${count(p.predicted_nights, 'night')}`]} right={cash(p.predicted_revenue, c)} />)}
        </Group>
      }
      <a href={csvUrl(props.propertyId)} download className={`${BTN} -mt-2`}>Download CSV</a>
    </>);

}

function words(h: Highlight, c: string): { title: string; text: string } {
  if (h.kind === 'month') {
    const pct = h.change_pct;
    return {
      title: `${monthOf(h.month)} is ${pct === 0 ? 'about the same as' : `${Math.abs(pct)}% ${pct > 0 ? 'above' : 'below'}`} last year`,
      text: `${cash(h.total, c)} against ${cash(h.last_year, c)}`,
    };
  }
  if (h.kind === 'quiet') {
    const vs = h.change_pct == null ? '' : h.change_pct === 0 ? ', the same as last year' : `, ${h.change_pct > 0 ? 'up' : 'down'} ${Math.abs(h.change_pct)}% on last year`;
    return { title: `${runOf(h.from, h.to)} ${h.from === h.to ? 'was' : 'were'} weak`, text: `${cash(h.total, c)}${vs}, with ${h.occupancy}% of nights booked` };
  }
  return { title: `${h.days.map((x) => `${DAY[x]}s`).join(' and ')} are the busiest arrival days`, text: `${h.count} of ${h.of} arrivals` };
}

function MonthChart({ d, period }: Props) {
  const months = monthsIn(period);
  const now = new Map(d.revenue_timeline.map((m) => [m.month, m]));
  const old = new Map((d.prior_summary?.revenue_timeline || []).map((m) => [m.month, m.total]));
  const bars = months.map((k) => ({ k, paid: now.get(k)?.paid || 0, booked: now.get(k)?.booked || 0, last: old.get(yearBefore(k)) || 0 }));
  const max = Math.max(1, ...bars.map((b) => Math.max(b.paid + b.booked, b.last)));
  const H = 114;
  const slot = 326 / bars.length;
  const w = Math.min(34.8, slot * 0.64);
  const x = (i: number) => slot * (i + 0.5);
  const y = (n: number) => 120 - (n / max) * H;
  const line = old.size > 0;
  const c = d.display_currency;
  return (
    <div className="max-w-[420px]">
      <svg role="img" aria-label="Income by month. The Income page has the same figures as a table." width="100%" viewBox="0 0 326 142" className="block">
        <path d="M0 120.5H326" stroke="#D5D5D5" strokeWidth="1" />
        {bars.map((b, i) =>
        <g key={b.k}>
            <title>{`${monthOf(b.k)}: ${cash(b.paid + b.booked, c)}${line ? `, last year ${cash(b.last, c)}` : ''}`}</title>
            <rect x={slot * i} y="0" width={slot} height="142" fill="transparent" />
            <rect x={x(i) - w / 2} y={y(b.paid)} width={w} height={120 - y(b.paid)} fill={BLUE} />
            <rect x={x(i) - w / 2} y={y(b.paid + b.booked)} width={w} height={y(b.paid) - y(b.paid + b.booked)} fill={LIGHT} />
            <text x={x(i)} y="136" textAnchor="middle" fontSize="11" fill="#5F5F5F">{monthOf(b.k)[0]}</text>
          </g>
        )}
        {line &&
        <g className="pointer-events-none">
            <polyline points={bars.map((b, i) => `${x(i)},${y(b.last)}`).join(' ')} fill="none" stroke={GREY} strokeWidth="1.5" strokeDasharray="4 3" />
            {bars.map((b, i) => <circle key={b.k} cx={x(i)} cy={y(b.last)} r="2.5" fill={GREY} />)}
          </g>
        }
      </svg>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 mt-2.5 text-[12px] text-[#5A5A5A]">
        {[['Stayed or paid', BLUE, 'rounded-[2px]'], ['Booked', LIGHT, 'rounded-[2px]'], ...(line ? [['Last year', GREY, 'rounded-full']] : [])].map(([name, colour, shape]) =>
        <span key={name} className="inline-flex items-center gap-1.5"><span className={`w-2.5 h-2.5 ${shape}`} style={{ background: colour }} />{name}</span>
        )}
      </div>
    </div>);

}

/** Names, bars and numbers. A bar with `more` opens in place. */
function Bars({ rows, unit = '' }: { rows: { name: string; n: number; more?: React.ReactNode }[]; unit?: string }) {
  const [open, setOpen] = useState('');
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <div className="px-4 py-2.5">
      {rows.map((r) => {
        const inside = (
          <>
            <span className="truncate">{r.name}</span>
            <span className="h-3 rounded-full bg-[#F0F0F0] overflow-hidden"><span className="block h-full rounded-full" style={{ width: `${(100 * r.n) / max}%`, background: BLUE }} /></span>
            <span className="text-right font-semibold tabular-nums">{r.n}{unit}</span>
          </>);
        const look = 'w-full grid grid-cols-[92px_minmax(0,136px)_1fr] sm:grid-cols-[140px_minmax(0,1fr)_64px] gap-2.5 items-center h-7 text-[13px] text-left text-[#222222]';
        return (
          <div key={r.name}>
            {r.more ? <button type="button" aria-expanded={open === r.name} onClick={() => setOpen(open === r.name ? '' : r.name)} className={look}>{inside}</button> : <div className={look}>{inside}</div>}
            {r.more && open === r.name && <p className={`${NOTE} pb-2`}>{r.more}</p>}
          </div>);

      })}
    </div>);

}

function Income(props: Props) {
  const { d, period, houses } = props;
  const [side, setSide] = useState<'gross' | 'net'>('gross');
  const [all, setAll] = useState(false);
  const c = d.display_currency;
  const s = d.summary;
  const months = monthsIn(period);
  const now = new Map(d.revenue_timeline.map((m) => [m.month, m]));
  const old = new Map((d.prior_summary?.revenue_timeline || []).map((m) => [m.month, m]));
  const worth = (m?: { total: number; deductions: number }) => (m ? m.total - (side === 'net' ? m.deductions : 0) : 0);
  const priced = s.total_bookings - s.price_unknown.bookings;
  const oneYear = months[0].slice(0, 4) === months[months.length - 1].slice(0, 4);
  const y = months[months.length - 1].slice(0, 4);
  const nights = (k: string) => d.occupancy_timeline.filter((o) => o.month === k).reduce((a, o) => a + o.nights, 0);
  // Empty of arrivals, yet slept in: a long stay from an earlier month.
  const empty = months.filter((k) => !now.get(k)?.total && nights(k) >= 15);
  const runs = d.top_revenue_periods;
  const house = [...d.revenue_by_property].sort((a, b) => b.total - a.total);
  const total = house.reduce((a, h) => a + h.total, 0);
  const full = (id: number) => share(d.occupancy_timeline.filter((o) => o.property_id === id).reduce((a, o) => a + o.nights, 0), fullOf(props).days / Math.max(1, s.properties_count));
  return (
    <>
      <Group title="Income">
        <Stats items={[{ value: cash(s.total_revenue, c), label: 'from guests' }, { value: cash(s.net_revenue, c), label: 'you keep' }]} />
        <Stats items={[{ value: `${share(s.total_deductions, s.total_revenue)}%`, label: 'goes to fees' }, { value: cash(priced ? s.total_revenue / priced : 0, c), label: 'average booking' }]} />
      </Group>

      <h2 className="text-[15px] font-semibold text-[#222222] pb-2">Against last year</h2>
      <Chips label="Which income" className="mb-3" options={[['gross', 'From guests'], ['net', 'You keep']]} value={side} onChange={setSide} />
      <Group note={empty.length ? `${listed(empty.map(monthOf))} ${empty.length === 1 ? 'is' : 'are'} empty because long stays from earlier filled ${empty.length === 1 ? 'it' : 'them'}.` : undefined}>
        <Table cols="1.2fr 1fr 1fr .8fr" head={['', oneYear ? y : 'Income', oneYear ? String(Number(y) - 1) : 'Year before', 'Change']} rows={months.map((k) => {
          const m = now.get(k);
          const n = nights(k);
          return {
            key: k,
            cells: [oneYear ? monthOf(k) : `${monthOf(k).slice(0, 3)} ${k.slice(0, 4)}`, cash(worth(m), c), cash(worth(old.get(yearBefore(k))), c), signed(worth(m), worth(old.get(yearBefore(k))))],
            more: m && m.bookings ?
            `${count(m.bookings, 'booking')} for ${count(m.nights, 'night')}, ${cash(m.total / Math.max(1, m.nights), c)} a night. ${cash(m.deductions, c)} went to fees. ${count(n, 'night')} taken in the month itself.` :
            `No arrivals. ${count(n, 'night')} taken.`,
          };
        })} />
      </Group>

      {house.length > 1 &&
      <Group title="By house">
          <Bars unit="%" rows={house.map((h) => ({
          name: shortHouse(h.property, houses), n: share(h.total, total),
          more: `${cash(h.total, c)} from ${count(h.bookings, 'booking')}, ${cash(h.total / Math.max(1, h.nights), c)} a night. ${full(h.property_id)}% of nights booked, ${one(h.nights / Math.max(1, h.bookings))} nights a stay.${h.top_platform ? ` Most came from ${channelName(h.top_platform)}.` : ''}`,
        }))} />
        </Group>
      }

      {runs.length > 0 &&
      <>
          <Group title="Best runs without a gap">
            {(all ? runs : runs.slice(0, 4)).map((r) =>
          <Row key={r.start} title={dates(r.start, r.end)} lines={[`${count(r.bookings, 'booking')}, ${count(r.nights, 'night')}`]} right={cash(r.revenue, c)} />
          )}
          </Group>
          {runs.length > 4 && !all && <button type="button" onClick={() => setAll(true)} className={`${BTN} -mt-2 mb-[22px]`}>Show all {runs.length}</button>}
        </>
      }
    </>);

}

/** "6 to 24 September"; the year only where it is not this one. */
function dates(a: string, b: string): string {
  const y = String(new Date().getFullYear());
  const day = (s: string) => Number(s.slice(8, 10));
  const yr = (s: string) => (s.slice(0, 4) === y ? '' : ` ${s.slice(0, 4)}`);
  const same = a.slice(0, 4) === b.slice(0, 4);
  return `${day(a)}${a.slice(0, 7) === b.slice(0, 7) ? '' : ` ${monthOf(a)}${same ? '' : yr(a)}`} to ${day(b)} ${monthOf(b)}${yr(b)}`;
}

const LEAD: [string, string][] = [['0-1 days', '0 to 1 day'], ['2-7 days', '2 to 7 days'], ['8-14 days', '8 to 14 days'], ['15-30 days', '15 to 30 days'], ['31-60 days', '31 to 60 days'], ['60+ days', 'Over 60 days']];
const TIMES: [string, number, number][] = [['Morning', 6, 12], ['Afternoon', 12, 18], ['Evening', 18, 24], ['Night', 0, 6]];

function Occupancy(props: Props) {
  const { d, period, houses, propertyId } = props;
  const c = d.display_currency;
  const s = d.summary;
  const old = d.prior_summary;
  const months = monthsIn(period);
  const taken = new Map(d.occupancy_timeline.map((o) => [`${o.property_id} ${o.month}`, o.occupancy_rate]));
  const shown = houses.filter((h) => !propertyId || h.id === propertyId);
  const lead = new Map(d.lead_time_distribution.map((l) => [l.bucket, l]));
  const los = new Map(d.los_distribution.map((l) => [l.nights, l.count]));
  const stays = ['1', '2', '3', '4', '5', '6', '7+'].map((k) => ({ k, n: los.get(k) || 0 }));
  const most = Math.max(1, ...stays.map((x) => x.n));
  const slot = 326 / stays.length;
  const w = Math.min(34.8, slot * 0.64);
  const inOn = new Map(d.dow_stats.map((x) => [x.day, x.bookings_starting]));
  const outOn = new Map(d.checkout_dow_stats.map((x) => [x.day, x.count]));
  const times = TIMES.map(([name, a, b]) => ({ name, n: d.hour_distribution.filter((h) => h.hour >= a && h.hour < b).reduce((t, h) => t + h.count, 0) }));
  const average = d.revenue_by_property.filter((h) => h.bookings).map((h) => `${shortHouse(h.property, houses)} ${one(h.nights / h.bookings)}`);
  const shade = (n: number) => (n >= 75 ? 'bg-[#3A6EA5] text-white' : n >= 50 ? 'bg-[#D6E4F1] text-[#222222]' : 'bg-[#F0F4F8] text-[#222222]');
  const cols = { gridTemplateColumns: `40px repeat(${months.length}, minmax(22px, 1fr))` };
  return (
    <>
      <Group title="Occupancy and price">
        <Stats items={[{ value: `${fullOf(props).pct}%`, label: 'nights booked' }, { value: cash(s.avg_adr, c), label: 'average night' }, { value: one(s.avg_los), label: 'nights a stay' }]} />
        {old && old.total_bookings > 0 && <Row title={/^\d{4}$/.test(period.id) ? 'Last year' : 'The year before'} lines={[`${old.avg_occupancy}% booked, ${cash(old.avg_adr, c)} a night, ${one(old.avg_los)} nights a stay`]} />}
      </Group>

      <Group title="How full, month by month">
        <div className="px-4 py-3.5 overflow-x-auto">
          <div className="grid gap-0.5 text-[11px] text-[#666666] text-center" style={cols}><span />{months.map((m) => <span key={m} title={monthOf(m)}>{monthOf(m)[0]}</span>)}</div>
          {shown.map((h) =>
          <div key={h.id} className="grid gap-0.5 items-center mt-[3px] text-[13px] text-[#222222]" style={cols}>
              <span className="truncate" title={h.name}>{shortHouse(h.name, houses)}</span>
              {months.map((m) => { const n = taken.get(`${h.id} ${m}`) || 0; return <span key={m} title={`${monthOf(m)}: ${n}%`} className={`h-8 rounded-[4px] flex items-center justify-center text-[10px] font-semibold tabular-nums ${shade(n)}`}>{n}</span>; })}
            </div>
          )}
          <p className="text-[12px] text-[#666666] mt-2">% of nights taken</p>
        </div>
      </Group>

      <Group title="How early guests book" right="Average night" note={`On average ${count(s.avg_lead_time, 'day')} before they arrive.`}>
        <Table cols="1.4fr 1fr 1fr" head={['Before arrival', 'Bookings', 'A night']} rows={LEAD.map(([k, name]) => {
          const l = lead.get(k);
          return { key: k, cells: [name, l?.count || 0, l?.avg_ppn ? cash(l.avg_ppn, c) : '–'] };
        })} />
      </Group>

      <Group title="How long they stay">
        <div className="px-4 py-3.5">
          <svg role="img" aria-label={`Bookings by nights stayed: ${stays.map((x) => `${x.k} ${x.k === '1' ? 'night' : 'nights'} ${x.n}`).join(', ')}`} width="100%" viewBox="0 0 326 112" className="block max-w-[420px]">
            <path d="M0 90.5H326" stroke="#D5D5D5" strokeWidth="1" />
            {stays.map((x, i) =>
            <g key={x.k}>
                <title>{`${x.k} ${x.k === '1' ? 'night' : 'nights'}: ${count(x.n, 'booking')}`}</title>
                <rect x={slot * i} y="0" width={slot} height="112" fill="transparent" />
                <rect x={slot * (i + 0.5) - w / 2} y={90 - (84 * x.n) / most} width={w} height={(84 * x.n) / most} fill={BLUE} />
                <text x={slot * (i + 0.5)} y="106" textAnchor="middle" fontSize="11" fill="#5F5F5F">{x.k}</text>
              </g>
            )}
          </svg>
          <p className="mt-2 text-[12px] leading-[17px] text-[#666666]">Bookings by nights stayed. On average: {average.join(', ')}.</p>
        </div>
      </Group>

      <Group title="Arrival and departure days">
        <Table cols="1fr repeat(7, minmax(0, 1fr))" head={['', ...WEEK.map((x) => DAY[x].slice(0, 3))]} rows={[
        { key: 'in', cells: ['In', ...WEEK.map((x) => inOn.get(x) || 0)] },
        { key: 'out', cells: ['Out', ...WEEK.map((x) => outOn.get(x) || 0)] }]} />
      </Group>

      {times.some((t) => t.n > 0) && <Group title="When they book"><Bars rows={times} /></Group>}
    </>);

}

const SHORT: Record<string, string> = { GB: 'UK', US: 'USA', AE: 'UAE' };
const LONG: Record<string, string> = { 'United Kingdom': 'UK', 'United States': 'USA', 'United States of America': 'USA', 'United Arab Emirates': 'UAE' };
/** Channels send "ZA", "za" or "South Africa": one name for each. */
function named(raw: string, type: 'region' | 'language'): string {
  const v = raw.trim();
  if (type === 'region' && SHORT[v.toUpperCase()]) return SHORT[v.toUpperCase()];
  if (LONG[v]) return LONG[v];
  if (!/^[a-z]{2}(-[a-z]{2})?$/i.test(v)) return v[0].toUpperCase() + v.slice(1);
  try {
    return new Intl.DisplayNames(['en'], { type }).of(type === 'region' ? v.toUpperCase() : v.slice(0, 2).toLowerCase()) || v;
  } catch { return v; }
}

function TopBars({ title, items, known, all, top }: { title: string; items: { name: string; n: number }[]; known: number; all: number; top: number }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const sum = new Map<string, number>();
  for (const i of items) sum.set(i.name, (sum.get(i.name) || 0) + i.n);
  const rows = [...sum].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
  const few = rows.length <= top + 1 || open ? rows : rows.slice(0, top);
  const others = known - few.reduce((s, r) => s + r.n, 0);
  return (
    <>
      <Group title={title} right={known < all ? `Known for ${known}` : undefined}>
        <Bars rows={others > 0 ? [...few, { name: 'Others', n: others }] : few} />
      </Group>
      {few.length < rows.length && <button type="button" onClick={() => setOpen(true)} className={`${BTN} -mt-2 mb-[22px]`}>Show all</button>}
    </>);

}

function Guests({ d }: Props) {
  const c = d.display_currency;
  const g = d.guest_demographics;
  const all = d.summary.total_bookings;
  const channels = d.channel_stats.map((x) => ({ ...x, count: x.bookings + x.price_unknown })).sort((a, b) => b.count - a.count);
  const lost = d.cancellations_by_channel.filter((x) => x.cancelled > 0).sort((a, b) => b.total - a.total);
  const directLong = d.long_stays.some((s) => s.channel === 'Direct');
  return (
    <>
      <TopBars title="Where guests come from" top={4} all={all} known={g.countries_known} items={g.top_countries.map((x) => ({ name: named(x.country, 'region'), n: x.count }))} />
      <TopBars title="Language" top={2} all={all} known={g.languages_known} items={g.top_languages.map((x) => ({ name: named(x.language, 'language'), n: x.count }))} />
      <Group title="Channels" note={directLong ? 'Direct includes the long stays, so its price a night is lower.' : undefined}>
        <Table cols="1.3fr .9fr 1.1fr .9fr" head={['', 'Bookings', 'Income', 'A night']} rows={channels.map((x) => ({
          key: x.channel,
          cells: [channelName(x.channel), x.count, x.bookings ? cash(x.revenue, c) : 'Unknown', x.bookings ? cash(x.adr, c) : '–'],
          more: `${share(x.count, all)}% of bookings.${x.bookings ? ` ${one(x.avg_los)} nights a stay, booked ${count(x.avg_lead_time, 'day')} ahead on average.` : ''}${x.price_unknown ? ` ${count(x.price_unknown, 'booking')} without a price in Smoobu.` : ''}`,
        }))} />
      </Group>
      {lost.length > 0 &&
      <Group title="Cancelled">
          <Table cols="1.4fr 1fr 1fr" head={['', 'Cancelled', 'Share']} rows={lost.map((x) => ({ key: x.channel, cells: [channelName(x.channel), `${x.cancelled} of ${x.total}`, `${x.rate}%`] }))} />
        </Group>
      }
    </>);

}

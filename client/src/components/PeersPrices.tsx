import React, { useMemo, useState } from 'react';
import { Group } from './MenuList';
import type { Analysis } from './PeerAnalysis';
import { BTN, Chips, INPUT, NOTE, PAGE, Table, cash, count, date, monthOf, shortDate } from './PricingParts';
import { PropertyPeers, cleaningSummary, defaultStay, nightlyRows, shortName, stayDates, stayTable } from './peersShared';

/**
 * The same stay at every house, and how full everybody is ahead.
 *
 * Two ways to read a price. What a guest pays is what they compare. "Your
 * rate" takes the cleaning and what Airbnb adds back off, for everyone the
 * same way, so it can be set beside the rate in Smoobu.
 */

type Basis = 'guest' | 'rate';

export function PeersPrices({ p, a }: { p: PropertyPeers; a?: Analysis }) {
  const c = p.currency || 'ZAR';
  const dates = stayDates(p);
  // The first weekend is often sold out everywhere; start where there is
  // something to compare: our price beside at least three others, if any.
  const first = useMemo(() => {
    const sized = dates.map((d) => { const r = stayTable(p, a, d).rows.filter((x) => x.b); return { d, n: r.length, mine: r.some((x) => x.l.is_own) }; });
    const best = sized.find((s) => s.mine && s.n >= 4) || [...sized].sort((x, y) => y.n - x.n)[0];
    return best?.n ? best.d : defaultStay(p);
  }, [p, a]);
  const [pick, setPick] = useState(first ? `${first.kind}:${first.i}` : '');
  const [choosing, setChoosing] = useState(false);
  const [basis, setBasis] = useState<Basis>('guest');
  const stay = dates.find((d) => `${d.kind}:${d.i}` === pick) || first;
  const table = stay && stayTable(p, a, stay);
  const priced = table ? table.rows.filter((r) => r.b) : [];
  const booked = table ? table.rows.filter((r) => r.booked).length : 0;
  const night = (b: { nightly: number; fees: number }) => cash(basis === 'guest' ? b.nightly + b.fees : b.nightly, c);
  const guessed = priced.some((r) => !r.b!.cleaningMeasured);
  const cleaning = cleaningSummary(p, (n) => cash(n, c));

  const heat = [
    ...(p.own ? [{ name: 'You', v: p.own.months }] : []),
    ...(p.benchmark ? [{ name: shortName(p.benchmark.name), v: p.benchmark.months }] : []),
    { name: 'Typical', v: p.peer_median }];
  const cols = { gridTemplateColumns: `74px repeat(${p.months.length}, minmax(0, 1fr))` };
  const shade = (n: number | null) => n == null ? 'bg-[#F7F7F7] text-[#8A8A8A]' : n >= 75 ? 'bg-[#3A6EA5] text-white' : n >= 50 ? 'bg-[#D6E4F1] text-[#222222]' : 'bg-[#F0F4F8] text-[#222222]';

  return (
    <div className={PAGE}>
      <Chips label="Which price" className="-mt-1.5 mb-[22px]" options={[['guest', 'What guests pay'], ['rate', 'As your Smoobu rate']]} value={basis} onChange={setBasis} />

      {!stay || !table ? <p className={`${NOTE} mb-[22px]`}>No prices read yet.</p> :
      <>
          <Group title={`Two nights from ${date(stay.date, true)}`}
        note={[
        basis === 'guest' ? 'What an Airbnb guest pays before the service fee.' : `A night without cleaning and without the ${table.markup}% Airbnb adds. The total is still what the guest pays.`,
        booked ? `${count(booked, 'house')} already booked ${booked === 1 ? 'is' : 'are'} left out.` : '',
        guessed ? 'A ~ is the usual cleaning fee, not that house’s own.' : ''].filter(Boolean).join(' ')}>
            <Table cols="1.6fr 1fr 1fr 1fr" head={['House', 'A night', 'Cleaning', 'Total']} rows={[
          ...priced.map(({ l, b, leader }) => ({
            key: String(l.id), mine: l.is_own,
            cells: [
            l.is_own ? 'You' : <a href={l.url} target="_blank" rel="noreferrer" title={leader ? 'One of the most expensive' : undefined} className="hover:underline">{shortName(l.name)}</a>,
            night(b!), `${b!.cleaning ? cash(b!.cleaning, c) : 'None'}${b!.cleaningMeasured ? '' : '~'}`, cash(b!.total, c)],
          })),
          ...(table.median ? [{ key: 'typical', cells: [<span className="text-[#666666]">Typical</span>, night(table.median), cash(table.median.cleaning, c), cash(table.median.total, c)] }] : [])]} />
          </Group>
          {choosing ?
        <select aria-label="First night" autoFocus value={`${stay.kind}:${stay.i}`} onChange={(e) => { setPick(e.target.value); setChoosing(false); }} className={`${INPUT} -mt-2 mb-[22px]`}>
              {dates.map((d) => <option key={`${d.kind}:${d.i}`} value={`${d.kind}:${d.i}`}>{date(d.date, true)}</option>)}
            </select> :
        <button type="button" onClick={() => setChoosing(true)} className={`${BTN} -mt-2 mb-[22px]`}>Choose other dates</button>
        }
        </>
      }

      <div id="months" className="scroll-mt-4">
        <Group title="Months ahead">
          <div className="px-4 py-3.5">
            <div className="grid gap-[3px] items-center text-[11px] text-[#666666] text-center" style={cols}><span />{p.months.map((m) => <span key={m}>{monthOf(m).slice(0, 3)}</span>)}</div>
            {heat.map((h) =>
            <div key={h.name} className="grid gap-[3px] items-center mt-[3px] text-[12px] text-[#222222]" style={cols}>
                <span className="truncate">{h.name}</span>
                {h.v.map((n, i) => <span key={i} className={`h-8 rounded-[4px] flex items-center justify-center text-[11px] font-semibold tabular-nums ${shade(n)}`}>{n ?? '–'}</span>)}
              </div>
            )}
            <p className="text-[12px] text-[#666666] mt-2">% of nights taken</p>
          </div>
        </Group>
      </div>

      <Ahead title="Weekend prices" p={p} a={a} kind="weekend" basis={basis} />
      <Ahead title="Weekday prices" p={p} a={a} kind="weekday" basis={basis} />
      <p className={NOTE}>{cleaning ? `${cleaning} ` : ''}“Typical” is the middle of the group, without you and the most expensive houses. Prices are for {count(p.guests || 2, 'guest')}.</p>
    </div>);

}

function Ahead({ title, p, a, kind, basis }: { title: string; p: PropertyPeers; a?: Analysis; kind: 'weekend' | 'weekday'; basis: Basis }) {
  if (!p.prices) return null;
  const { dates, rows } = nightlyRows(p, a, kind, basis);
  // A date nobody has a price for says nothing.
  const keep = dates.map((_, i) => i).filter((i) => rows.some((r) => typeof r.values[i] === 'number'));
  if (!keep.length) return null;
  const cell = (v: number | 'sold' | null) => v == null ? '–' : v === 'sold' ? 'Sold' : cash(v, p.currency);
  return (
    <Group title={title} right={basis === 'guest' ? 'A night, with cleaning' : 'A night, without cleaning'}>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px] leading-[18px] text-[#222222] tabular-nums">
          <thead><tr className="text-[12px] text-[#666666]"><th className="sticky left-0 bg-white" />{keep.map((i) => <th key={i} scope="col" className="font-normal text-right pl-3 py-2.5 last:pr-4 whitespace-nowrap">{shortDate(dates[i])}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, n) =>
            <tr key={r.name} className={`${n ? 'border-t border-[#F0F0F0]' : ''} ${r.mine ? 'bg-[#F1F6FB] font-semibold' : ''}`}>
                <th scope="row" className={`sticky left-0 text-left pl-4 py-2.5 whitespace-nowrap ${r.mine ? 'bg-[#F1F6FB] font-semibold' : 'bg-white font-normal'}`}>{r.name === 'Others (median)' ? 'Typical' : shortName(r.name)}</th>
                {keep.map((i) => <td key={i} className="text-right pl-3 py-2.5 last:pr-4 whitespace-nowrap">{cell(r.values[i])}</td>)}
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Group>);

}

import React, { useCallback, useEffect, useState } from 'react';
import { shortHouse } from '../data/properties';
import { apiGet, Unauthorized } from '../data/session';
import { Group, MenuRow } from './MenuList';

/**
 * Business: how it is going, and the pages for changing it.
 *
 * The figures are the ones Home's summary is written from, so the two can
 * never disagree. A comparison with nothing to compare is left out rather
 * than drawn as a zero.
 */

type Verdict = 'ahead' | 'behind' | 'same';
interface Change { change_pct: number; direction: 'up' | 'down' | 'same' }
interface Standing {
  currency: string;
  kept_this_year: number;
  income: Change | null;
  month: (Change & { label: string }) | null;
  last_year: { month: string; key: string; booked: number; last_year: number | null; verdict: Verdict | null; ended_pct: number | null }[];
  similar: { id: number; name: string; months: { month: string; key: string; own_pct: number | null; similar_pct: number | null; verdict: Verdict | null }[] }[];
  rating: { property: string; rating: number; reviews: number } | null;
  offer_percent: number | null;
  reviews_waiting: number;
}

const PILL: Record<string, [string, string]> = {
  ahead: ['Ahead', 'bg-[#EAF4F0] text-[#0B5C47]'],
  behind: ['Behind', 'bg-[#FAEEDA] text-[#7A470A]'],
  same: ['Same', 'bg-[#F0F0F0] text-[#5A5A5A]'],
  mixed: ['Mixed', 'bg-[#F0F0F0] text-[#5A5A5A]'],
};
function Pill({ kind }: { kind: string | null }) {
  if (!kind) return <span />;
  return <span className="text-right"><span className={`inline-block text-[12px] leading-[15px] font-semibold px-2 py-[3px] rounded-[6px] whitespace-nowrap ${PILL[kind][1]}`}>{PILL[kind][0]}</span></span>;
}
const signed = (c: Change) => c.direction === 'same' ? 'Same' : `${c.direction === 'up' ? '+' : '−'}${c.change_pct}%`;
const money = (n: number, cur: string) => `${cur === 'ZAR' ? 'R' : `${cur} `}${Math.round(n).toLocaleString('en-US')}`;
const listed = (xs: string[]) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
/** One word for a month over all the houses. */
const overall = (vs: (Verdict | null)[]) => {
  const known = [...new Set(vs.filter(Boolean))] as Verdict[];
  return known.length === 0 ? null : known.length === 1 ? known[0] : 'mixed';
};

export function BusinessPage({ propertyId = 0, houses, isAdmin, onNavigate, onOpenReviews }: {
  propertyId?: number;
  houses: { id: number; name: string }[];
  isAdmin: boolean;
  onNavigate: (tab: string) => void;
  onOpenReviews: () => void;
}) {
  const [data, setData] = useState<Standing | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async (live: () => boolean = () => true) => {
    try {
      const d = await apiGet<{ standing: Standing | null }>(`/api/home/business${propertyId ? `?property_id=${propertyId}` : ''}`);
      if (live()) { setData(d.standing); setFailed(false); }
    } catch (e) {
      if (live() && !(e instanceof Unauthorized)) setFailed(true);
    }
  }, [propertyId]);
  useEffect(() => {
    let live = true;
    setData(null);
    load(() => live);
    return () => { live = false; };
  }, [load]);

  const tiles = data ? [
  ...(data.income ? [{ value: signed(data.income), label: 'income so far, on last year' }] : []),
  ...(data.month ? [{ value: signed(data.month), label: `${data.month.label} on last ${data.month.label}` }] : [])] : [];
  const compared = data ? data.last_year.filter((m) => m.last_year != null) : [];
  const ended = compared.filter((m) => m.ended_pct != null);
  const similar = data ? data.similar : [];
  const which = propertyId ? houses.find((h) => h.id === propertyId)?.name : houses.length === 2 ? 'Both houses' : houses.length > 2 ? 'All houses' : undefined;
  const cols = { gridTemplateColumns: `1.2fr repeat(${similar.length}, minmax(0, 1fr)) .9fr` };

  return (
    <div className="mx-auto max-w-[560px] px-4 pt-[22px] pb-5">
      <Group title="How you are doing">
        {failed &&
        <div className="px-4 py-3 flex items-center gap-3 text-[14px] text-[#666666]">
            <span className="flex-1">Could not work this out just now.</span>
            <button onClick={() => load()} className="font-semibold text-[#D91C45]">Try again</button>
          </div>
        }
        {tiles.length > 0 &&
        <div className="px-4 py-3.5 grid grid-cols-2 gap-3">
            {tiles.map((t) =>
          <div key={t.label}>
                <p className="text-[22px] leading-7 font-semibold text-[#222222]">{t.value}</p>
                <p className="text-[12px] leading-4 text-[#666666] mt-0.5">{t.label}</p>
              </div>
          )}
          </div>
        }
        <MenuRow icon="chart" title="See all results"
        text={data ? `You keep ${money(data.kept_this_year, data.currency)} this year after fees` : undefined}
        onClick={() => onNavigate('analytics')} />
      </Group>

      {compared.length > 0 &&
      <Group title="Against last year" right={which}
      note={ended.length ? `Last year, ${listed(ended.map((m, i) => `${m.month} ${i ? '' : 'ended '}${m.ended_pct}%${i ? '' : ' full'}`))}.` : undefined}>
          <div>
            <div className="grid grid-cols-[1.2fr_.6fr_1.2fr_.9fr] gap-2 items-center px-4 py-2.5 text-[12px] leading-[14px] text-[#666666]">
              <span>Nights booked</span><span className="text-right">Now</span><span className="text-right">This time last year</span><span />
            </div>
            {compared.map((m, i) =>
          <div key={m.key} className={`grid grid-cols-[1.2fr_.6fr_1.2fr_.9fr] gap-2 items-center px-4 py-2.5 text-[13px] leading-[18px] text-[#222222] tabular-nums ${i ? 'border-t border-[#F0F0F0]' : ''}`}>
                <span>{m.month}</span><span className="text-right">{m.booked}</span><span className="text-right">{m.last_year}</span><Pill kind={m.verdict} />
              </div>
          )}
          </div>
        </Group>
      }

      {similar.length > 0 &&
      <Group title="Against similar places" note={similar.length > 2 ? 'The second figure is how full similar places are.' : undefined}>
          <div>
            <div className="grid gap-2 items-center px-4 py-2.5 text-[12px] leading-[14px] text-[#666666]" style={cols}>
              <span>Nights booked</span>{similar.map((h) => <span key={h.id} className="text-right truncate" title={h.name}>{shortHouse(h.name, houses)}</span>)}<span />
            </div>
            {similar[0].months.map((m, i) =>
          <div key={m.key} className={`grid gap-2 items-center px-4 py-3 text-[13px] leading-[18px] text-[#222222] tabular-nums ${i ? 'border-t border-[#F0F0F0]' : ''}`} style={cols}>
                <span>{m.month}</span>
                {similar.map((h) => {
              const x = h.months[i];
              return (
                <span key={h.id} className="text-right whitespace-nowrap">
                      <b className="font-semibold">{x.own_pct == null ? 'No data' : `${x.own_pct}%`}</b>
                      {x.similar_pct != null && <span className="block text-[12px] text-[#666666]">{similar.length > 2 ? 'vs' : 'others'} {x.similar_pct}%</span>}
                    </span>);

            })}
                <Pill kind={overall(similar.map((h) => h.months[i].verdict))} />
              </div>
          )}
          </div>
        </Group>
      }

      <Group title="Get guests">
        <MenuRow icon="tag" title="Pricing" text="Open nights, prices and competitors" onClick={() => onNavigate('rates')} />
        <MenuRow icon="link" title="Direct bookings"
        text={data && data.offer_percent ? `Payment links and the ${data.offer_percent}% offer for past guests` : 'Payment links and offers for past guests'}
        onClick={() => onNavigate('direct')} />
        <MenuRow icon="star" title="Reviews"
        text={data && data.reviews_waiting ? `${data.reviews_waiting} from direct guests to read` : data && data.rating ? `${data.rating.property}: ${data.rating.rating} from ${data.rating.reviews} reviews` : 'What guests said'}
        onClick={onOpenReviews} />
        {isAdmin && <MenuRow icon="globe" title="Website" text="Visitors and where they come from" onClick={() => onNavigate('website')} />}
      </Group>

      <Group title="See results">
        <MenuRow icon="wallet" title="Money" text="What comes in, and when" onClick={() => onNavigate('money')} />
        <MenuRow icon="chart" title="Analytics" text="Income, occupancy, guests and channels" onClick={() => onNavigate('analytics')} />
      </Group>
    </div>);

}

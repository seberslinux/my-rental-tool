import React, { useState } from 'react';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, NOTE, PAGE, Row, Table, cash, date, send } from './PricingParts';
import { shortName } from './peersShared';

/**
 * What the better-selling houses have that yours does not: the features a
 * guest chooses by, set beside price and nights taken, and review scores.
 */

interface Feature {
  name: string; kind: 'build' | 'policy' | 'view'; you: boolean | null; with: number; without: number;
  price_with: number | null; price_without: number | null; occupancy_with: number | null; occupancy_without: number | null;
  price_premium: number | null; occupancy_gap: number | null; holders: string[];
}
interface Leader { name: string; is_benchmark: boolean; price: number | null; occupancy: number | null; rating: number | null; reviews: number | null; has_and_you_lack: string[] }
export interface FeatureProps {
  id: number; name: string; currency: string;
  snapshots: { taken: number; of: number; latest: string | null };
  you: { rating: number | null; reviews: number | null; category_ratings: Record<string, number> | null; photos: number | null; features: string[] } | null;
  market_median: { rating: number | null; photos: number | null; value: number | null; cleanliness: number | null; accuracy: number | null };
  features: Feature[]; shortlist: Feature[]; leaders: Leader[];
}

const RECORDS = [['bookings', 'Bookings'], ['prices', 'Prices'], ['calendar', 'Calendar changes'], ['snapshots', 'Listings over time'], ['listings', 'Listings'], ['runs', 'Readings']];

function why(f: Feature) {
  const bits = [
  f.price_premium ? `ask ${Math.abs(f.price_premium)}% ${f.price_premium > 0 ? 'more' : 'less'}` : '',
  f.occupancy_gap ? `are ${Math.abs(f.occupancy_gap)} points ${f.occupancy_gap > 0 ? 'fuller' : 'emptier'}` : ''].filter(Boolean);
  return `${f.with} of ${f.with + f.without} have it.${bits.length ? ` They ${bits.join(' and ')}.` : ''}`;
}

export function PeerFeatures({ p, isAdmin }: { p?: FeatureProps; isAdmin: boolean }) {
  const [every, setEvery] = useState(false);
  const [data, setData] = useState(false);
  const [said, setSaid] = useState('');
  const read = async () => {
    const r = await send('/api/peers/snapshots', 'POST');
    setSaid(r.error || 'Reading the listings now. It takes a few minutes; reload the page to see them.');
  };
  const buttons = (
    <>
      <div className="flex flex-wrap gap-2 -mt-2 mb-[22px]">
        {p && p.features.length > 0 && <button type="button" aria-expanded={every} onClick={() => setEvery(!every)} className={BTN}>{every ? 'Hide every feature' : 'See every feature'}</button>}
        {isAdmin && <button type="button" onClick={read} className={BTN}>Read listings now</button>}
        {isAdmin && <button type="button" aria-expanded={data} onClick={() => setData(!data)} className={BTN}>Download data</button>}
      </div>
      {said && <p role="status" className={`${NOTE} -mt-3 mb-[22px]`}>{said}</p>}
      {data &&
      <Group title="Download data" note="Files for Excel, with everything read so far.">
          <div className="p-4 flex flex-wrap gap-2">{RECORDS.map(([id, name]) => <a key={id} href={`/api/peers/export/${id}`} className={BTN}>{name}</a>)}</div>
        </Group>
      }
    </>);

  if (!p || !p.snapshots.taken) return <div className={PAGE}><p className={`${NOTE} mb-[30px]`}>The listings’ details are read once a week. None are read yet.</p>{buttons}</div>;

  const y = p.you, m = p.market_median, score = y?.category_ratings;
  const scores: [string, number | null | undefined, number | null][] = y ? [
  ['Overall', y.rating, m.rating], ['Value', score?.value, m.value], ['Cleanliness', score?.cleanliness, m.cleanliness], ['Accuracy', score?.accuracy, m.accuracy], ['Photos', y.photos, m.photos]] : [];
  const num = (n: number | null | undefined) => n == null ? '–' : String(Math.round(n * 100) / 100);
  const pc = (n: number | null) => n == null ? '–' : `${Math.round(n)}%`;

  return (
    <div className={PAGE}>
      {!y && <p className={`${NOTE} mb-[22px]`}>Your own listing is not read yet, so nothing can be compared with it.</p>}
      {p.shortlist.length > 0 &&
      <Group title="Worth adding" note="A small group, so read it as a direction and not a rule.">
          {p.shortlist.map((f) => <Row key={f.name} title={f.name} lines={[why(f), f.kind === 'policy' && 'No building needed']} />)}
        </Group>
      }
      {y && p.leaders.map((l) =>
      <Group key={l.name} title={`What ${shortName(l.name)} has and you don’t`}>
          <Row title={l.has_and_you_lack.length ? l.has_and_you_lack.map((x, i) => i ? x.toLowerCase() : x).join(', ') : 'Nothing on the list'}
        lines={[
        l.rating != null && `${l.rating} from ${l.reviews ?? '–'} reviews`,
        `${cash(l.price, p.currency)} a night, ${pc(l.occupancy)} of the next 90 days taken`]} />
        </Group>
      )}
      {scores.length > 0 &&
      <Group title="Your scores against theirs">
          <Table cols="1.4fr 1fr 1fr" head={['', 'You', 'Typical']} rows={scores.map(([n, you, them]) => ({ key: n, cells: [n, num(you), num(them)] }))} />
        </Group>
      }
      {buttons}
      {every &&
      <Group title="Every feature" right="With it / without">
          <Table cols="1.5fr .5fr .8fr 1.5fr 1.2fr" head={['', 'You', 'Have it', 'A night', 'Taken']} rows={p.features.map((f) => ({
          key: f.name,
          cells: [f.name, f.you ? <span role="img" aria-label="Yes" className="inline-block align-middle text-[#0B6B52]"><Icon name="check" size={16} /></span> : y ? 'No' : '–', `${f.with} of ${f.with + f.without}`, <>{cash(f.price_with, p.currency)} / {cash(f.price_without, p.currency)}</>, `${pc(f.occupancy_with)} / ${pc(f.occupancy_without)}`],
          more: f.holders.length ? `Who has it: ${f.holders.map(shortName).join(', ')}.` : undefined,
        }))} />
        </Group>
      }
      <p className={NOTE}>From {p.snapshots.taken} of {p.snapshots.of} Airbnb pages{p.snapshots.latest ? `, last read ${date(p.snapshots.latest)}` : ''}.</p>
    </div>);

}

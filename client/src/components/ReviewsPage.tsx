import React, { useCallback, useEffect, useState } from 'react';
import { Review, loadReviews } from '../data/analytics';
import { Unauthorized } from '../data/session';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, Chips, NOTE, PAGE, Row, count, monthOf } from './PricingParts';

/** Reviews: each house's rating, and what guests wrote, newest first. */

const STEP = 20;
const channelOf = (r: Review) => {
  const p = (r.platform || '').toLowerCase();
  return p.includes('airbnb') ? 'Airbnb' : p.includes('direct') ? 'Direct' : p.includes('booking') ? 'Booking.com' : p.includes('vrbo') ? 'Vrbo' : 'Other';
};
const score = (n: number) => String(Math.round(n * 10) / 10);

export function ReviewsPage({ propertyId, houses }: { propertyId: number; houses: { id: number; name: string }[] }) {
  const [all, setAll] = useState<Review[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [channel, setChannel] = useState('All');
  const [shown, setShown] = useState(STEP);
  const load = useCallback(async (live: () => boolean = () => true) => {
    setFailed(false);
    try {
      const rows = await loadReviews(propertyId);
      if (live()) setAll(rows);
    } catch (e) {
      if (live() && !(e instanceof Unauthorized)) setFailed(true);
    }
  }, [propertyId]);
  useEffect(() => { let live = true; setAll(null); setShown(STEP); setChannel('All'); load(() => live); return () => { live = false; }; }, [load]);

  if (failed) {
    return (
      <div className={`${PAGE} flex items-center gap-3`}>
        <p className={`${NOTE} flex-1`}>Could not read the reviews just now.</p>
        <button type="button" onClick={() => load()} className={BTN}>Try again</button>
      </div>);

  }
  if (!all) return <div className={PAGE}><p role="status" className={NOTE}>Reading the reviews…</p></div>;

  const channels = ['All', ...new Set(all.map(channelOf))];
  const list = all.filter((r) => channel === 'All' || channelOf(r) === channel);
  return (
    <div className={PAGE}>
      <Group title="Your rating" right="Out of 5">
        {houses.filter((h) => !propertyId || h.id === propertyId).map((h) => {
          const mine = all.filter((r) => r.property_id === h.id);
          const rated = mine.filter((r) => r.rating != null);
          const five = rated.filter((r) => r.rating! >= 4.8).length;
          return (
            <Row key={h.id} title={h.name}
            icon={<span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${rated.length ? 'bg-[#EAF4F0] text-[#0B5C47]' : 'bg-[#F0F0F0] text-[#5A5A5A]'}`}><Icon name="star" size={16} /></span>}
            lines={[mine.length ? `${count(mine.length, 'review')}${rated.length ? `, ${five} with five stars` : ''}` : 'No reviews in the app yet']}
            right={rated.length ? score(rated.reduce((s, r) => s + r.rating!, 0) / rated.length) : undefined} />);

        })}
      </Group>

      {all.length > 0 &&
      <>
          <h2 className="text-[15px] font-semibold text-[#222222] pb-2">Latest</h2>
          {channels.length > 2 && <Chips label="Channel" className="mb-3" options={channels.map((c) => [c, c])} value={channel} onChange={(c) => { setChannel(c); setShown(STEP); }} />}
          <Group>
            {list.slice(0, shown).map((r) =>
          <Row key={r.id} title={`${r.guest_name || 'Guest'}, ${r.property_name}`}
          lines={[`${monthOf(r.review_date)} ${r.review_date.slice(0, 4)}, ${channelOf(r)}`, r.comment && `“${r.comment}”`, r.response && `You answered: “${r.response}”`]}
          right={r.rating == null ? undefined : score(r.rating)} />
          )}
          </Group>
          {list.length > shown && <button type="button" onClick={() => setShown(shown + STEP)} className={`${BTN} -mt-2`}>Show more</button>}
        </>
      }
    </div>);

}

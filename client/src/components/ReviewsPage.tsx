import React, { useCallback, useEffect, useState } from 'react';
import { GuestReviews, Review, loadReviews } from '../data/analytics';
import { useLoad } from '../data/direct';
import { Unauthorized } from '../data/session';
import { Copy } from './DirectBookingPage';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, BTN_MAIN, Chips, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, count, date, monthOf, send } from './PricingParts';

/**
 * Reviews: each house's rating, what direct guests sent, and what everybody
 * wrote, newest first. Tapping a review puts it on the website, takes it
 * off, or makes a to-do of it.
 */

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
  const guests = useLoad<GuestReviews>('/api/analytics/guest-reviews');
  const [open, setOpen] = useState(0);
  const [busy, setBusy] = useState('');
  // Where it went wrong, so the message stands beside the button that was tapped.
  const [error, setError] = useState({ at: '', text: '' });
  const [done, setDone] = useState('');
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

  const act = async (key: string, said: string, url: string, method: string, body: unknown) => {
    setBusy(key); setError({ at: '', text: '' }); setDone('');
    const r = await send(url, method, body);
    if (r.error) { setBusy(''); setError({ at: key, text: r.error }); return false; }
    // Shown again only once re-read, so the page never says two things at once.
    await Promise.all([load(), guests.load()]);
    setBusy(''); setDone(said);
    return true;
  };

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
  const ours = (id: number) => !propertyId || id === propertyId;
  const waiting = (guests.data?.waiting || []).filter((g) => ours(g.property_id));
  const pages = (guests.data?.pages || []).filter((p) => ours(p.property_id));
  return (
    <div className={PAGE}>
      <Said done={done} />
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

      {waiting.length > 0 &&
      <Group title="From direct guests" right="Waiting for you">
          {waiting.map((g) =>
        <Waiting key={g.id} review={g} busy={busy === `g${g.id}`} error={error.at === `g${g.id}` ? error.text : ''}
        onChoose={(action, said) => act(`g${g.id}`, said, `/api/analytics/guest-reviews/${g.id}`, 'POST', { action })} />
        )}
        </Group>
      }

      {guests.failed && <div className="flex items-center gap-3 mb-[22px]"><p className={`${NOTE} flex-1`}>Could not read what direct guests wrote.</p><button type="button" onClick={guests.load} className={BTN}>Try again</button></div>}
      {pages.length > 0 &&
      <Group title="Page for your guests" note="Guests can write a review here and recommend you to friends. Add the link to your thank-you message. What they write waits here until you have read it.">
          {pages.map((p) => {
          const url = (guests.data!.base_url || window.location.origin) + p.path;
          return (
            <Row key={p.property_id} title={p.name} lines={[
            <span className="flex flex-wrap gap-2 mt-2">
                  <Copy text={url}>Copy link</Copy>
                  <a href={url} target="_blank" rel="noopener noreferrer" className={BTN}>Open</a>
                </span>]} />);

        })}
        </Group>
      }

      {all.length > 0 &&
      <>
          <h2 className="text-[15px] font-semibold text-[#222222] pb-2">Latest</h2>
          {channels.length > 2 && <Chips label="Channel" className="mb-3" options={channels.map((c) => [c, c])} value={channel} onChange={(c) => { setChannel(c); setShown(STEP); }} />}
          <Group note={all.some((r) => r.has_website) ? 'Tap a review to choose if it goes on your website. The ones you choose come first, then the newest with five stars.' : undefined}>
            {list.slice(0, shown).map((r) =>
          <Row key={r.id} title={`${r.guest_name || 'Guest'}, ${r.property_name}`}
          expanded={open === r.id} onClick={() => setOpen(open === r.id ? 0 : r.id)}
          lines={[`${monthOf(r.review_date)} ${r.review_date.slice(0, 4)}, ${channelOf(r)}`, r.comment && `“${r.comment}”`, r.response && `You answered: “${r.response}”`,
          r.on_website && <span className="text-[#0B5C47]">On your website</span>, r.in_todo && 'On your to-do list']}
          right={r.rating == null ? undefined : score(r.rating)}>
              {open === r.id && <Choices review={r} busy={busy === `r${r.id}`} error={error.at === `r${r.id}` ? error.text : ''}
            onWebsite={(show) => act(`r${r.id}`, show ? 'It goes on your website within an hour.' : 'It comes off your website within an hour.', `/api/analytics/reviews/${r.id}/website`, 'PUT', { show })}
            onTodo={(title) => act(`r${r.id}`, 'Added to your to-do list.', '/api/maintenance', 'POST',
            { property_id: r.property_id, title, description: r.comment ? `${r.guest_name || 'A guest'} wrote: “${r.comment}”` : `From the review by ${r.guest_name || 'a guest'}`, category: 'From a review', review_id: r.id })} />}
            </Row>
          )}
          </Group>
          {list.length > shown && <button type="button" onClick={() => setShown(shown + STEP)} className={`${BTN} -mt-2`}>Show more</button>}
        </>
      }
    </div>);

}

/** One review a direct guest sent, until somebody has decided about it. */
function Waiting({ review: g, busy, error, onChoose }: {
  review: GuestReviews['waiting'][number]; busy: boolean; error: string; onChoose: (action: 'publish' | 'private' | 'delete', said: string) => void;
}) {
  const [sure, setSure] = useState(false);
  return (
    <Row title={`${g.name}, ${g.property_name}`} right={score(g.rating)}
    icon={<span className="w-8 h-8 rounded-full bg-[#E6F1FB] text-[#14518A] flex items-center justify-center shrink-0"><Icon name="msg" size={16} /></span>}
    lines={[<span className="whitespace-pre-line">“{g.comment}”</span>, date(g.date), g.may_publish ? 'They agreed to share this on your website' : 'They did not agree to show this on your website']}>
      <Said error={error} />
      {sure ?
      <Confirm title="Delete this review?" text="It cannot be brought back. Use this for spam. To keep it for yourself, choose “Keep private”." action="Delete" busy={busy}
      onYes={() => onChoose('delete', 'Deleted.')} onNo={() => setSure(false)} /> :
      <div className="flex flex-wrap gap-2">
          {g.may_publish && <button type="button" disabled={busy} onClick={() => onChoose('publish', 'It goes on your website within an hour.')} className={BTN_MAIN}>Publish on website</button>}
          <button type="button" disabled={busy} onClick={() => onChoose('private', 'Kept private. You find it under Latest.')} className={BTN}>Keep private</button>
          <button type="button" disabled={busy} onClick={() => setSure(true)} className={BTN}>Delete</button>
        </div>
      }
    </Row>);

}

/** What to do with a review everybody can already read. */
function Choices({ review: r, busy, error, onWebsite, onTodo }: {
  review: Review; busy: boolean; error: string; onWebsite: (show: boolean) => void; onTodo: (title: string) => Promise<boolean>;
}) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const chosen = r.on_website || r.website === 'show';
  if (adding) {
    return (
      <div className="rounded-[8px] bg-[#F7F7F7] p-3.5 flex flex-col gap-3">
        <Said error={error} />
        <Field label="What needs doing"><input autoFocus value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} className={INPUT} /></Field>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !title.trim()} onClick={async () => { if (await onTodo(title.trim())) setAdding(false); }} className={BTN_MAIN}>{busy ? 'One moment…' : 'Add'}</button>
          <button type="button" onClick={() => setAdding(false)} className={BTN}>Cancel</button>
        </div>
      </div>);

  }
  return (
    <>
      <Said error={error} />
      <div className="flex flex-wrap gap-2">
        {r.has_website && r.may_publish && r.comment.trim() &&
        <button type="button" disabled={busy} onClick={() => onWebsite(!chosen)} className={BTN}>{chosen ? 'Take off website' : 'Show on website'}</button>}
        {!r.in_todo && <button type="button" disabled={busy} onClick={() => setAdding(true)} className={BTN}>Add to to-do list</button>}
      </div>
      {r.website === 'show' && !r.on_website && <p className={`${NOTE} mt-2`}>You chose this one, but it is not showing yet. The website has room for three, newest first, and a house needs three before its own page changes.</p>}
      {!r.may_publish && <p className={`${NOTE} mt-2`}>This guest did not agree to show it on your website.</p>}
    </>);

}

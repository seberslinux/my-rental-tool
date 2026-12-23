import React, { useState } from 'react';
import { useLoad } from '../data/direct';
import { CleaningDay } from '../data/properties';
import { StayMark } from './ChannelIcon';
import { BTN, NOTE, Row, Said, send } from './PricingParts';

/**
 * One clean: when, who, and changing who.
 *
 * The same row on the Cleaners page and on a guest's page. Choosing
 * somebody else swaps them: the first cleaner is told it is off and the
 * new one is told it is theirs, so a house never ends up with two.
 */

export const waLink = (phone: string, text: string) => `https://wa.me/${phone.replace(/\D/g, '').replace(/^0/, '27')}?text=${encodeURIComponent(text)}`;

export interface CleanJob { id: number; cleaner_id: number | null; cleaner_name: string | null; cleaner_available?: boolean; started?: boolean }

export function CleanRow({ title, date, propertyId, reason, job, more, whatsApp, onChanged }: {
  title: string; date: string; propertyId: number;
  /** What a new clean is for. A swap keeps the reason it had. */
  reason: 'checkout' | 'checkin';
  job?: CleanJob | null; more?: React.ReactNode; whatsApp?: string;
  onChanged: () => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const who = job?.cleaner_name;
  return (
    <Row
      icon={<span className="w-8 h-8 rounded-full bg-[#F0F0F0] text-[#5A5A5A] flex items-center justify-center shrink-0"><StayMark name="brush" /></span>}
      title={title}
      lines={[
      who || 'Nobody chosen yet',
      more,
      who && job?.cleaner_available === false && !job.started && 'Not available that day',
      <span className="flex flex-wrap gap-2 mt-2">
          {who && whatsApp && <a href={whatsApp} target="_blank" rel="noopener noreferrer" className={BTN}>WhatsApp</a>}
          {!job?.started && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={BTN}>{who ? 'Change' : 'Choose a cleaner'}</button>}
        </span>]}>
      {open && <Choose date={date} propertyId={propertyId} reason={reason} job={job} onDone={async () => { await onChanged(); setOpen(false); }} />}
    </Row>);

}

/** Who can take a clean: swaps the person when it has one, fills it when not. */
export function Choose({ date, propertyId, reason, job, onDone }: {
  date: string; propertyId: number; reason: string; job?: CleanJob | null; onDone: () => Promise<void>;
}) {
  const { data, failed, load } = useLoad<{ days: Record<string, CleaningDay> }>(`/api/cleaners/calendar?from=${date}&to=${date}`);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  if (failed) return <div className="flex items-center gap-3"><p className={`${NOTE} flex-1`}>Could not read who is free.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  if (!data) return <p role="status" className={NOTE}>Looking who is free…</p>;
  const day = data.days[date];
  const theirs = (list: CleaningDay['available'] = []) => list.filter((c) => c.property_ids.includes(propertyId) && c.id !== job?.cleaner_id);
  const free = theirs(day?.available);
  const others = theirs(day?.unavailable);
  const pick = async (id: number) => {
    setBusy(id); setError('');
    const r = job ?
    await send(`/api/cleaners/jobs/${job.id}/cleaner`, 'PUT', { cleaner_id: id }) :
    await send('/api/cleaners/jobs/assign', 'POST', {
      cleaner_id: id, property_id: propertyId, cleaning_date: date, reason,
      booking_id: reason === 'checkout' ? day?.unmet.find((u) => u.property_id === propertyId)?.booking_id ?? null : null,
    });
    if (r.error) { setBusy(0); return setError(r.error); }
    await onDone();
  };
  const people = (list: CleaningDay['available'], why = false) =>
  <div className="flex flex-wrap gap-2">
      {list.map((c) => <button key={c.id} type="button" disabled={busy > 0} onClick={() => pick(c.id)} className={BTN}>{busy === c.id ? 'One moment…' : c.name}{why && busy !== c.id && <span className="ml-1.5 font-normal text-[#666666]">{c.reason}</span>}</button>)}
    </div>;

  return (
    <div className="rounded-[8px] bg-[#F7F7F7] p-3.5">
      <Said error={error} />
      {free.length > 0 && <><p className={`${NOTE} mb-2`}>Free that day</p>{people(free)}</>}
      {others.length > 0 && <><p className={`${NOTE} mb-2 ${free.length ? 'mt-3' : ''}`}>Not free, but you can ask</p>{people(others, true)}</>}
      {free.length + others.length === 0 ?
      <p className={NOTE}>Nobody {job?.cleaner_name ? 'else ' : ''}cleans this house yet. Open a cleaner and add this house.</p> :
      <p className={`${NOTE} mt-3`}>{job?.cleaner_name ? `They are told, and ${job.cleaner_name} is told it is off.` : 'They are told.'}</p>}
    </div>);

}

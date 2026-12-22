import React, { useEffect, useRef, useState } from 'react';
import { useLoad } from '../data/direct';
import { Booking, ChannelType, cleanBefore, cleanForBooking, dateKey, holidaysDuring, properties } from '../data/properties';
import { CancelBooking, ExtendStay } from './BookingChanges';
import { CHANNEL, StayMark } from './ChannelIcon';
import { ChecklistEditor } from './ChecklistEditor';
import { Conversation, StayMessages } from './Conversation';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, Field, INPUT, NOTE, PAGE, Row, Said, cash, count, date, nextDay, send, shortDate } from './PricingParts';

/**
 * One guest: the stay, what was said, what it earns and who cleans.
 *
 * The same page from Home, the calendar and Messages. The stay comes from
 * the bookings already loaded; a cancelled one is not among them, so then
 * the conversation's own booking says what there is to say.
 */

/** What the host can choose as where a guest came from; matches the server's list. */
const LEAD_SOURCES = ['Airbnb', 'Booking.com', 'VRBO', 'Website', 'Direct', 'Stayed before', 'Google', 'Instagram', 'Facebook', 'A friend', 'Airbnb or Booking.com', 'Other'];
type Reason = 'checkout' | 'checkin' | 'other';
const typeOf = (platform: string): ChannelType => /airbnb/i.test(platform) ? 'airbnb' : /booking\.com/i.test(platform) ? 'bcom' : /vrbo|homeaway/i.test(platform) ? 'vrbo' : 'direct';
const wd = (iso: string) => `${new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })} ${shortDate(iso)}`;

export function StayPage({ id, booking: b, toReply = false, onName, onAnswered, onChanged, onCleaner }: {
  id: number; booking?: Booking;
  /** Opened to answer: start at the reply. */
  toReply?: boolean;
  onName: (first: string) => void;
  onAnswered: () => void;
  /** Extended or cancelled: what is loaded is out of date. */
  onChanged: () => void;
  onCleaner: (date: string, propertyId: number, reason: Reason) => void;
}) {
  const { data: convo, setData, failed, load } = useLoad<Conversation>(`/api/messages/${id}`);
  const [part, setPart] = useState('');
  const top = useRef<HTMLDivElement>(null);
  const name = b?.name || convo?.booking.guest_name || '';
  const first = name.trim().split(/\s+/)[0] || 'Guest';
  useEffect(() => { if (name) onName(first); }, [name]);
  useEffect(() => { top.current?.closest('main')?.scrollTo(0, 0); }, []);
  // Once, when the messages are there: later changes must not move the page.
  const ready = Boolean(convo);
  useEffect(() => { if (ready && toReply) document.getElementById('reply')?.scrollIntoView({ block: 'end' }); }, [ready]);

  if (!b && !convo) {
    return (
      <div ref={top} className={PAGE}>
        {failed ? <Retry onRetry={load} text="Could not open this guest just now." /> : <p role="status" className={NOTE}>Opening…</p>}
      </div>);
  }

  const c = convo?.booking;
  const house = b ? properties.find((p) => p.id === b.propId) : undefined;
  const from = b ? dateKey(b.checkIn) : c!.check_in.slice(0, 10);
  const to = b ? dateKey(b.checkOut) : c!.check_out.slice(0, 10);
  const nights = Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
  const type = b ? b.type : typeOf(c!.platform || '');
  const adults = b ? b.numGuests : c!.adults;
  const kids = (b ? b.children : c!.children) || 0;
  const booked = b ? b.bookedOn : c!.created_at?.slice(0, 10);
  const cancelled = c?.status === 'cancelled';
  const now = dateKey(new Date());
  const ended = to < now;
  const channel = CHANNEL[type].name;
  const holidays = b ? holidaysDuring(b) : [];
  const before = b && cleanBefore(b);
  const after = b && cleanForBooking(b);
  const day = (iso: string) => iso === now ? 'today' : iso === nextDay(now) ? 'tomorrow' : wd(iso);
  const toggle = (p: string) => setPart(part === p ? '' : p);

  return (
    <div ref={top} className={PAGE}>
      {/* On a phone the header says who this is. */}
      <h1 className="hidden lg:block mb-4 text-[28px] leading-9 font-bold text-[#222222]">{name || first}</h1>
      <Group>
        <Row
          icon={<Round><Icon name="home" size={17} /></Round>} title={house?.name || c?.property || ''}
          lines={[
          `${wd(from)} ${house?.checkInTime || '15:00'} to ${wd(to)} 10:00`,
          `${count(nights, 'night')}${adults == null ? '' : `, ${count(adults, 'adult')}`}${kids ? ` and ${kids} ${kids === 1 ? 'child' : 'children'}` : ''}`,
          `${type === 'direct' ? 'Booked directly' : `Booked on ${channel}`}${booked ? `, ${date(booked)}` : ''}`,
          cancelled && <span className="text-[#991B1B]">Cancelled</span>,
          holidays.length > 0 && `During ${holidays.slice(0, 3).map((h) => `${h.name} (${h.label})`).join(', ')}${holidays.length > 3 ? ` and ${holidays.length - 3} more` : ''}`]} />
      </Group>
      {(b?.whatsapp || b?.phone || c?.channel_link) &&
      <div className="flex flex-wrap gap-2 -mt-2.5 mb-[22px]">
          {b?.whatsapp && <a href={`https://wa.me/${b.whatsapp}?text=${encodeURIComponent(`Hi ${first}, `)}`} target="_blank" rel="noopener noreferrer" className={BTN}>WhatsApp</a>}
          {b?.phone && <a href={`tel:${b.phone.replace(/\s/g, '')}`} className={BTN}>Call</a>}
          {c?.channel_link && <a href={c.channel_link.url} target="_blank" rel="noopener noreferrer" className={BTN}>Open on {c.channel_link.label}</a>}
        </div>
      }

      {convo ? <StayMessages convo={convo} first={first} onChange={setData} onAnswered={onAnswered} /> :
      <Group title="Messages"><div className="px-4 py-3">{failed ? <Retry onRetry={load} text="Could not read the messages just now." /> : <p role="status" className={NOTE}>Reading the messages…</p>}</div></Group>}

      {b && b.total > 0 &&
      <Group title="Money">
          <Row title="Guest paid" lines={[nights > 1 && `${cash(b.total / nights)} a night`]} right={cash(b.total)} />
          {b.deductions > 0 && <Row title={type === 'direct' ? 'Fees' : `${channel} fees`} right={`−${cash(b.deductions)}`} />}
          <Row title="You keep" right={cash(b.netPayout)} />
        </Group>
      }

      {b && !(ended && !before && !after) &&
      <Group title="Cleaning">
          {(before || from >= now) && <Clean title={`Before arrival, ${day(before ? before.date : from)}`} who={before?.cleaner_name} away={before ? !before.cleaner_available : false} onChange={() => onCleaner(before ? before.date : from, b.propId, 'checkin')} />}
          {(after || !ended) && <Clean title={`After checkout, ${day(after ? after.date : to)}`} who={after?.cleaner_name} away={after ? !after.cleaner_available : false} onChange={() => onCleaner(after ? after.date : to, b.propId, 'checkout')} />}
        </Group>
      }

      {b &&
      <Group title="More for this stay">
          {!ended &&
        <Row title="Extend the stay" onClick={() => toggle('extend')} expanded={part === 'extend'}>
              {part === 'extend' && <ExtendStay booking={b} onChanged={onChanged} />}
            </Row>}
          <Row title="Checklist just for this stay" onClick={() => setPart('checklist')} />
          <Row title="Phone and where they came from" lines={[[b.phone, b.leadSource].filter(Boolean).join(', ') || 'Nothing yet']} onClick={() => toggle('contact')} expanded={part === 'contact'}>
            {part === 'contact' && <Contact booking={b} onSaved={() => setPart('')} />}
          </Row>
          {/* Only a direct booking is ours to cancel; a channel's is cancelled there. */}
          {type === 'direct' && !ended &&
        <Row title="Cancel this booking" onClick={() => toggle('cancel')} expanded={part === 'cancel'}>
              {part === 'cancel' && <CancelBooking booking={b} onChanged={onChanged} onKeep={() => setPart('')} />}
            </Row>}
        </Group>
      }
      {part === 'checklist' && b &&
      <ChecklistEditor propertyId={b.propId} propertyName={house?.name || ''} bookingId={b.smoobuId} guestName={b.name} onClose={() => setPart('')} />}
    </div>);

}

const Round = ({ children }: { children: React.ReactNode }) =>
<span className="w-8 h-8 rounded-full bg-[#F0F0F0] text-[#5A5A5A] flex items-center justify-center shrink-0">{children}</span>;

const Retry = ({ text, onRetry }: { text: string; onRetry: () => void }) =>
<div className="flex items-center gap-3"><p className={`${NOTE} flex-1`}>{text}</p><button type="button" onClick={onRetry} className={BTN}>Try again</button></div>;

function Clean({ title, who, away, onChange }: { title: string; who?: string | null; away: boolean; onChange: () => void }) {
  return (
    <Row
      icon={<Round><StayMark name="brush" /></Round>} title={title}
      lines={[who || 'Nobody chosen yet', who && away && 'Not available that day', <button type="button" onClick={onChange} className={`${BTN} mt-2`}>{who ? 'Change' : 'Choose a cleaner'}</button>]} />);

}

/**
 * The guest's phone and where they came from. Smoobu has a number for only
 * some stays, and "Airbnb" is not always the real story.
 */
function Contact({ booking, onSaved }: { booking: Booking; onSaved: () => void }) {
  const [phone, setPhone] = useState(booking.phone || '');
  const [lead, setLead] = useState(booking.leadSourceSet ? booking.leadSource || '' : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    const body: { phone?: string; lead_source?: string } = {};
    if (phone.trim() !== (booking.phone || '')) body.phone = phone.trim();
    if (lead !== (booking.leadSourceSet ? booking.leadSource || '' : '')) body.lead_source = lead;
    if (!Object.keys(body).length) return onSaved();
    setBusy(true); setError('');
    const r = await send(`/api/bookings/${booking.smoobuId}/extras`, 'PUT', body);
    setBusy(false);
    if (r.error) return setError(r.error);
    // Kept on the booking too, so every page shows it.
    Object.assign(booking, { phone: r.guest_phone, whatsapp: r.whatsapp, leadSource: r.lead_source, leadSourceSet: r.lead_source_set });
    onSaved();
  };
  return (
    <div className="flex flex-col gap-3">
      <Field label="Phone, with the country code for WhatsApp"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+27 82 123 4567" className={INPUT} /></Field>
      <Field label="Came from">
        <select value={lead} onChange={(e) => setLead(e.target.value)} className={INPUT}>
          <option value="">Automatic{!booking.leadSourceSet && booking.leadSource ? `: ${booking.leadSource}` : ''}</option>
          {LEAD_SOURCES.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </Field>
      <Said error={error} />
      <div><button type="button" disabled={busy} onClick={save} className={BTN}>{busy ? 'One moment…' : 'Save'}</button></div>
    </div>);

}

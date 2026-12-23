import React, { useEffect, useState } from 'react';
import { useLoad } from '../data/direct';
import { waLink } from './CleanRow';
import { CleanerDetailSheet } from './CleanerDetailSheet';
import { dayName } from './CleanersPage';
import { Group } from './MenuList';
import { Amount, BTN, BTN_MAIN, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, cash, send } from './PricingParts';
import { RequestCleanerDialog } from './RequestCleanerDialog';

/** One cleaner: how to reach them, when they work, what they earn. */

export interface Cleaner {
  id: number; name: string; phone: string; email: string; hourly_rate: number; flat_rate: number; rate_type: string; notes: string;
  properties: { id: number; name: string }[];
  availability: { day_of_week: number; start_time: string; end_time: string }[];
}
interface Coming { jobs: { id: number; cleaning_date: string; property_name: string }[] }
type House = { id: number; name: string };

const WEEK: [number, string][] = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const PER: Record<string, string> = { hourly: 'an hour', flat: 'a clean', monthly: 'a month' };
const typeOf = (c: Cleaner) => (PER[c.rate_type] ? c.rate_type : 'hourly');
const rateOf = (c: Cleaner) => (typeOf(c) === 'hourly' ? c.hourly_rate : c.flat_rate) || 0;

export function CleanerPage({ id, houses, onSaved, onGone, onChanged }: {
  /** 0 is a new cleaner. */
  id: number; houses: House[];
  onSaved: (id: number, name: string) => void; onGone: () => void;
  /** Their days or cleans changed, so the calendar is out of date. */
  onChanged: () => void;
}) {
  const { data, failed, load } = useLoad<Cleaner[]>(id ? '/api/cleaners' : null);
  const coming = useLoad<Coming>(id ? `/api/cleaners/${id}/calendar?from=${new Date().toISOString().slice(0, 10)}&to=${new Date(Date.now() + 120 * 864e5).toISOString().slice(0, 10)}` : null);
  const [part, setPart] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [invite, setInvite] = useState<{ url: string; expires_in_days: number; sent: boolean; reason?: string } | null>(null);

  if (!id) return <div className={PAGE}><Group title="New cleaner"><div className="p-4"><Details houses={houses} onSaved={(n, name) => { onChanged(); onSaved(n, name); }} /></div></Group></div>;
  if (failed) return <div className={`${PAGE} flex items-center gap-3`}><p className={`${NOTE} flex-1`}>Could not read this cleaner just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  if (!data) return <div className={PAGE}><p role="status" className={NOTE}>Opening…</p></div>;
  const c = data.find((x) => x.id === id);
  if (!c) return <div className={PAGE}><p className={NOTE}>This cleaner is no longer here.</p></div>;

  const toggle = (p: string) => { setPart(part === p ? '' : p); setError(''); setDone(''); };
  const refresh = () => { load(); coming.load(); onChanged(); };
  const usual = WEEK.filter(([d]) => c.availability.some((a) => a.day_of_week === d)).map(([, n]) => n);
  const makeInvite = async () => {
    setBusy(true); setError('');
    const r = await send(`/api/cleaners/${id}/invite`, 'POST');
    setBusy(false);
    if (r.error) return setError(r.error);
    setInvite(r as any);
  };
  const remove = async () => {
    setBusy(true); setError('');
    const r = await send(`/api/cleaners/${id}`, 'DELETE');
    setBusy(false);
    if (r.error) { setPart(''); return setError(r.error); }
    onChanged(); onGone();
  };

  return (
    <div className={PAGE}>
      {/* On a phone the header says who this is. */}
      <h1 className="hidden lg:block mb-4 text-[28px] leading-9 font-bold text-[#222222]">{c.name}</h1>
      <Group>
        <Row title={c.phone || 'No phone number'} lines={[c.email, c.properties.length ? `Cleans ${c.properties.map((p) => p.name).join(', ').replace(/, ([^,]*)$/, ' and $1')}` : 'No house chosen yet', rateOf(c) ? `${cash(rateOf(c))} ${PER[typeOf(c)]}` : 'No rate yet', c.notes]} />
      </Group>
      <div className="flex flex-wrap gap-2 -mt-2.5 mb-[22px]">
        {c.phone && <a href={waLink(c.phone, `Hi ${c.name}, `)} target="_blank" rel="noopener noreferrer" className={BTN}>WhatsApp</a>}
        {c.phone && <a href={`tel:${c.phone.replace(/\s/g, '')}`} className={BTN}>Call</a>}
        <button type="button" onClick={() => toggle('ask')} className={BTN}>Ask to clean</button>
      </div>
      <Said error={error} done={done} />

      <Group title="Coming up">
        {coming.failed ? <p className={`${NOTE} px-4 py-3`}>Could not read their cleans just now.</p> :
        !coming.data ? <p role="status" className={`${NOTE} px-4 py-3`}>Reading…</p> :
        coming.data.jobs.length === 0 ? <p className={`${NOTE} px-4 py-3`}>No cleans planned.</p> :
        coming.data.jobs.slice(0, 6).map((j) => <Row key={j.id} title={`${dayName(j.cleaning_date.slice(0, 10))}, ${j.property_name}`} />)}
      </Group>

      <Group title="More">
        <Row title="Days they can work" lines={[usual.length ? `Usually ${usual.join(', ')}` : 'No usual days yet']} onClick={() => toggle('days')} />
        <Row title="Details, houses and pay" onClick={() => toggle('details')} expanded={part === 'details'}>
          {part === 'details' && <Details cleaner={c} houses={houses} onSaved={(n, name) => { onSaved(n, name); setPart(''); setDone('Saved.'); refresh(); }} />}
        </Row>
        <Row title="Invite to the app" lines={['To see their cleans and set their own days']} onClick={() => toggle('invite')} expanded={part === 'invite'}>
          {part === 'invite' && (!invite ?
          <>
              <p className={`${NOTE} mb-2`}>Makes a link that works once, where {c.name} chooses a PIN. It goes out on WhatsApp if that is set up; otherwise you send it yourself.</p>
              <button type="button" disabled={busy} onClick={makeInvite} className={BTN}>{busy ? 'One moment…' : 'Make the link'}</button>
            </> :
          invite.sent ? <p className={NOTE}>Sent to {c.name} on WhatsApp. It works once, for {invite.expires_in_days} days.</p> :
          <>
              <p className={`${NOTE} mb-2`}>Not sent on WhatsApp{invite.reason ? ` (${invite.reason})` : ''}. Send it yourself. It works once, for {invite.expires_in_days} days.</p>
              <input readOnly aria-label="Invitation link" value={invite.url} onFocus={(e) => e.currentTarget.select()} className={INPUT} />
              <div className="flex flex-wrap gap-2 mt-2">
                {c.phone && <a href={waLink(c.phone, `Hi ${c.name}, here is your link to see your cleans: ${invite.url}`)} target="_blank" rel="noopener noreferrer" className={BTN}>WhatsApp</a>}
                <Copy text={invite.url} />
              </div>
            </>)}
        </Row>
        <Row title={`Remove ${c.name}`} onClick={() => toggle('remove')} expanded={part === 'remove'}>
          {part === 'remove' && <Confirm title={`Remove ${c.name}?`} text="Their planned cleans are cleared and need somebody else. Their past cleans no longer show in Pay or Costs. This cannot be undone." action="Remove" busy={busy} onYes={remove} onNo={() => setPart('')} />}
        </Row>
      </Group>

      {part === 'days' && <CleanerDetailSheet cleanerId={c.id} cleanerName={c.name} onClose={() => { setPart(''); refresh(); }} />}
      {part === 'ask' && <RequestCleanerDialog cleaner={c} properties={houses} onClose={() => setPart('')} onDone={(m) => { setPart(''); setDone(m); refresh(); }} />}
    </div>);

}

function Copy({ text }: { text: string }) {
  const [said, setSaid] = useState('Copy link');
  return <button type="button" className={BTN} onClick={() => navigator.clipboard.writeText(text).then(() => setSaid('Copied'), () => setSaid('Select it and copy'))}>{said}</button>;
}

/** The form for a new cleaner and for changing one. */
function Details({ cleaner: c, houses, onSaved }: { cleaner?: Cleaner; houses: House[]; onSaved: (id: number, name: string) => void }) {
  const [f, setF] = useState({
    name: c?.name || '', phone: c?.phone || '', email: c?.email || '', notes: c?.notes || '', pin: '',
    type: c ? typeOf(c) : 'hourly', rate: c && rateOf(c) ? String(rateOf(c)) : '',
  });
  const had = (c?.properties || []).map((p) => p.id);
  const [mine, setMine] = useState<number[]>(had);
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setError(''); }, [f]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const flip = (list: number[], x: number) => list.includes(x) ? list.filter((y) => y !== x) : [...list, x];

  const save = async () => {
    if (!f.name.trim()) return setError('Fill in a name.');
    // 082 123 4567 as it is said, +27821234567 as it is stored.
    const phone = f.phone.replace(/[^\d+]/g, '').replace(/^00/, '+').replace(/^0/, '+27');
    if (!/^\+\d{10,15}$/.test(phone)) return setError('Fill in a mobile number, such as 082 123 4567.');
    if (f.pin && !/^\d{4}$/.test(f.pin)) return setError('The PIN has four digits.');
    const rate = Number(f.rate) || 0;
    const body = {
      name: f.name.trim(), phone, email: f.email.trim(), notes: f.notes.trim(), rate_type: f.type,
      hourly_rate: f.type === 'hourly' ? rate : 0, flat_rate: f.type === 'hourly' ? 0 : rate,
      ...(f.pin ? { pin: f.pin } : {}),
      ...(c ? {} : { property_ids: mine, availability: days.map((d) => ({ day_of_week: d, start_time: '09:00', end_time: '17:00' })) }),
    };
    setBusy(true); setError('');
    let r = await send(c ? `/api/cleaners/${c.id}` : '/api/cleaners', c ? 'PUT' : 'POST', body);
    const id = r.id;
    if (c && !r.error) {
      for (const h of houses) {
        if (r.error || mine.includes(h.id) === had.includes(h.id)) continue;
        r = mine.includes(h.id) ? await send(`/api/cleaners/${c.id}/properties`, 'POST', { property_id: h.id }) : await send(`/api/cleaners/${c.id}/properties/${h.id}`, 'DELETE');
      }
    }
    setBusy(false);
    if (r.error) return setError(r.error);
    onSaved(id, f.name.trim());
  };
  const chip = (on: boolean) => `min-h-[44px] px-3.5 rounded-full border text-[13px] font-semibold ${on ? 'bg-[#222222] border-[#222222] text-white' : 'bg-white border-[#D5D5D5] text-[#222222]'}`;
  return (
    <div className="flex flex-col gap-3">
      <Field label="Name"><input value={f.name} onChange={set('name')} className={INPUT} /></Field>
      <Field label="Mobile number, for WhatsApp"><input type="tel" value={f.phone} onChange={set('phone')} placeholder="082 123 4567" className={INPUT} /></Field>
      <div className="flex gap-3">
        <Field label="Pay (R)"><Amount value={f.rate} onChange={(v) => setF({ ...f, rate: v })} /></Field>
        <Field label="For"><select value={f.type} onChange={set('type')} className={INPUT}><option value="hourly">An hour</option><option value="flat">A clean</option><option value="monthly">A month</option></select></Field>
      </div>
      <div>
        <p className="text-[13px] text-[#666666] mb-1">Houses they clean</p>
        <div className="flex flex-wrap gap-2">{houses.map((h) => <button key={h.id} type="button" aria-pressed={mine.includes(h.id)} onClick={() => setMine(flip(mine, h.id))} className={chip(mine.includes(h.id))}>{h.name}</button>)}</div>
      </div>
      {!c &&
      <div>
          <p className="text-[13px] text-[#666666] mb-1">Days they usually work</p>
          <div className="flex flex-wrap gap-2">{WEEK.map(([d, n]) => <button key={d} type="button" aria-pressed={days.includes(d)} onClick={() => setDays(flip(days, d))} className={chip(days.includes(d))}>{n}</button>)}</div>
          <p className={`${NOTE} mt-1`}>From 09:00 to 17:00. You can change the hours and single days afterwards.</p>
        </div>
      }
      <Field label="Email, if they have one"><input type="email" value={f.email} onChange={set('email')} className={INPUT} /></Field>
      <Field label="Notes"><input value={f.notes} onChange={set('notes')} className={INPUT} /></Field>
      <Field label={c ? 'New PIN for the app, or leave empty to keep it' : 'PIN for the app, or leave empty and invite them'}><input inputMode="numeric" maxLength={4} value={f.pin} onChange={set('pin')} autoComplete="off" className={INPUT} /></Field>
      <Said error={error} />
      <div><button type="button" disabled={busy} onClick={save} className={BTN_MAIN}>{busy ? 'One moment…' : c ? 'Save' : 'Add cleaner'}</button></div>
    </div>);

}

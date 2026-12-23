import React, { useEffect, useState } from 'react';
import { today, useLoad } from '../data/direct';
import { Checklist } from './ChecklistEditor';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, BTN_MAIN, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, cash, count, send } from './PricingParts';

/** Each house: its times and rules, listings, cleaning, fees, costs and who can see it. */

interface House {
  id: number; smoobu_id: number; name: string; address: string | null; property_type: string | null; neighbourhood: string | null;
  bedrooms: number | null; bathrooms: number | null; max_guests: number | null; base_price: number | null; base_currency: string | null;
  check_in_time: string | null; check_out_time: string | null; wifi_network: string | null; wifi_password: string | null;
  checkin_instructions: string | null; cleaning_hours_required: number | null;
  airbnb_url: string | null; booking_url: string | null; vrbo_url: string | null;
}
interface Costs { currency: string; monthly: { id: number; property_id: number; name: string; amount: number }[] }
type Part = '' | 'times' | 'listings' | 'checklist' | 'hours' | 'order' | 'people' | 'about';
type Save = (body: Record<string, unknown>) => Promise<string | undefined>;

const LISTINGS = [['airbnb_url', 'Airbnb', 'https://www.airbnb.com/rooms/'], ['booking_url', 'Booking.com', 'https://www.booking.com/hotel/'], ['vrbo_url', 'Vrbo', 'https://www.vrbo.com/']] as const;
const AREA = INPUT.replace('h-11', 'min-h-[96px] py-2');
/** "bond, levies and internet", starting with a capital. */
const listed = (names: string[]) => names.map((n, i) => i ? n : n.charAt(0).toUpperCase() + n.slice(1)).join(', ').replace(/, ([^,]*)$/, ' and $1');

export function PropertiesPage({ isAdmin, onOpenFees, onEditCosts, onChanged }: {
  isAdmin: boolean; onOpenFees: (id: number) => void; onEditCosts: (id: number) => void;
  /** A time or name changed, so the calendar is out of date. */
  onChanged: () => void;
}) {
  const { data, failed, load } = useLoad<House[]>('/api/properties');
  const costs = useLoad<Costs>(`/api/money/costs?month=${today().slice(0, 7)}`);
  // The first house starts open, the others are one tap away.
  const [open, setOpen] = useState<number[] | null>(null);
  const [part, setPart] = useState<{ id: number; part: Part }>({ id: 0, part: '' });
  const [done, setDone] = useState<{ id: number; text: string }>({ id: 0, text: '' });

  if (failed && !data) return <div className={`${PAGE} flex items-center gap-3`}><p className={`${NOTE} flex-1`}>Could not read your houses just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  if (!data) return <div className={PAGE}><p role="status" className={NOTE}>Reading your houses…</p></div>;
  if (!data.length) return <div className={PAGE}><p className={NOTE}>No houses yet. They come from Smoobu, once it is connected under Settings.</p></div>;
  const shown = open || [data[0].id];

  return (
    <div className={PAGE}>
      {data.map((h) => {
        const at = part.id === h.id ? part.part : '';
        const toggle = (p: Part) => { setPart({ id: h.id, part: at === p ? '' : p }); setDone({ id: 0, text: '' }); };
        const save: Save = async (body) => {
          const r = await send(`/api/properties/${h.id}`, 'PUT', body);
          if (r.error) return r.error;
          setPart({ id: 0, part: '' }); setDone({ id: h.id, text: 'Saved.' });
          load(); onChanged();
        };
        const isOpen = shown.includes(h.id);
        const on = LISTINGS.filter(([k]) => h[k]).map(([, n]) => n);
        const monthly = (costs.data?.monthly || []).filter((c) => c.property_id === h.id);
        return (
          <React.Fragment key={h.id}>
            <Group title={h.name}>
              <Row
                icon={<span className="w-8 h-8 rounded-full bg-[#F0F0F0] text-[#5A5A5A] flex items-center justify-center shrink-0"><Icon name="home" size={17} /></span>}
                title={`Check-in ${h.check_in_time || 'not set'}, check-out ${h.check_out_time || 'not set'}`}
                lines={['Wi-Fi, house rules and check-in details']}>
                {at === 'times' ? <Times house={h} save={save} onClose={() => toggle('times')} /> :
                <button type="button" className={`${BTN} ml-11 -mt-0.5`} onClick={() => isOpen ? toggle('times') : setOpen([...shown, h.id])}>{isOpen ? 'Edit' : 'Open'}</button>}
              </Row>
              {isOpen &&
              <>
                  <Row title="Listings" lines={[on.length ? on.join(', ') : 'No links yet']} onClick={() => toggle('listings')} expanded={at === 'listings'}>
                    {at === 'listings' && <Listings house={h} save={save} />}
                  </Row>
                  <Row title="Cleaning checklist" onClick={() => toggle('checklist')} expanded={at === 'checklist'}>
                    {at === 'checklist' && <Checklist propertyId={h.id} />}
                  </Row>
                  <Row title="Time to clean" lines={[h.cleaning_hours_required ? count(h.cleaning_hours_required, 'hour') : 'Not set']} onClick={() => toggle('hours')} expanded={at === 'hours'}>
                    {at === 'hours' && <Hours house={h} save={save} />}
                  </Row>
                  <Row title="Which cleaner to ask first" onClick={() => toggle('order')} expanded={at === 'order'}>
                    {at === 'order' && <Order propertyId={h.id} />}
                  </Row>
                  <Row title="Channel fees and VAT" onClick={() => onOpenFees(h.id)} />
                  <Row
                  title="Monthly costs"
                  lines={[costs.failed ? 'Could not read them just now' : !costs.data ? 'Reading…' : monthly.length ? listed(monthly.map((c) => c.name)) : 'None yet']}
                  right={monthly.length ? cash(monthly.reduce((n, c) => n + Number(c.amount), 0), costs.data!.currency) : undefined}>
                    <button type="button" className={`${BTN} -mt-0.5`} onClick={() => onEditCosts(h.id)}>Edit costs</button>
                  </Row>
                  <Row title="Who can see this property" onClick={() => toggle('people')} expanded={at === 'people'}>
                    {at === 'people' && <People propertyId={h.id} isAdmin={isAdmin} />}
                  </Row>
                  <Row
                  title="About the house"
                  lines={[[h.bedrooms != null && count(h.bedrooms, 'bedroom'), h.bathrooms != null && count(h.bathrooms, 'bathroom'), h.max_guests != null && `sleeps ${h.max_guests}`].filter(Boolean).join(', ')]}
                  onClick={() => toggle('about')} expanded={at === 'about'}>
                    {at === 'about' && <About house={h} isAdmin={isAdmin} onUpdated={() => { load(); onChanged(); }} />}
                  </Row>
                </>
              }
            </Group>
            {done.id === h.id && <div className="-mt-3 mb-[22px]"><Said done={done.text} /></div>}
          </React.Fragment>);

      })}
    </div>);

}

/** A form that saves, says what went wrong, and closes when it worked. */
function Form({ onSave, onClose, children }: { onSave: () => Promise<string | undefined>; onClose?: () => void; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <form className="flex flex-col gap-3" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true); setError('');
      const wrong = await onSave();
      if (wrong) { setError(wrong); setBusy(false); }
    }}>
      {children}
      {error && <p role="alert" className="text-[13px] text-[#991B1B]">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy} className={BTN_MAIN}>{busy ? 'One moment…' : 'Save'}</button>
        {onClose && <button type="button" onClick={onClose} className={BTN}>Cancel</button>}
      </div>
    </form>);

}

function Times({ house: h, save, onClose }: { house: House; save: Save; onClose: () => void }) {
  const [f, setF] = useState({
    check_in_time: h.check_in_time || '', check_out_time: h.check_out_time || '',
    wifi_network: h.wifi_network || '', wifi_password: h.wifi_password || '', checkin_instructions: h.checkin_instructions || '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Form onSave={() => save(f)} onClose={onClose}>
      <div className="flex gap-2.5">
        <Field label="Check-in from"><input value={f.check_in_time} onChange={set('check_in_time')} placeholder="15:00" maxLength={5} className={INPUT} /></Field>
        <Field label="Check-out by"><input value={f.check_out_time} onChange={set('check_out_time')} placeholder="10:00" maxLength={5} className={INPUT} /></Field>
      </div>
      <Field label="Wi-Fi name"><input value={f.wifi_network} onChange={set('wifi_network')} autoComplete="off" autoCapitalize="none" className={INPUT} /></Field>
      <Field label="Wi-Fi password"><input value={f.wifi_password} onChange={set('wifi_password')} autoComplete="off" autoCapitalize="none" className={INPUT} /></Field>
      <Field label="House rules and check-in details"><textarea value={f.checkin_instructions} onChange={set('checkin_instructions')} placeholder="No smoking, quiet after 22:00" className={AREA} /></Field>
      <p className={NOTE}>For you to look up. Guests get theirs from your messages in Smoobu.</p>
    </Form>);

}

function Listings({ house: h, save }: { house: House; save: Save }) {
  const [f, setF] = useState<Record<string, string>>(Object.fromEntries(LISTINGS.map(([k]) => [k, h[k] || ''])));
  return (
    <Form onSave={() => save(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()])))}>
      {LISTINGS.map(([k, name, start]) =>
      <Field key={k} label={`${name} link`}><input type="url" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={start} className={INPUT} /></Field>
      )}
      <p className={NOTE}>Reviews are read from the Airbnb and Booking.com links.</p>
    </Form>);

}

function Hours({ house: h, save }: { house: House; save: Save }) {
  const [hours, setHours] = useState(String(h.cleaning_hours_required || ''));
  return (
    <Form onSave={async () => Number(hours) > 0 ? save({ cleaning_hours_required: Number(hours) }) : 'Fill in how many hours it takes.'}>
      <Field label="Hours for one clean" unit="hours"><input type="number" inputMode="decimal" step="0.5" min={0} max={24} value={hours} onChange={(e) => setHours(e.target.value)} className={INPUT} /></Field>
      <p className={NOTE}>Used to plan cleans between guests, and to work out the pay of cleaners paid by the hour. It also changes the pay shown for earlier cleans.</p>
    </Form>);

}

/** Planning walks this list and takes the first person who is free. */
function Order({ propertyId }: { propertyId: number }) {
  const { data, setData, failed } = useLoad<{ id: number; name: string }[]>(`/api/properties/${propertyId}/cleaner-order`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  if (failed) return <p className={NOTE}>Could not read the cleaners just now.</p>;
  if (!data) return <p role="status" className={NOTE}>Reading…</p>;
  if (!data.length) return <p className={NOTE}>Nobody cleans this house yet. Choose their houses on the Cleaners page.</p>;
  const up = async (i: number) => {
    const next = [...data];
    [next[i - 1], next[i]] = [next[i], next[i - 1]];
    setBusy(true); setError(''); setDone('');
    const r = await send(`/api/properties/${propertyId}/cleaner-order`, 'PUT', { cleaner_ids: next.map((c) => c.id) });
    setBusy(false);
    if (r.error) return setError(r.error);
    setData(next); setDone('Saved.');
  };
  return (
    <div>
      <p className={`${NOTE} mb-1`}>The first person on the list who is free that day gets the clean.</p>
      {data.map((c, i) =>
      <div key={c.id} className="flex items-center gap-3 min-h-[52px] border-b border-[#F0F0F0] last:border-0">
          <span className="flex-1 min-w-0 text-[15px] text-[#222222]">{i + 1}. {c.name}</span>
          {i > 0 && <button type="button" disabled={busy} aria-label={`Move ${c.name} up`} onClick={() => up(i)} className={BTN}>Move up</button>}
        </div>
      )}
      <Said error={error} done={done} />
    </div>);

}

interface Person { user_id: number; role: string; name: string; email: string }
const MAY: Record<string, string> = { owner: 'Owner', manager: 'Can change things', viewer: 'Can only look' };

function People({ propertyId, isAdmin }: { propertyId: number; isAdmin: boolean }) {
  const { data, failed, load } = useLoad<Person[]>(`/api/properties/${propertyId}/users`);
  // Only an admin may see everybody who has a login.
  const all = useLoad<{ id: number; name: string; email: string; role: string }[]>(isAdmin ? '/api/users' : null);
  const [who, setWho] = useState('');
  const [role, setRole] = useState('manager');
  const [asking, setAsking] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setError(''); }, [who, asking]);
  if (failed) return <p className={NOTE}>Could not read who can see it just now.</p>;
  if (!data) return <p role="status" className={NOTE}>Reading…</p>;
  const act = async (url: string, method: string, body?: unknown) => {
    setBusy(true); setError('');
    const r = await send(url, method, body);
    setBusy(false);
    if (r.error) return setError(r.error);
    setAsking(0); setWho(''); load();
  };
  const others = (all.data || []).filter((u) => u.role !== 'cleaner' && !data.some((p) => p.user_id === u.id));
  return (
    <div>
      {data.length === 0 && <p className={NOTE}>Nobody was added to this house. Admins see every house.</p>}
      {data.map((p) =>
      <div key={p.user_id} className="py-2 border-b border-[#F0F0F0] last:border-0">
          <div className="flex items-center gap-3 min-h-[44px]">
            <span className="flex-1 min-w-0">
              <span className="block text-[15px] leading-[21px] text-[#222222]">{p.name || p.email}</span>
              <span className="block text-[13px] leading-[18px] text-[#666666]">{MAY[p.role] || p.role}</span>
            </span>
            {p.role !== 'owner' && asking !== p.user_id && <button type="button" aria-label={`Remove ${p.name || p.email}`} onClick={() => setAsking(p.user_id)} className={BTN}>Remove</button>}
          </div>
          {asking === p.user_id &&
        <Confirm title={`Remove ${p.name || p.email}?`} text="They no longer see this house. Their login stays." action="Remove" busy={busy}
        onYes={() => act(`/api/properties/${propertyId}/share/${p.user_id}`, 'DELETE')} onNo={() => setAsking(0)} />}
        </div>
      )}
      {others.length > 0 &&
      <div className="flex flex-col gap-3 pt-3">
          <Field label="Add somebody"><select value={who} onChange={(e) => setWho(e.target.value)} className={INPUT}><option value="">Choose a person</option>{others.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}</select></Field>
          <Field label="What they can do"><select value={role} onChange={(e) => setRole(e.target.value)} className={INPUT}><option value="manager">{MAY.manager}</option><option value="viewer">{MAY.viewer}</option></select></Field>
          <div><button type="button" disabled={busy || !who} onClick={() => act(`/api/properties/${propertyId}/share`, 'POST', { user_id: Number(who), role })} className={BTN}>{busy ? 'One moment…' : 'Add'}</button></div>
        </div>
      }
      {error && <p role="alert" className="mt-2 text-[13px] text-[#991B1B]">{error}</p>}
    </div>);

}

function About({ house: h, isAdmin, onUpdated }: { house: House; isAdmin: boolean; onUpdated: () => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ error?: string; done?: string }>({});
  const facts: [string, React.ReactNode][] = [
  ['Address', h.address], ['Area', h.neighbourhood], ['Type', h.property_type],
  ['Lowest price', h.base_price ? cash(h.base_price, h.base_currency || 'ZAR') : ''], ['Currency', h.base_currency], ['Number in Smoobu', h.smoobu_id]];
  const update = async () => {
    setBusy(true); setSaid({});
    const r = await send('/api/sync/properties', 'POST');
    setBusy(false); setSaid(r.error ? { error: r.error } : { done: 'Up to date with Smoobu.' });
    if (!r.error) onUpdated();
  };
  return (
    <div>
      <dl className="text-[13px] leading-[19px]">
        {facts.filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex gap-3 py-1"><dt className="w-[124px] shrink-0 text-[#666666]">{k}</dt><dd className="flex-1 min-w-0 text-[#222222]">{v}</dd></div>)}
      </dl>
      <p className={`${NOTE} my-2`}>This comes from Smoobu. Change it there.</p>
      <Said {...said} />
      {isAdmin && <button type="button" disabled={busy} onClick={update} className={BTN}>{busy ? 'Updating…' : 'Update from Smoobu'}</button>}
    </div>);

}

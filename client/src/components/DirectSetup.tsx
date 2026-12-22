import React, { useEffect, useState } from 'react';
import { Account, Offer, Site, baseOf, useDirect, useLoad } from '../data/direct';
import { Copy, Pill } from './DirectBookingPage';
import { Group } from './MenuList';
import { Amount, BTN, BTN_MAIN, Chips, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, Toggle, send } from './PricingParts';

/** Direct setup: booking on the website, the offer for past guests, and whose account each house is paid into. */

const AREA = `${INPUT} h-[106px] py-2.5 leading-[21px]`;

export function DirectSetup() {
  const { data, setData, failed, load } = useDirect();
  const offer = useLoad<Offer>('/api/payment-links/return-offer');
  if (failed) return <div className={`${PAGE} flex items-center gap-3`}><p className={`${NOTE} flex-1`}>Could not read the setup just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  // Both first: a part that arrived late would push the one asked for out of view.
  if (!data || (!offer.data && !offer.failed)) return <div className={PAGE}><p role="status" className={NOTE}>Reading the setup…</p></div>;
  const base = baseOf(data);
  const name = (id: number) => data.accounts.find((a) => a.property_id === id)?.name || '';
  return (
    <div className={PAGE}>
      <Website sites={data.website} name={name} base={base}
      onSaved={(s) => { setData((d) => d && { ...d, website: d.website.map((x) => (x.property_id === s.property_id ? s : x)) }); offer.load(); }} />
      <div id="offer" className="scroll-mt-4"><OfferForm {...offer} /></div>
      <div id="accounts" className="scroll-mt-4">
        <Group title="Payment accounts" note="Your Paystack key stays hidden once it is saved.">
          {data.accounts.map((a) => <AccountRow key={a.property_id} a={a} base={base} onSaved={load} />)}
        </Group>
      </div>
    </div>);

}

function Website({ sites, name, base, onSaved }: { sites: Site[]; name: (id: number) => string; base: string; onSaved: (s: Site) => void }) {
  const [which, setWhich] = useState(String((sites.find((s) => s.enabled) || sites[0])?.property_id || ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [off, setOff] = useState<Site | null>(null);
  const save = async (s: Site) => {
    setBusy(true); setError('');
    const r = await send(`/api/payment-links/website/${s.property_id}`, 'PUT', { enabled: s.enabled, slug: s.slug, terms: s.terms, weekly_discount: s.weekly_discount, monthly_discount: s.monthly_discount });
    setBusy(false); setOff(null);
    if (r.error) { setError(r.error); return false; }
    onSaved(r as unknown as Site);
    return true;
  };
  const site = sites.find((s) => String(s.property_id) === which);
  return (
    <>
      <Said error={error} />
      <Group title="Booking on your website">
        {sites.map((s) =>
        <div key={s.property_id}>
            <div className="flex items-center gap-3 pr-4">
              <div className="flex-1 min-w-0">
                <Row title={name(s.property_id)} lines={[s.enabled ? 'Guests can book and pay' : s.paystack ? 'Not on your website' : 'Connect a live Paystack account first']} />
              </div>
              {(s.enabled || s.paystack) && <Toggle on={s.enabled} label={`${name(s.property_id)} on your website`} onChange={() => (s.enabled ? setOff(s) : save({ ...s, enabled: true }))} />}
            </div>
            {off?.property_id === s.property_id &&
          <div className="px-4 pb-3.5"><Confirm title={`Take ${name(s.property_id)} off your website?`} text="Guests can no longer book it there, and links with a discount code stop working for this house." action="Take it off" busy={busy} onYes={() => save({ ...s, enabled: false })} onNo={() => setOff(null)} /></div>
          }
          </div>
        )}
        {sites.length > 1 && <div className="px-4 py-3"><Chips label="House to set up" options={sites.map((s) => [String(s.property_id), name(s.property_id)])} value={which} onChange={setWhich} /></div>}
        {site && <SiteForm key={site.property_id} site={site} base={base} busy={busy} onSave={save} />}
      </Group>
    </>);

}

function SiteForm({ site, base, busy, onSave }: { site: Site; base: string; busy: boolean; onSave: (s: Site) => Promise<boolean> }) {
  const [weekly, setWeekly] = useState(String(site.weekly_discount ?? 0));
  const [monthly, setMonthly] = useState(String(site.monthly_discount ?? 0));
  const [slug, setSlug] = useState(site.slug);
  const [terms, setTerms] = useState(site.terms);
  const [reading, setReading] = useState(false);
  const [done, setDone] = useState(false);
  const changed = Number(weekly) !== (site.weekly_discount ?? 0) || Number(monthly) !== (site.monthly_discount ?? 0) || slug !== site.slug || terms !== site.terms;
  useEffect(() => { if (changed) setDone(false); }, [changed]);
  const url = `${base}/book/${site.slug}`;
  const button = `<a href="${url}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 28px;background:#222;color:#fff;border-radius:8px;font-weight:600;text-decoration:none">Book direct</a>`;
  return (
    <>
      <div className="px-4 py-3.5 flex gap-2.5">
        <Field label="7 nights or more" unit="% off"><Amount value={weekly} onChange={setWeekly} /></Field>
        <Field label="28 nights or more" unit="% off"><Amount value={monthly} onChange={setMonthly} /></Field>
      </div>
      <Row title="Address and booking terms" lines={['What guests accept before they pay']} onClick={() => setReading(!reading)} expanded={reading}>
        {reading &&
        <div className="flex flex-col gap-3">
            <Field label={`Address, after ${base.replace(/^https?:\/\//, '')}/book/`}><input value={slug} onChange={(e) => setSlug(e.target.value)} className={INPUT} /></Field>
            {slug !== site.slug && site.enabled && <p className={NOTE}>Links to the old address stop working, also the ones on your website and in messages already sent.</p>}
            <Field label="Terms: cancellation and house rules"><textarea value={terms} maxLength={4000} onChange={(e) => setTerms(e.target.value)} className={`${AREA} h-[200px]`} /></Field>
          </div>
        }
      </Row>
      {(changed || done) &&
      <div className="px-4 py-3 flex items-center gap-3">
          {changed ?
        <button type="button" disabled={busy} onClick={async () => setDone(await onSave({ ...site, slug, terms, weekly_discount: Number(weekly), monthly_discount: Number(monthly) }))} className={BTN_MAIN}>{busy ? 'One moment…' : 'Save'}</button> :
        <p role="status" className="text-[13px] text-[#0B5C47]">Saved.</p>}
        </div>
      }
      {site.enabled &&
      <Row title="Link and button for your website" lines={[<a href={url} target="_blank" rel="noreferrer" className="underline break-all">{url.replace(/^https?:\/\//, '')}</a>]}>
          <div className="flex flex-wrap gap-2"><Copy text={url}>Copy link</Copy><Copy text={button}>Copy button</Copy></div>
        </Row>
      }
    </>);

}

/**
 * The offer Smoobu's automated messages insert. It is written to Smoobu as
 * a placeholder of each house; nothing is sent to a guest from here.
 */
function OfferForm({ data, setData, failed, load }: ReturnType<typeof useLoad<Offer>>) {
  const [percent, setPercent] = useState('10');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<'code' | 'percent' | null>(null);
  const [how, setHow] = useState(false);
  const [see, setSee] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const savedPercent = String(data?.offer?.percent ?? 10);
  const savedText = data?.offer?.text ?? data?.default_text ?? '';
  useEffect(() => { setPercent(savedPercent); setText(savedText); }, [savedPercent, savedText]);
  if (failed) return <Group title="Offer in your thank-you message"><Row title="Could not read the offer just now"><button type="button" onClick={load} className={BTN}>Try again</button></Row></Group>;
  if (!data) return null;
  const code = data.offer?.code;
  const save = async (newCode: boolean) => {
    setBusy(true); setError(''); setDone('');
    const r = await send('/api/payment-links/return-offer', 'POST', { percent: Number(percent), text, new_code: newCode });
    setBusy(false); setAsking(null);
    if (r.error) return setError(r.error);
    const d = r as unknown as Offer;
    setData(d);
    if (d.failed?.length) setError(`Smoobu did not take the text for ${d.failed.join(', ')}. Try again.`);
    else setDone('Saved. Smoobu now uses this text.');
  };
  // Another percentage means another code, and the old one stops working.
  const newPercent = !!code?.usable && Number(percent) !== data.offer!.percent;
  const read = data.houses.filter((h) => h.message);
  return (
    <Group title="Offer in your thank-you message">
      <div className="px-4 py-3.5 flex flex-col gap-3">
        <Field label="Discount" unit="%"><Amount value={percent} onChange={setPercent} /></Field>
        <Field label="Text"><textarea value={text} maxLength={1200} onChange={(e) => setText(e.target.value)} className={AREA} /></Field>
        {data.houses.length === 0 && <p className={NOTE}>Put a house on your website first: the offer needs its booking link.</p>}
        {asking ?
        <Confirm title="Make a new code?" text={`${code?.code} stops working, also for guests who already have it.`} action={asking === 'code' ? 'Replace the code' : 'Save with a new code'} busy={busy} onYes={() => save(asking === 'code')} onNo={() => setAsking(null)} /> :
        <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || !percent || data.houses.length === 0} onClick={() => (newPercent ? setAsking('percent') : save(false))} className={BTN_MAIN}>{busy ? 'One moment…' : 'Save to Smoobu'}</button>
            {code && <button type="button" disabled={busy} onClick={() => setAsking('code')} className={BTN}>Replace the code</button>}
          </div>
        }
        {(error || done) && <div className="-mb-3"><Said error={error} done={done} /></div>}
      </div>
      <Row title="How it gets into your messages" onClick={() => setHow(!how)} expanded={how}>
        {how &&
        <div className={`${NOTE} flex flex-col gap-2`}>
            <p>Put <b className="text-[#222222]">{data.placeholder}</b> in a message template in Smoobu, and Smoobu fills in this text.</p>
            {data.parts && <p>To write the offer in Smoobu yourself, use <b className="text-[#222222]">{data.parts.link}</b> for the booking link and <b className="text-[#222222]">{data.parts.code}</b> for the code.</p>}
            <p>In the text above, {'{house}'}, {'{percent}'}, {'{link}'} and {'{code}'} are filled in for you.</p>
          </div>
        }
      </Row>
      {read.length > 0 &&
      <Row title="What guests read" onClick={() => setSee(!see)} expanded={see}>
          {see &&
        <div className="flex flex-col gap-3">
              {read.map((h) =>
          <div key={h.property_id}>
                  <p className="text-[13px] font-semibold text-[#222222]">{h.name}{h.in_smoobu ? '' : ', not in Smoobu yet'}</p>
                  <p className={`${NOTE} whitespace-pre-wrap break-words`}>{h.message}</p>
                </div>
          )}
            </div>
        }
        </Row>
      }
    </Group>);

}

function AccountRow({ a, base, onSaved }: { a: Account; base: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [key, setKey] = useState('');
  const [name, setName] = useState(a.account_name || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = async (method: 'PUT' | 'DELETE') => {
    setBusy(true); setError('');
    const r = await send(`/api/payment-links/accounts/${a.property_id}`, method, method === 'PUT' ? { secret_key: key, account_name: name } : undefined);
    setBusy(false); setAsking(false);
    if (r.error) return setError(r.error);
    setKey(''); setOpen(false); onSaved();
  };
  return (
    <Row title={<>{a.name}{a.mode === 'test' && <> <Pill text="Test" tone="bg-[#FAEEDA] text-[#7A470A]" /></>}</>}
    lines={[a.connected ? `Paystack, ${a.account_name}` : 'Not connected: guests cannot pay yet']}
    right={<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={BTN}>{open ? 'Close' : a.connected ? 'Change' : 'Connect'}</button>}>
      {open &&
      <div className="flex flex-col gap-3">
          <Field label="Whose account"><input autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} className={INPUT} /></Field>
          <Field label="Secret or restricted key from Paystack"><input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} className={INPUT} /></Field>
          <p className={NOTE}>In Paystack, open Developers, then API configuration. A restricted key needs Transactions (read and write) and Balance (read). Set the webhook address there to <span className="break-all">{base}/paystack/webhook</span>.</p>
          {asking ?
        <Confirm title={`Disconnect ${a.name}?`} text="Guests can no longer pay for this house, also not with links you already sent." action="Disconnect" busy={busy} onYes={() => act('DELETE')} onNo={() => setAsking(false)} /> :
        <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || !key || !name.trim()} onClick={() => act('PUT')} className={BTN_MAIN}>{busy ? 'One moment…' : 'Save'}</button>
              {a.connected && <button type="button" onClick={() => setAsking(true)} className={BTN}>Disconnect</button>}
            </div>
        }
          {error && <p role="alert" className="text-[13px] text-[#991B1B]">{error}</p>}
        </div>
      }
    </Row>);

}

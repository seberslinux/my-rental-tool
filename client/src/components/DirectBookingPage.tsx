import React, { useState } from 'react';
import { Code, Direct, Offer, PayLink, baseOf, payUrl, today, useDirect, useLoad, whatsApp } from '../data/direct';
import { ChannelIcon } from './ChannelIcon';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { Amount, BTN, BTN_MAIN, Confirm, Field, INPUT, NOTE, PAGE, Row, Stats, cash, count, date, send, span } from './PricingParts';

/**
 * Direct bookings: every payment link and where it stands, the offer for
 * past guests, and codes for one guest. A new link and the setup have
 * pages of their own.
 */

const FEW = 5;
const GREEN = 'bg-[#EAF4F0] text-[#0B5C47]';
const AMBER = 'bg-[#FAEEDA] text-[#7A470A]';
const RED = 'bg-[#FCEBEB] text-[#A32D2D]';
const GREY = 'bg-[#F0F0F0] text-[#5A5A5A]';
const STATUS: Record<string, [string, string]> = {
  open: ['Sent', GREY], pending: ['At checkout', AMBER], booking: ['Booking now', AMBER],
  booked: ['Paid, booked', GREEN], paid_unbooked: ['Paid, not booked', RED],
  expired: ['Expired', GREY], cancelled: ['Cancelled', GREY],
};
export const Pill = ({ text, tone }: { text: string; tone: string }) =>
  <span className={`inline-block text-[12px] leading-[15px] font-semibold px-2 py-[3px] rounded-[6px] whitespace-nowrap ${tone}`}>{text}</span>;
const year = (iso: string) => `${date(iso)} ${iso.slice(0, 4)}`;

/** A button that copies, and says so for a moment. */
export function Copy({ text, children, className = BTN }: { text: string; children: string; className?: string }) {
  const [said, setSaid] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setSaid('Copied'); } catch { setSaid('Could not copy'); }
    setTimeout(() => setSaid(''), 1500);
  };
  return <button type="button" onClick={copy} className={className}>{said || children}</button>;
}

export function DirectBookingPage({ isAdmin, onOpen }: { isAdmin: boolean; onOpen: (tab: string, part?: string) => void }) {
  const { data, failed, load } = useDirect();
  const [all, setAll] = useState(false);
  const links = data?.links || [];
  // Money paid without a booking, or still owed, is never tucked away.
  const shown = links.filter((l, i) => all || i < FEW || l.status === 'paid_unbooked' || l.balance_open);
  return (
    <div className={PAGE}>
      <button type="button" onClick={() => onOpen('direct-new')} className={`${BTN_MAIN} -mt-2 mb-[22px]`}>New payment link</button>

      {failed ?
      <div className="flex items-center gap-3 mb-[22px]"><p className={`${NOTE} flex-1`}>Could not read the links just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div> :
      <Group title="Payment links" note="Open links can be copied, sent on WhatsApp or cancelled. If a payment arrives but the booking fails, “Try booking again” shows here.">
          {!data ? <p role="status" className={`${NOTE} px-4 py-3`}>Reading the links…</p> :
        links.length === 0 ? <p className={`${NOTE} px-4 py-3`}>No links yet. A guest pays with one, and the booking is made in Smoobu.</p> :
        shown.map((l) => <LinkRow key={l.id} l={l} base={baseOf(data)} onChanged={load} />)}
        </Group>
      }
      {links.length > shown.length && <button type="button" onClick={() => setAll(true)} className={`${BTN} -mt-2 mb-[22px]`}>Show all {links.length}</button>}

      {isAdmin && data &&
      <>
          <PastGuests onChange={() => onOpen('direct-setup', 'offer')} />
          <Codes d={data} />
          <Group title="Setup">
            <Row title="Booking on your website" lines={['Address, terms, long-stay discounts']} onClick={() => onOpen('direct-setup')} />
            <Row title="Payment accounts" lines={['Paystack for each house']} onClick={() => onOpen('direct-setup', 'accounts')} />
          </Group>
        </>
      }
    </div>);

}

function LinkRow({ l, base, onChanged }: { l: PayLink; base: string; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const house = l.property_name || '';
  const overdue = !!l.balance_open && !!l.balance_due && l.balance_due < today();
  const [label, tone] = l.balance_open ? overdue ? ['Balance overdue', RED] : ['Deposit paid', AMBER] : STATUS[l.status] || [l.status, GREY];
  const paid = ['booked', 'booking', 'paid_unbooked'].includes(l.status);
  const deposit = l.plan === 'deposit' && l.deposit != null && l.balance != null && paid;
  const open = ['open', 'pending'].includes(l.status);
  const act = async (what: 'cancel' | 'retry') => {
    setBusy(true); setError('');
    const r = await send(`/api/payment-links/${l.id}/${what}`, 'POST', {});
    setBusy(false); setAsking(false);
    if (r.error) setError(r.error);
    onChanged();
  };
  const actions = open || l.status === 'paid_unbooked' || l.balance_open || error;
  return (
    <Row
      icon={<ChannelIcon type="direct" size={32} />}
      title={`${[l.first_name, l.last_name].filter(Boolean).join(' ')}, ${house}`}
      right={<Pill text={label} tone={tone} />}
      lines={[
      `${span(l.check_in, l.check_out)}, ${count(l.adults + l.children, 'guest')}`,
      `${paid && !deposit ? 'Paid' : 'Price'} ${cash(l.amount)}.${l.airbnb ? ` On Airbnb: ${cash(l.airbnb)}` : ''}`,
      deposit && `Deposit ${cash(l.deposit)} paid. Balance ${cash(l.balance)} ${l.balance_paid_at ? 'paid' : l.balance_due ? `due ${date(l.balance_due)}` : 'open'}.`,
      (l.source === 'website' || l.smoobu_reservation_id) && [l.source === 'website' && 'From your website', l.smoobu_reservation_id && `Smoobu booking ${l.smoobu_reservation_id}`].filter(Boolean).join(', '),
      l.error && <span className="text-[#991B1B]">{l.error}</span>]}>
      {actions &&
      <div className="pl-11">
          {asking ?
        <Confirm title="Cancel this link?" text={`${l.first_name} can no longer pay with it.`} action="Cancel the link" busy={busy} onYes={() => act('cancel')} onNo={() => setAsking(false)} /> :
        <div className="flex flex-wrap gap-2">
              {open &&
          <>
                  <Copy text={payUrl(base, l)}>Copy link</Copy>
                  <a href={whatsApp(base, l, house)} target="_blank" rel="noreferrer" className={BTN}>WhatsApp</a>
                  <button type="button" onClick={() => setAsking(true)} className={BTN}>Cancel</button>
                </>
          }
              {l.status === 'paid_unbooked' && <button type="button" disabled={busy} onClick={() => act('retry')} className={BTN_MAIN}>{busy ? 'One moment…' : 'Try booking again'}</button>}
              {l.balance_open && <Copy text={payUrl(base, l)}>Copy balance link</Copy>}
            </div>
        }
          {error && <p role="alert" className="mt-2 text-[13px] text-[#991B1B]">{error}</p>}
        </div>
      }
    </Row>);

}

function PastGuests({ onChange }: { onChange: () => void }) {
  const { data, failed, load } = useLoad<Offer>('/api/payment-links/return-offer');
  if (failed) return <Group title="Offer for past guests"><Row title="Could not read the offer just now"><button type="button" onClick={load} className={BTN}>Try again</button></Row></Group>;
  if (!data) return null;
  const o = data.offer;
  const code = o?.code;
  if (!o || !code) {
    return (
      <Group title="Offer for past guests">
        <Row title="Invite guests to book direct next time" lines={['One shared discount code. Smoobu adds it to your thank-you message.']}>
          <button type="button" onClick={onChange} className={BTN}>Set up the offer</button>
        </Row>
      </Group>);

  }
  const inSmoobu = data.houses.length > 0 && data.houses.every((h) => h.in_smoobu);
  return (
    <Group title="Offer for past guests">
      <Stats items={[{ value: `${o.percent}%`, label: 'off the next stay' }, { value: String(code.uses), label: code.uses === 1 ? 'time used' : 'times used' }]} />
      <Row title={code.code} lines={[code.usable ?
      `Valid until ${year(code.expires_on)}. ${inSmoobu ? 'Smoobu adds it to your thank-you message.' : 'Not in Smoobu for every house yet.'}` :
      'This code no longer works. Save the offer again to get a new one.']}>
        <div className="flex flex-wrap gap-2">
          {code.usable && <Copy text={code.code}>Copy code</Copy>}
          <button type="button" onClick={onChange} className={BTN}>Change offer</button>
        </div>
      </Row>
    </Group>);

}

/**
 * A discount for one guest. It comes with a link per house that fills the
 * code in; the website itself never mentions codes.
 */
function Codes({ d }: { d: Direct }) {
  const { data, failed, load } = useLoad<Code[]>('/api/payment-links/codes');
  const [making, setMaking] = useState(false);
  const [label, setLabel] = useState('');
  const [percent, setPercent] = useState('10');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [off, setOff] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const houses = d.website.filter((w) => w.enabled).map((w) => ({ slug: w.slug, name: d.accounts.find((a) => a.property_id === w.property_id)?.name || w.slug }));
  const state = (c: Code) => (!c.active ? 'Switched off' : c.uses >= c.max_uses ? 'Used' : c.expires_on < today() ? 'Expired' : null);
  // The shared offer code is shown with the offer, not here.
  const list = (data || []).filter((c) => c.max_uses === 1);
  const live = list.filter((c) => !state(c));
  const shown = all ? list : live;
  const make = async () => {
    setBusy(true); setError('');
    const r = await send('/api/payment-links/codes', 'POST', { label: label.trim() || null, percent: Number(percent) });
    setBusy(false);
    if (r.error) return setError(r.error);
    setLabel(''); setMaking(false); load();
  };
  const disable = async (c: Code) => {
    setBusy(true); setError('');
    const r = await send(`/api/payment-links/codes/${c.id}/disable`, 'POST', {});
    setBusy(false); setOff(null);
    if (r.error) return setError(r.error);
    load();
  };
  return (
    <>
      <Group title="Codes for one guest">
        <Row
          icon={<span className="w-8 h-8 rounded-full bg-[#F0F0F0] text-[#5A5A5A] flex items-center justify-center shrink-0"><Icon name="tag" size={16} /></span>}
          title="Give a guest their own discount" lines={['One booking, within a year. The link fills in the code.']}>
          <div className="pl-11">
            {!making ? <button type="button" onClick={() => setMaking(true)} className={BTN}>New code</button> :
            <div className="flex flex-col gap-3">
                <div className="flex gap-2.5">
                  <Field label="Guest, only you see this"><input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} className={INPUT} /></Field>
                  <div className="w-[96px]"><Field label="Discount" unit="%"><Amount value={percent} onChange={setPercent} /></Field></div>
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={busy || !percent} onClick={make} className={BTN_MAIN}>{busy ? 'One moment…' : 'Create code'}</button>
                  <button type="button" onClick={() => setMaking(false)} className={BTN}>Cancel</button>
                </div>
              </div>
            }
            {(error || failed) && <p role="alert" className="mt-2 text-[13px] text-[#991B1B]">{error || 'Could not read the codes just now.'}</p>}
          </div>
        </Row>
        {shown.map((c) => {
          const st = state(c);
          return (
            <Row key={c.id} title={`${c.label || 'No name'}, ${c.percent}% off`} lines={[`${c.code}, valid until ${year(c.expires_on)}`]} right={st ? <Pill text={st} tone={st === 'Used' ? GREEN : GREY} /> : undefined}>
              {!st && (off === c.id ?
              <Confirm title="Switch this code off?" text="The guest can no longer use it. It cannot be switched on again." action="Switch off" busy={busy} onYes={() => disable(c)} onNo={() => setOff(null)} /> :
              <div className="flex flex-wrap gap-2">
                  {houses.map((h) => <Copy key={h.slug} text={`${baseOf(d)}/book/${h.slug}?code=${encodeURIComponent(c.code)}`}>{`Copy link: ${h.name}`}</Copy>)}
                  {houses.length === 0 && <p className={NOTE}>Switch on booking on your website to get a link.</p>}
                  <button type="button" onClick={() => setOff(c.id)} className={BTN}>Switch off</button>
                </div>)}
            </Row>);

        })}
      </Group>
      {!all && list.length > live.length && <button type="button" onClick={() => setAll(true)} className={`${BTN} -mt-2 mb-[22px]`}>Show old codes</button>}
    </>);

}

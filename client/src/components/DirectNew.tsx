import React, { useEffect, useState } from 'react';
import { PayLink, Quote, baseOf, mail, payUrl, today, useDirect, whatsApp } from '../data/direct';
import { Copy } from './DirectBookingPage';
import { Group } from './MenuList';
import { Amount, BTN, BTN_MAIN, Field, INPUT, NOTE, PAGE, Row, Said, cash, count, date, nextDay, send } from './PricingParts';

/**
 * A payment link for one guest: the stay, what it costs on Airbnb and
 * direct, and who it is for. The guest pays on Paystack and the booking
 * is made in Smoobu.
 */

// What each way costs: Airbnb keeps 17.25%; Paystack about 3.1% + R1, plus VAT on that.
const viaAirbnb = (n: number) => n * (1 - 0.1725);
const viaPaystack = (n: number) => n - (n * 0.031 + 1) * 1.15;

export function DirectNew({ houses, start }: { houses: { id: number; name: string }[]; start: { propertyId: number; from?: string; to?: string } }) {
  const { data } = useDirect();
  const [form, setForm] = useState({
    property_id: start.propertyId || houses[0]?.id || 0, check_in: start.from || nextDay(today(), 7), check_out: start.to || nextDay(today(), 9),
    adults: '2', children: '0', first_name: '', last_name: '', email: '', phone: '', note: '', hours: '48',
  });
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState('');
  const [amount, setAmount] = useState('');
  const [how, setHow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<PayLink | null>(null);

  // A fresh quote whenever the stay changes; the price follows it until edited.
  const { property_id, check_in, check_out } = form;
  useEffect(() => {
    setQuote(null); setQuoteError('');
    if (!property_id || !check_in || !check_out || check_out <= check_in) return;
    let live = true;
    send('/api/payment-links/quote', 'POST', { property_id, check_in, check_out }).then((q) => {
      if (!live) return;
      if (q.error) return setQuoteError(q.error);
      setQuote(q as unknown as Quote); setAmount(String(Math.round(q.direct_total)));
    });
    return () => { live = false; };
  }, [property_id, check_in, check_out]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const arrive = (e: React.ChangeEvent<HTMLInputElement>) => {
    const at = e.target.value;
    // Moving the arrival past the departure moves the stay, not just one end of it.
    const nights = Math.max(1, Math.round((Date.parse(check_out) - Date.parse(check_in)) / 864e5) || 1);
    setForm({ ...form, check_in: at, check_out: at && at >= check_out ? nextDay(at, nights) : check_out });
  };
  const total = Number(amount) || 0;
  const below = quote?.airbnb_total ? Math.round(100 * (1 - total / quote.airbnb_total)) : null;
  const account = data?.accounts.find((a) => a.property_id === property_id);
  const house = houses.find((h) => h.id === property_id)?.name || '';
  const missing = !quote?.available ? '' : total < 100 ? 'The price must be at least R100.' : !form.first_name.trim() ? 'Fill in the first name.' : !/\S+@\S+\.\S+/.test(form.email) ? 'Fill in the email address.' : '';

  const create = async () => {
    if (missing) return setError(missing);
    setError(''); setBusy(true);
    const l = await send('/api/payment-links', 'POST', { ...form, adults: Number(form.adults), children: Number(form.children), hours: Number(form.hours), amount: total });
    setBusy(false);
    if (l.error) return setError(l.error);
    setMade(l as unknown as PayLink);
    setForm({ ...form, first_name: '', last_name: '', email: '', phone: '', note: '' });
  };

  if (made) {
    const base = baseOf(data);
    const at = made.property_name || houses.find((h) => h.id === made.property_id)?.name || '';
    return (
      <div className={PAGE}>
        <Group title={`The link for ${made.first_name} is ready`} note="The dates are checked again when the guest pays.">
          <Row title={`${at}, ${cash(made.amount)}`} lines={[<span className="break-all">{payUrl(base, made)}</span>]}>
            <div className="flex flex-wrap gap-2">
              <a href={whatsApp(base, made, at)} target="_blank" rel="noreferrer" className={BTN_MAIN}>Send on WhatsApp</a>
              <Copy text={payUrl(base, made)}>Copy link</Copy>
              <a href={mail(base, made, at)} className={BTN}>Email</a>
            </div>
          </Row>
        </Group>
        <button type="button" onClick={() => setMade(null)} className={`${BTN} -mt-2`}>Make another link</button>
      </div>);

  }

  return (
    <div className={PAGE}>
      <Group title="Stay" note={account ?
      account.connected ? `Paid into ${account.account_name}’s Paystack account${account.mode === 'test' ? ', in test mode: no real money' : ''}.` : `${account.name} has no Paystack account yet, so the guest cannot pay this link.` :
      undefined}>
        <div className="px-4 py-3.5 flex flex-col gap-3">
          <Field label="House"><select value={property_id} onChange={(e) => setForm({ ...form, property_id: Number(e.target.value) })} className={INPUT}>{houses.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></Field>
          <div className="flex gap-2.5">
            <Field label="Arrive"><input type="date" value={check_in} min={today()} onChange={arrive} className={INPUT} /></Field>
            <Field label="Leave"><input type="date" value={check_out} min={check_in ? nextDay(check_in) : today()} onChange={set('check_out')} className={INPUT} /></Field>
          </div>
          <div className="flex gap-2.5">
            <Field label="Adults"><input type="number" inputMode="numeric" min={1} value={form.adults} onChange={set('adults')} className={INPUT} /></Field>
            <Field label="Children"><input type="number" inputMode="numeric" min={0} value={form.children} onChange={set('children')} className={INPUT} /></Field>
          </div>
        </div>
      </Group>

      <Group title="Price">
        {!quote ?
        <p role={quoteError ? 'alert' : 'status'} className={`px-4 py-3 text-[13px] leading-[19px] ${quoteError ? 'text-[#991B1B]' : 'text-[#666666]'}`}>{quoteError || (check_out <= check_in ? 'Choose a departure after the arrival.' : 'Working out the price…')}</p> :
        <>
            {!quote.available &&
          <p role="alert" className="px-4 py-3 text-[13px] leading-[19px] text-[#991B1B]">
                {quote.taken.length ? `Already taken: ${quote.taken.map((x) => date(x)).join(', ')}.` : `No price in Smoobu for ${quote.unpriced.map((x) => date(x)).join(', ')}.`}
              </p>
          }
            {quote.below_min_stay && <p className="px-4 py-3 text-[13px] leading-[19px] text-[#666666]">Smoobu asks for at least {quote.min_stay} nights here. You can still make the link.</p>}
            {(quote.available || quote.airbnb_total > 0) && <>
            <Row title="On Airbnb" lines={[`${count(quote.nights, 'night')}, cleaning included`]} right={cash(quote.airbnb_total)} onClick={() => setHow(!how)} expanded={how}>
              {how && <p className={NOTE}>Your Smoobu rates {cash(quote.rates)}, plus the {quote.airbnb_markup}% you add on Airbnb, plus {cash(quote.cleaning)} cleaning.</p>}
            </Row>
            <div className="px-4 py-3.5">
              <Field label="Direct price"><Amount value={amount} onChange={setAmount} /></Field>
              {below != null && <p className={`${NOTE} mt-1.5`}>{below === 0 ? 'The same as on Airbnb' : `${Math.abs(below)}% ${below > 0 ? 'below' : 'above'} Airbnb`}</p>}
            </div>
            <Row title="You receive" lines={['After Paystack’s fee']} right={total ? cash(viaPaystack(total)) : '–'} />
            <Row title="Through Airbnb" lines={['After its fee']} right={cash(viaAirbnb(quote.airbnb_total))} />
            </>}
          </>
        }
      </Group>

      <Group title="Guest">
        <div className="px-4 py-3.5 flex flex-col gap-3">
          <div className="flex gap-2.5">
            <Field label="First name"><input autoComplete="off" value={form.first_name} onChange={set('first_name')} className={INPUT} /></Field>
            <Field label="Last name"><input autoComplete="off" value={form.last_name} onChange={set('last_name')} className={INPUT} /></Field>
          </div>
          <Field label="Email, for the receipt"><input type="email" autoComplete="off" value={form.email} onChange={set('email')} className={INPUT} /></Field>
          <Field label="WhatsApp number"><input type="tel" autoComplete="off" value={form.phone} onChange={set('phone')} className={INPUT} /></Field>
          <div className="flex gap-2.5">
            <Field label="Open for">
              <select value={form.hours} onChange={set('hours')} className={INPUT}><option value="24">1 day</option><option value="48">2 days</option><option value="72">3 days</option><option value="168">7 days</option></select>
            </Field>
            <Field label="Note in Smoobu"><input value={form.note} onChange={set('note')} className={INPUT} /></Field>
          </div>
        </div>
      </Group>

      <Said error={error} />
      <button type="button" onClick={create} disabled={busy || !quote?.available} className={`${BTN_MAIN} -mt-2`}>{busy ? 'One moment…' : 'Create link'}</button>
      <p className={`${NOTE} mt-2`}>Then copy it or send it on WhatsApp. The dates are checked again when the guest pays.</p>
    </div>);

}

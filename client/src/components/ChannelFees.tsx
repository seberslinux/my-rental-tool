import React, { useCallback, useEffect, useState } from 'react';
import { apiGet, Unauthorized } from '../data/session';
import { ChannelHealthCard } from './ChannelHealthCard';
import { Group } from './MenuList';
import { BTN, BTN_MAIN, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, Table, cash, count, date, pct, send } from './PricingParts';

/**
 * What each channel adds for the guest and takes from you.
 *
 * Fees are a share of what the guest pays, from the channel's invoices:
 * commission, VAT on the commission, bank charges. What is added is a share
 * of your rate, set in Smoobu and repeated here. To be paid your full rate
 * the channel has to add 1 / (1 − fees) − 1, always more than the fees.
 *
 * A fee applies from a date. A new fee is a new row, so a booking keeps the
 * fee of the day it was made.
 */

interface Version { valid_from: string | null; commission: number; bank_charges: number; total_fees: number }
interface Channel {
  channel: string; label: string; valid_from: string | null; history: Version[];
  commission: number | null; vat_on_commission: number | null; bank_charges: number | null;
  total_fees: number | null; total_markup: number | null; smoobu_markup: number; vat_rate: number;
}
type Kept = Record<string, { commission: number; bookings: number; low: number; high: number }>;

export function ChannelFees({ propertyId }: { propertyId: number }) {
  const [rows, setRows] = useState<Channel[] | null>(null);
  const [kept, setKept] = useState<Kept>({});
  const [form, setForm] = useState<{ channel: string; commission: string; bank: string; from: string } | null>(null);
  const [added, setAdded] = useState<Record<string, string> | null>(null);
  const [removing, setRemoving] = useState<{ channel: string; label: string; from: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(async () => {
    try {
      setRows((await apiGet<{ channels: Channel[] }>(`/api/properties/${propertyId}/channel-fees`)).channels);
    } catch (e) {
      if (!(e instanceof Unauthorized)) setError('Could not load the fees.');
    }
  }, [propertyId]);
  useEffect(() => {
    load();
    // Measured from past bookings; a house without any has nothing to say.
    apiGet<{ commissions?: Kept }>(`/api/properties/${propertyId}/observed-markup`).then((o) => setKept(o.commissions || {})).catch(() => setKept({}));
  }, [load, propertyId]);

  if (!rows) return <div className={PAGE}>{error ? <Said error={error} /> : <p className={NOTE}>Loading…</p>}</div>;

  const vat = rows[0]?.vat_rate ?? 15;
  const run = async (call: () => ReturnType<typeof send>, said: string) => {
    setBusy(true); setError(''); setDone('');
    const r = await call();
    if (!r.error) await load();
    setBusy(false);
    if (r.error) return setError(r.error);
    setForm(null); setAdded(null); setRemoving(null); setDone(said);
  };
  const edit = (channel: string) => {
    const r = rows.find((x) => x.channel === channel)!;
    setAdded(null); setError(''); setDone('');
    setForm({ channel, commission: r.commission == null ? '' : String(r.commission), bank: r.bank_charges == null ? '' : String(r.bank_charges), from: r.valid_from || '' });
  };
  const current = form && rows.find((r) => r.channel === form.channel);
  const formTotal = form ? Number(form.commission || 0) * (1 + vat / 100) + Number(form.bank || 0) : 0;
  const needed = rows.filter((r) => r.total_markup != null).map((r) => `${pct(r.total_markup)} on ${r.label}`);
  const past = rows.flatMap((r) => r.history.slice(0).reverse().filter((h) => (h.valid_from || null) !== (r.valid_from || null)).map((h) => {
    // It ended when the next one began.
    const later = r.history.filter((x) => (x.valid_from || '') > (h.valid_from || '')).sort((a, b) => (a.valid_from || '').localeCompare(b.valid_from || ''))[0];
    return { r, h, until: later?.valid_from || null };
  }));
  const measured = rows.filter((r) => kept[r.channel]);

  return (
    <div className={PAGE}>
      <Said error={error} done={done} />
      <Group title="What guests pay and you keep" right="Per R1,000 of your rate"
      note={needed.length ? `To be paid your full rate, a channel has to add ${needed.join(' and ')}.` : undefined}>
        <Table cols="1.4fr .9fr 1fr 1fr" head={['', 'Added', 'Guest pays', 'You keep']} rows={rows.map((r) => {
          const guest = 1000 * (1 + r.smoobu_markup / 100);
          return { key: r.channel, cells: [r.label, pct(r.smoobu_markup), cash(guest), r.total_fees == null ? 'No fee set' : cash(guest * (1 - r.total_fees / 100))] };
        })} />
      </Group>
      {added ?
      <form className="bg-white border border-[#EBEBEB] rounded-[12px] p-4 -mt-2 mb-[22px]" onSubmit={(e) => {
        e.preventDefault();
        run(() => send(`/api/properties/${propertyId}`, 'PUT', Object.fromEntries(rows.map((r) => [`guest_markup_${r.channel}`, Number(added[r.channel]) || 0]))), 'Saved. Smoobu itself was not changed.');
      }}>
          <div className="grid grid-cols-3 gap-2.5">
            {rows.map((r) => <Field key={r.channel} label={r.label} unit="%"><input type="number" inputMode="decimal" step="0.01" min={0} max={200} value={added[r.channel]} onChange={(e) => setAdded({ ...added, [r.channel]: e.target.value })} className={INPUT} /></Field>)}
          </div>
          <p className={`${NOTE} mt-2.5`}>The percentage is set in Smoobu. Enter the same here, so the figures in this app are right.</p>
          <div className="flex gap-2 mt-3"><button disabled={busy} className={BTN_MAIN}>Save</button><button type="button" onClick={() => setAdded(null)} className={BTN}>Cancel</button></div>
        </form> :
      <button type="button" onClick={() => { setForm(null); setDone(''); setAdded(Object.fromEntries(rows.map((r) => [r.channel, String(r.smoobu_markup ?? 0)]))); }} className={`${BTN} -mt-2 mb-[22px]`}>Change what is added</button>
      }

      <Group title="Channel fees">
        <Table cols="1.4fr 1.1fr .8fr .8fr .9fr" head={['', 'Commission', 'VAT', 'Bank', 'Total']} rows={rows.filter((r) => r.total_fees != null).map((r) => (
        { key: r.channel, cells: [r.label, pct(r.commission), pct(r.vat_on_commission), pct(r.bank_charges), pct(r.total_fees)] }))} />
        {past.map(({ r, h, until }) =>
        <Row key={`${r.channel}${h.valid_from}`} title={until ? `${r.label} before ${date(until)}` : `${r.label} from ${h.valid_from ? date(h.valid_from) : 'the start'}`}
        lines={[
        `Commission ${until ? 'was' : 'will be'} ${pct(h.commission)}, bank charges ${pct(h.bank_charges)}. ${until ? 'Older bookings keep the old fee.' : ''}`,
        <button type="button" onClick={() => setRemoving({ channel: r.channel, label: r.label, from: h.valid_from })} className="min-h-[32px] font-semibold text-[#D91C45]">Remove</button>]}>
            {removing && removing.channel === r.channel && removing.from === h.valid_from &&
          <Confirm title={`Remove this ${r.label} fee?`} text="Bookings made in that time will then use another fee, so what you kept on them changes in Money and Analytics."
          action="Remove" busy={busy} onYes={() => run(() => send(`/api/properties/${propertyId}/channel-fees/${r.channel}/${h.valid_from || 'start'}`, 'DELETE'), 'Removed.')} onNo={() => setRemoving(null)} />
          }
          </Row>
        )}
        {measured.length > 0 &&
        <Row title="What your bookings show" lines={measured.map((r) => {
          const k = kept[r.channel];
          return `${r.label} kept ${k.commission}% commission on your last ${count(k.bookings, 'booking')}${k.low !== k.high ? ` (${k.low}% to ${k.high}%)` : ''}`;
        })} />
        }
      </Group>
      {form && current ?
      <form className="bg-white border border-[#EBEBEB] rounded-[12px] p-4 -mt-2 mb-[22px]" onSubmit={(e) => {
        e.preventDefault();
        run(() => send(`/api/properties/${propertyId}/channel-fees`, 'PUT', { channels: [{ channel: form.channel, valid_from: form.from || null, commission: Number(form.commission) || 0, bank_charges: Number(form.bank) || 0 }] }), 'Saved. What you keep now uses this fee.');
      }}>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="Channel"><select value={form.channel} onChange={(e) => edit(e.target.value)} className={INPUT}>{rows.map((r) => <option key={r.channel} value={r.channel}>{r.label}</option>)}</select></Field>
            <Field label="Starts on"><input type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} className={INPUT} /></Field>
            <Field label="Commission" unit="%"><input required type="number" inputMode="decimal" step="0.01" min={0} max={60} value={form.commission} onChange={(e) => setForm({ ...form, commission: e.target.value })} className={INPUT} /></Field>
            <Field label="Bank charges" unit="%"><input type="number" inputMode="decimal" step="0.01" min={0} max={60} placeholder="0" value={form.bank} onChange={(e) => setForm({ ...form, bank: e.target.value })} className={INPUT} /></Field>
          </div>
          <p className={`${NOTE} mt-2.5`}>
            {pct(formTotal)} in total, with {vat}% VAT on the commission. {current.commission == null ? 'Without a date it counts from the start.' :
          form.from === (current.valid_from || '') ? 'This corrects the fee you have now. If the channel changed its fee, pick the day it starts, and older bookings keep the old one.' :
          'This adds a new fee from that day. Older bookings keep the old one.'}
          </p>
          <div className="flex gap-2 mt-3"><button disabled={busy} className={BTN_MAIN}>Save fee</button><button type="button" onClick={() => setForm(null)} className={BTN}>Cancel</button></div>
        </form> :
      <button type="button" onClick={() => edit(rows[0].channel)} className={`${BTN_MAIN} -mt-2 mb-[22px]`}>Change a fee</button>
      }

      <ChannelHealthCard propertyId={propertyId} />
    </div>);

}

import React, { useState } from 'react';
import { today, useLoad } from '../data/direct';
import { Group } from './MenuList';
import { Channel, Overview, Rule, channelName, ruleText, useMoney } from './MoneyPage';
import { Amount, BTN, BTN_MAIN, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, cash, monthOf, send, shortDate } from './PricingParts';

/**
 * Costs: what is left of a month after fees, cleaning, supplies, repairs
 * and monthly costs, and when each channel pays out.
 */

interface Item { id?: number; what: string; property: string; date?: string; amount: number }
interface Costs {
  month: string; currency: string; kept: number; left: number;
  lines: { id: string; label: string; total: number; items: Item[] }[];
  monthly: { id: number; property_id: number; property: string; name: string; amount: number }[];
}
type House = { id: number; name: string };

const KINDS: [string, string][] = [['Supplies', 'Supplies'], ['Laundry', 'Laundry'], ['Cleaning', 'Cleaning'], ['Repair & Maintenance', 'Repairs'], ['Electricity', 'Electricity'], ['Water', 'Water'], ['Gardening', 'Gardening'], ['Improvements', 'Improvements'], ['Other', 'Something else']];
/** This month, the next and the twelve before. */
export const months = () => {
  const [y, m] = today().split('-').map(Number);
  return Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(y, m - i, 1)).toISOString().slice(0, 7));
};

export function MoneyCosts({ propertyId = 0, houses, isAdmin, monthlyFor }: {
  propertyId?: number; houses: House[]; isAdmin: boolean;
  /** Opened from a house, to change its monthly costs. */
  monthlyFor?: number;
}) {
  const [month, setMonth] = useState(today().slice(0, 7));
  const { data, failed, load } = useLoad<Costs>(`/api/money/costs?month=${month}${propertyId ? `&property_id=${propertyId}` : ''}`);
  const money = useMoney(propertyId);
  const [open, setOpen] = useState('');
  const [form, setForm] = useState<'' | 'cost' | 'monthly'>(monthlyFor ? 'monthly' : '');
  const [asking, setAsking] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  if (failed) return <div className={`${PAGE} flex items-center gap-3`}><p className={`${NOTE} flex-1`}>Could not read the costs just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  // Both first: a part that arrived late would push the one asked for out of view.
  if (!data || (!money.data && !money.failed)) return <div className={PAGE}><p role="status" className={NOTE}>Reading the costs…</p></div>;
  const cur = data.currency;
  const act = async (url: string, method: string, body?: unknown, said = '') => {
    setBusy(true); setError(''); setDone('');
    const r = await send(url, method, body);
    setBusy(false); setAsking(null);
    if (r.error) { setError(r.error); return false; }
    setDone(said); load();
    return true;
  };
  const start = monthlyFor || propertyId || houses[0]?.id || 0;
  const show = (f: 'cost' | 'monthly') => { setForm(form === f ? '' : f); setError(''); setDone(''); };
  return (
    <div className={PAGE}>
      <Group title={`What is left in ${monthOf(data.month)}`} right={
      <select aria-label="Month" value={month} onChange={(e) => { setMonth(e.target.value); setOpen(''); }} className="min-h-[32px] bg-transparent text-[13px] text-[#666666]">
          {months().map((m) => <option key={m} value={m}>{monthOf(m)} {m.slice(0, 4)}</option>)}
        </select>}>
        <Row title="You keep after fees" right={cash(data.kept, cur)} />
        {data.lines.map((l) => l.items.length === 0 ? <Row key={l.id} title={l.label} right={cash(0, cur)} /> :
        <Row key={l.id} title={l.label} right={cash(l.total, cur)} onClick={() => { setOpen(open === l.id ? '' : l.id); setAsking(null); }} expanded={open === l.id}>
              {open === l.id &&
          <div className="flex flex-col gap-2.5">
                  {l.items.map((it, i) =>
            <div key={it.id ?? `i${i}`}>
                      <div className="flex gap-3 items-baseline text-[13px] leading-[18px] text-[#666666]">
                        <span className="flex-1 min-w-0">{it.what}{!propertyId && `, ${it.property}`}{it.date && `, ${shortDate(it.date)}`}</span>
                        <span className="tabular-nums whitespace-nowrap">{cash(it.amount, cur)}</span>
                      </div>
                      {it.id != null && (asking === it.id ?
              <Confirm title="Remove this cost?" text="It no longer counts in this month." action="Remove" busy={busy} onYes={() => act(`/api/money/costs/${it.id}`, 'DELETE', undefined, 'Removed.')} onNo={() => setAsking(null)} /> :
              <button type="button" onClick={() => setAsking(it.id!)} className="min-h-[32px] text-[13px] underline text-[#666666]">Remove</button>)}
                    </div>
            )}
                  {l.id === 'cleaning' && <p className={NOTE}>Every cleaning this month that has a cleaner, at the cleaner’s rate, also when it was not ticked off in the app.</p>}
                </div>
          }
            </Row>
        )}
        <Row title={<b className="font-semibold">Really left</b>} right={cash(data.left, cur)} />
      </Group>

      <div className="flex flex-wrap gap-2 -mt-2 mb-[22px]">
        <button type="button" aria-expanded={form === 'cost'} onClick={() => show('cost')} className={BTN_MAIN}>Add a cost</button>
        <button type="button" aria-expanded={form === 'monthly'} onClick={() => show('monthly')} className={BTN}>Monthly costs</button>
      </div>
      <Said error={error} done={done} />
      {form === 'cost' && <CostForm houses={houses} start={start} busy={busy} month={month} onClose={() => setForm('')}
      onSave={async (b) => { if (await act('/api/money/costs', 'POST', b, 'Added.')) { setForm(''); if (b.date.slice(0, 7) !== month) setMonth(b.date.slice(0, 7)); } }} />}
      {form === 'monthly' && <div id="monthly-costs" className="scroll-mt-4"><Monthly rows={data.monthly} cur={cur} houses={houses} start={start} busy={busy}
      onSave={(b) => act('/api/money/costs/monthly', 'PUT', b, 'Saved.')} onRemove={(id) => act(`/api/money/costs/monthly/${id}`, 'DELETE', undefined, 'Removed.')} /></div>}

      {money.data && <div id="rules" className="scroll-mt-4"><Rules rules={money.data.rules} canChange={isAdmin} onSaved={money.load} /></div>}
    </div>);

}

const HouseField = ({ houses, value, onChange }: { houses: House[]; value: number; onChange: (id: number) => void }) =>
<Field label="House"><select value={value} onChange={(e) => onChange(Number(e.target.value))} className={INPUT}>{houses.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></Field>;

function CostForm({ houses, start, month, busy, onSave, onClose }: {
  houses: House[]; start: number; month: string; busy: boolean; onClose: () => void;
  onSave: (b: { property_id: number; kind: string; amount: number; date: string; note: string }) => void;
}) {
  const [house, setHouse] = useState(start);
  const [kind, setKind] = useState('Supplies');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(month === today().slice(0, 7) ? today() : `${month}-01`);
  const [note, setNote] = useState('');
  return (
    <Group title="New cost">
      <div className="px-4 py-3.5 flex flex-col gap-3">
        <HouseField houses={houses} value={house} onChange={setHouse} />
        <Field label="What for"><select value={kind} onChange={(e) => setKind(e.target.value)} className={INPUT}>{KINDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
        {kind === 'Cleaning' && <p className={NOTE}>Cleanings with a cleaner in the app already count. Add only what comes on top.</p>}
        <div className="flex gap-2.5">
          <Field label="Amount"><Amount value={amount} onChange={setAmount} /></Field>
          <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} /></Field>
        </div>
        <Field label="Note"><input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} className={INPUT} /></Field>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !Number(amount) || !date} onClick={() => onSave({ property_id: house, kind, amount: Number(amount), date, note })} className={BTN_MAIN}>{busy ? 'One moment…' : 'Save'}</button>
          <button type="button" onClick={onClose} className={BTN}>Cancel</button>
        </div>
      </div>
    </Group>);

}

function Monthly({ rows, cur, houses, start, busy, onSave, onRemove }: {
  rows: Costs['monthly']; cur: string; houses: House[]; start: number; busy: boolean;
  onSave: (b: { property_id: number; name: string; amount: number }) => Promise<boolean>; onRemove: (id: number) => void;
}) {
  const [house, setHouse] = useState(start);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [asking, setAsking] = useState<number | null>(null);
  const save = async () => { if (await onSave({ property_id: house, name, amount: Number(amount) })) { setName(''); setAmount(''); } };
  return (
    <Group title="Monthly costs" note="They count in every month, also earlier ones. To change an amount, save the same name again.">
      {rows.map((r) =>
      <Row key={r.id} title={r.name} lines={[`${r.property}, ${cash(r.amount, cur)} a month`]} right={asking === r.id ? undefined : <button type="button" onClick={() => setAsking(r.id)} className={BTN}>Remove</button>}>
          {asking === r.id && <Confirm title={`Remove ${r.name}?`} text="It no longer counts in any month, also not in earlier ones." action="Remove" busy={busy} onYes={() => { onRemove(r.id); setAsking(null); }} onNo={() => setAsking(null)} />}
        </Row>
      )}
      <div className="px-4 py-3.5 flex flex-col gap-3">
        <HouseField houses={houses} value={house} onChange={setHouse} />
        <div className="flex gap-2.5">
          <Field label="What for"><input value={name} maxLength={40} placeholder="Internet" onChange={(e) => setName(e.target.value)} className={INPUT} /></Field>
          <Field label="Amount a month"><Amount value={amount} onChange={setAmount} /></Field>
        </div>
        <div><button type="button" disabled={busy || !name.trim() || !Number(amount)} onClick={save} className={BTN}>{busy ? 'One moment…' : 'Save monthly cost'}</button></div>
      </div>
    </Group>);

}

function Rules({ rules, canChange, onSaved }: { rules: Overview['rules']; canChange: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState<Channel | null>(null);
  const [draft, setDraft] = useState<Rule>({ from: 'check_in', days: 1 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (c: Channel) => {
    setBusy(true); setError('');
    const r = await send('/api/money/rules', 'PUT', { [c]: draft });
    setBusy(false);
    if (r.error) return setError(r.error);
    setOpen(null); onSaved();
  };
  return (
    <Group title="When channels pay">
      {(['Airbnb', 'Booking.com', 'VRBO'] as Channel[]).map((c) =>
      <Row key={c} title={channelName(c)} lines={[ruleText(rules[c])]}
      right={canChange ? <button type="button" aria-expanded={open === c} onClick={() => { setOpen(open === c ? null : c); setDraft(rules[c]); setError(''); }} className={BTN}>{open === c ? 'Close' : 'Change'}</button> : undefined}>
          {open === c &&
        <div className="flex flex-col gap-3">
              <div className="flex gap-2.5">
                <Field label="Days after"><Amount value={draft.days} onChange={(v) => setDraft({ ...draft, days: Number(v) })} /></Field>
                <Field label="Counted from"><select value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value as Rule['from'] })} className={INPUT}><option value="check_in">Check-in</option><option value="check_out">Check-out</option></select></Field>
              </div>
              {error && <p role="alert" className="text-[13px] text-[#991B1B]">{error}</p>}
              <div><button type="button" disabled={busy} onClick={() => save(c)} className={BTN_MAIN}>{busy ? 'One moment…' : 'Save'}</button></div>
            </div>
        }
        </Row>
      )}
    </Group>);

}

import React, { useState } from 'react';
import { useLoad } from '../data/direct';
import { Booking, bookings, dateKey } from '../data/properties';
import { dayName } from './CleanersPage';
import { Icon, IconName } from './Icon';
import { Group } from './MenuList';
import { Amount, BTN, BTN_MAIN, Chips, Field, INPUT, NOTE, PAGE, Row, Said, cash, date, send } from './PricingParts';

/**
 * To do: what is broken, what somebody noted, and what to buy.
 *
 * Faults and notes are kept in one table and supplies in another, but
 * whoever reads this asks one question: what is still open. Nothing
 * written down disappears: what is dealt with moves to Done.
 */

type Kind = 'broken' | 'note' | 'supply';
type House = { id: number; name: string };

interface Issue {
  id: number; property_id: number; property_name: string; title: string; description: string | null; category: string; status: string;
  reported_date: string; resolved_date: string | null; cost: number | null; assigned_to: string | null; reported_by: string | null; due_date: string | null;
}
interface Supply {
  id: number; property_id: number; property: string; item_name: string; quantity: number; unit: string | null; notes: string | null; status: string;
  created_at: string; purchased_at: string | null; added_by_name: string | null;
}
interface Item {
  key: string; id: number; kind: Kind; open: boolean; title: string; detail: string; house: string; houseId: number;
  by: string; since: string; doneOn: string; who: string; due: string; cost: number;
}

const FIRST_DONE = 5;
const day = (v: string | null) => String(v || '').slice(0, 10);
const LOOK: Record<Kind, { icon: IconName; tint: string; settle: string; done: string }> = {
  broken: { icon: 'wrench', tint: 'bg-[#FAEEDA] text-[#7A470A]', settle: 'Mark as fixed', done: 'fixed' },
  note: { icon: 'msg', tint: 'bg-[#F0F0F0] text-[#5A5A5A]', settle: 'Mark as read', done: 'read' },
  supply: { icon: 'cart', tint: 'bg-[#E6F1FB] text-[#14518A]', settle: 'Mark as bought', done: 'bought' },
};
const Mark = ({ item }: { item: Item }) =>
<span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${item.open ? LOOK[item.kind].tint : 'bg-[#EAF4F0] text-[#0B5C47]'}`}><Icon name={item.open ? LOOK[item.kind].icon : 'check'} size={17} /></span>;

const fromIssue = (i: Issue): Item => ({
  key: `i${i.id}`, id: i.id, kind: i.category === 'Note from cleaner' ? 'note' : 'broken', open: i.status !== 'resolved',
  title: i.title.trim(), detail: (i.description || '').trim(), house: i.property_name, houseId: i.property_id, by: (i.reported_by || '').trim(),
  since: day(i.reported_date), doneOn: day(i.resolved_date), who: i.assigned_to || '', due: day(i.due_date), cost: Number(i.cost) || 0,
});
const fromSupply = (s: Supply): Item => ({
  key: `s${s.id}`, id: s.id, kind: 'supply', open: s.status !== 'purchased', title: s.item_name.trim(),
  detail: [Number(s.quantity) > 1 ? `${Number(s.quantity)} ${s.unit || ''}`.trim() : '', s.notes].filter(Boolean).join(', '),
  house: s.property, houseId: s.property_id, by: (s.added_by_name || '').trim(), since: day(s.created_at), doneOn: day(s.purchased_at), who: '', due: '', cost: 0,
});

/** The next guest to arrive at a house: the reason to have it fixed by then. */
function nextGuest(houseId: number): Booking | undefined {
  const now = dateKey(new Date());
  return bookings.filter((b) => b.propId === houseId && b.type !== 'blocked' && dateKey(b.checkIn) >= now).
  sort((a, b) => +a.checkIn - +b.checkIn)[0];
}

export function TodoPage({ propertyId = 0, houses }: {
  /** The house picked at the top. 0 is every house. */
  propertyId?: number;
  houses: (House & { checkInTime: string })[];
}) {
  const issues = useLoad<Issue[]>('/api/maintenance');
  const supplies = useLoad<Supply[]>('/api/supplies');
  const [kind, setKind] = useState<Kind | 'all'>('all');
  // undefined until something is tapped: a single open fault starts open.
  const [picked, setPicked] = useState<string | undefined>();
  const [limit, setLimit] = useState(FIRST_DONE);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const load = () => { issues.load(); supplies.load(); };

  if (issues.failed || supplies.failed) return <div className={`${PAGE} flex items-center gap-3`}><p className={`${NOTE} flex-1`}>Could not read the list just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  if (!issues.data || !supplies.data) return <div className={PAGE}><p role="status" className={NOTE}>Reading the list…</p></div>;

  const mine = [...issues.data.map(fromIssue), ...supplies.data.map(fromSupply)].filter((r) => !propertyId || r.houseId === propertyId);
  const inKind = mine.filter((r) => kind === 'all' || r.kind === kind);
  // Broken things first, then the newest.
  const open = inKind.filter((r) => r.open).sort((a, b) => Number(b.kind === 'broken') - Number(a.kind === 'broken') || b.since.localeCompare(a.since));
  const past = inKind.filter((r) => !r.open).sort((a, b) => (b.doneOn || b.since).localeCompare(a.doneOn || a.since));
  const faults = open.filter((r) => r.kind === 'broken');
  const shownOpen = picked === undefined && faults.length === 1 ? faults[0].key : picked;

  const act = async (key: string, said: string, url: string, method: string, body?: unknown) => {
    setBusy(key); setError(''); setDone('');
    const r = await send(url, method, body);
    setBusy('');
    if (r.error) { setError(r.error); return false; }
    setDone(said);
    load();
    return true;
  };
  const settle = (r: Item) => act(r.key, `${r.title}: ${LOOK[r.kind].done}.${r.kind === 'broken' ? ' Tap it under Done to add what it cost.' : ''}`,
  r.kind === 'supply' ? `/api/supplies/${r.id}/purchased` : `/api/maintenance/${r.id}/resolve`, 'PATCH');
  const change = (r: Item, said: string, body: unknown) => act(r.key, said, `/api/maintenance/${r.id}`, 'PUT', body);

  const share = async () => {
    const text = [
    [{ all: 'To do', broken: 'Broken', note: 'Notes', supply: 'Supplies' }[kind], propertyId && houses.find((h) => h.id === propertyId)?.name].filter(Boolean).join(', '),
    ...open.map((r) => [`• ${r.title}`, !propertyId && r.house ? ` (${r.house})` : '', r.detail && `: ${r.detail}`, plan(r) && `. ${plan(r)}`].join(''))].join('\n');
    setError(''); setDone('');
    if (navigator.share) {
      // Closing the share sheet is a choice, not a reason to copy instead.
      try { await navigator.share({ text }); return; } catch (e: any) { if (e?.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(text); setDone('List copied. Paste it into a message.'); } catch { setError('Could not copy the list.'); }
  };

  return (
    <div className={PAGE}>
      <Chips
        label="What to show" className="-mt-1.5 mb-[22px]" value={kind} onChange={(k) => { setKind(k); setLimit(FIRST_DONE); }}
        options={[['all', `All (${mine.filter((r) => r.open).length})`], ['broken', 'Broken'], ['note', 'Notes'], ['supply', 'Supplies']]} />
      <Said error={error} done={done} />

      <Group title="Open">
        {open.length === 0 && <p className={`${NOTE} px-4 py-3`}>Nothing open.</p>}
        {open.map((r) => {
          const guest = r.kind === 'broken' ? nextGuest(r.houseId) : undefined;
          const at = houses.find((h) => h.id === r.houseId)?.checkInTime;
          const fault = r.kind === 'broken';
          const isOpen = shownOpen === r.key;
          return (
            <Row
              key={r.key} icon={<Mark item={r} />} title={r.title} expanded={isOpen}
              onClick={fault ? () => { setPicked(isOpen ? '' : r.key); setError(''); setDone(''); } : undefined}
              lines={[
              `${[r.house, r.since && `${r.kind === 'supply' ? 'asked' : 'reported'} ${date(r.since)}`].filter(Boolean).join(', ')}${r.by ? ` by ${r.by}` : ''}`,
              r.detail && <span className="whitespace-pre-line">{r.detail}</span>,
              plan(r),
              guest && <span className="text-[#8A4B08]">{guest.name.split(' ')[0]} arrives {dayName(dateKey(guest.checkIn)).replace(/^To/, 'to')}{at ? ` at ${at}` : ''}</span>,
              !fault && <button type="button" disabled={busy === r.key} onClick={() => settle(r)} className={`${BTN} mt-2`}>{busy === r.key ? 'One moment…' : LOOK[r.kind].settle}</button>]}>
              {fault && isOpen &&
              <Plan item={r} busy={busy === r.key} onSettle={() => settle(r)} onSave={(who, due) => change(r, 'Plan saved.', { assigned_to: who, due_date: due })} />}
            </Row>);

        })}
      </Group>

      {past.length > 0 &&
      <Group title="Done">
          {past.slice(0, limit).map((r) => {
          const lines = [`${r.house}${r.doneOn ? `, done ${date(r.doneOn)}` : ''}`, r.cost > 0 && `Cost ${cash(r.cost)}`];
          return r.kind === 'supply' ?
          <Row key={r.key} icon={<Mark item={r} />} title={r.title} lines={lines} /> :
          <Row key={r.key} icon={<Mark item={r} />} title={r.title} lines={lines} expanded={picked === r.key} onClick={() => setPicked(picked === r.key ? '' : r.key)}>
                {picked === r.key &&
            <Past item={r} busy={busy === r.key} onCost={(cost) => change(r, 'Saved. It counts in Costs.', { cost })}
            onReopen={() => change(r, `${r.title} is open again.`, { status: 'open', resolved_date: '' })} />}
              </Row>;
        })}
          {past.length > limit &&
        <button type="button" onClick={() => setLimit(limit + 20)} className="w-full min-h-[44px] text-[14px] font-semibold text-[#222222] hover:bg-[#FAFAFA]">Show more</button>}
        </Group>
      }

      <div className="flex gap-2 -mt-1.5 mb-[22px]">
        <button type="button" aria-expanded={adding} onClick={() => setAdding(!adding)} className={BTN}>Add something</button>
        {open.length > 0 && <button type="button" onClick={share} className={BTN}>Share list</button>}
      </div>
      {adding &&
      <Add houses={houses} start={propertyId || (houses.length === 1 ? houses[0].id : 0)} kind={kind === 'all' ? 'supply' : kind} busy={busy === 'add'} onClose={() => setAdding(false)}
      onSave={async (url, body) => { if (await act('add', 'Added.', url, 'POST', body)) setAdding(false); }} />}
    </div>);

}

/** "Thabo fixes it, by Fri 25 Dec" */
function plan(r: Item) {
  const by = r.due ? `by ${dayName(r.due).replace(/^To/, 'to')}` : '';
  return r.who ? `${r.who} fixes it${by && `, ${by}`}` : by && `To be fixed ${by}`;
}

function Plan({ item, busy, onSave, onSettle }: { item: Item; busy: boolean; onSave: (who: string, due: string) => void; onSettle: () => void }) {
  const [who, setWho] = useState(item.who);
  const [due, setDue] = useState(item.due);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2.5">
        <Field label="Who fixes it"><input value={who} maxLength={120} onChange={(e) => setWho(e.target.value)} className={INPUT} /></Field>
        <Field label="By when"><input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={INPUT} /></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => onSave(who.trim(), due)} className={BTN_MAIN}>{busy ? 'One moment…' : 'Save plan'}</button>
        <button type="button" disabled={busy} onClick={onSettle} className={BTN}>Mark as fixed</button>
      </div>
    </div>);

}

function Past({ item, busy, onCost, onReopen }: { item: Item; busy: boolean; onCost: (cost: number) => void; onReopen: () => void }) {
  const [cost, setCost] = useState(item.cost ? String(Math.round(item.cost)) : '');
  return (
    <div className="flex flex-col gap-3">
      {item.detail && <p className={`${NOTE} whitespace-pre-line`}>{item.detail}</p>}
      {item.kind === 'broken' && <Field label="What it cost (R). Leave it empty if you already added it in Costs"><Amount value={cost} onChange={setCost} /></Field>}
      <div className="flex flex-wrap gap-2">
        {item.kind === 'broken' && <button type="button" disabled={busy} onClick={() => onCost(Number(cost) || 0)} className={BTN_MAIN}>{busy ? 'One moment…' : 'Save cost'}</button>}
        <button type="button" disabled={busy} onClick={onReopen} className={BTN}>Open again</button>
      </div>
    </div>);

}

function Add({ houses, start, kind: first, busy, onSave, onClose }: {
  houses: House[]; start: number; kind: Kind; busy: boolean; onSave: (url: string, body: unknown) => void; onClose: () => void;
}) {
  const [kind, setKind] = useState<Kind>(first);
  const [house, setHouse] = useState(start);
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const save = () => onSave(...(kind === 'supply' ?
  ['/api/supplies', { property_id: house, item_name: title, notes: detail }] :
  // The categories the cleaners' app writes, so both read alike.
  ['/api/maintenance', { property_id: house, title: title.trim(), description: detail, category: kind === 'note' ? 'Note from cleaner' : 'Reported by cleaner', priority: kind === 'note' ? 'low' : 'medium' }]) as [string, unknown]);
  const area = `${INPUT} py-2.5 resize-none`;
  return (
    <Group title="Add something">
      <div className="p-4 flex flex-col gap-3">
        <Chips label="What is it" value={kind} onChange={setKind} options={[['supply', 'Supplies'], ['broken', 'Broken'], ['note', 'Note']]} />
        <Field label="House">
          <select value={house || ''} onChange={(e) => setHouse(Number(e.target.value))} className={INPUT}>
            <option value="">Choose a house</option>
            {houses.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
        </Field>
        <Field label={{ supply: 'What is needed, one per line', broken: 'What is broken', note: 'What to note' }[kind]}>
          {kind === 'supply' ?
          <textarea value={title} onChange={(e) => setTitle(e.target.value)} className={area} style={{ height: 88 }} /> :
          <input value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} />}
        </Field>
        <Field label="Anything else, if needed"><textarea value={detail} onChange={(e) => setDetail(e.target.value)} className={area} style={{ height: 66 }} /></Field>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !title.trim() || !house} onClick={save} className={BTN_MAIN}>{busy ? 'One moment…' : 'Add'}</button>
          <button type="button" onClick={onClose} className={BTN}>Cancel</button>
        </div>
      </div>
    </Group>);

}

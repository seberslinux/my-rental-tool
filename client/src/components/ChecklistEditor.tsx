import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { BTN, Chips, Field, INPUT, NOTE, send } from './PricingParts';

/**
 * What a cleaner counts at a property, and how many there should be.
 *
 * The API for this existed in full — GET, POST, PUT, DELETE, scoped to
 * the properties you can see — and nothing in the app had ever called it.
 * So every property's list was empty, every cleaner who opened their
 * checklist read "no checklist has been set up", and the inventory
 * feature was unreachable from the only side that could fill it in.
 *
 * The expected quantity is the point of the whole thing. Without it a
 * count is a tick; with it, six towels going out and four coming back is
 * a number somebody can act on.
 */

interface Item {
  id: number;
  item_name: string;
  category: string;
  expected_quantity: number;
  sort_order: number;
}

const CATEGORIES = ['Linen', 'Kitchen', 'Bathroom', 'Cleaning', 'General'];

/** The list itself, for a house or for the extras of one stay. */
export function Checklist({ propertyId, bookingId }: { propertyId: number; bookingId?: number }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Linen');
  const [qty, setQty] = useState('1');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await fetch(`/api/inventory/${propertyId}${bookingId ? `?booking_id=${bookingId}` : ''}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error();
      setItems(await res.json());
    } catch { setError('Could not read the list just now.'); }
  };
  useEffect(() => { load(); }, [propertyId, bookingId]);

  // The list shows the change at once; a refusal puts the saved one back.
  const change = async (next: Item[], url: string, method: string, body?: unknown) => {
    setItems(next); setError('');
    const r = await send(url, method, body);
    if (r.error) { await load(); setError(r.error); }
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    // Its own form: adding must not submit the page around it.
    e.stopPropagation();
    if (!name.trim()) return;
    setBusy(true); setError('');
    const r = await send(`/api/inventory/${propertyId}`, 'POST', {
      item_name: name.trim(), category, expected_quantity: Math.max(1, Number(qty) || 1),
      sort_order: items?.length || 0, booking_id: bookingId || null,
    });
    setBusy(false);
    if (r.error) return setError(r.error);
    setName(''); setQty('1');
    load();
  };

  const grouped = (items || []).reduce<Record<string, Item[]>>((acc, i) => {
    (acc[i.category] = acc[i.category] || []).push(i);
    return acc;
  }, {});
  const round = 'w-11 h-11 rounded-full border border-[#D5D5D5] bg-white text-[18px] leading-none text-[#222222] disabled:opacity-40';

  return (
    <div>
      <p className={`${NOTE} mb-3`}>
        {bookingId ?
        'Counted on this stay\u2019s clean only, on top of the house\u2019s usual list.' :
        'What the cleaner counts before they can finish. Leave it empty and they are not asked.'}
      </p>
      {error && <p role="alert" className="mb-3 text-[13px] text-[#991B1B]">{error}</p>}
      {!items && !error && <p role="status" className={NOTE}>Reading…</p>}
      {items && items.length === 0 && <p className={`${NOTE} mb-3`}>{bookingId ? 'Nothing extra for this stay.' : 'Nothing on the list yet.'}</p>}

      {Object.entries(grouped).map(([cat, list]) =>
      <div key={cat} className="mb-3">
          <p className="text-[13px] font-semibold text-[#222222]">{cat}</p>
          {list.map((i) => {
          const to = (n: number) => change(items!.map((x) => x.id === i.id ? { ...x, expected_quantity: n } : x), `/api/inventory/items/${i.id}`, 'PUT', { ...i, expected_quantity: n });
          return (
            <div key={i.id} className="flex items-center gap-1.5 py-1.5 border-b border-[#F0F0F0] last:border-0">
                <span className="flex-1 min-w-0">
                  <span className="block text-[15px] leading-[21px] text-[#222222]">{i.item_name}</span>
                  <button type="button" aria-label={`Remove ${i.item_name}`} onClick={() => change(items!.filter((x) => x.id !== i.id), `/api/inventory/items/${i.id}`, 'DELETE')} className="min-h-[32px] pr-3 text-[13px] underline text-[#666666]">Remove</button>
                </span>
                <button type="button" disabled={i.expected_quantity <= 1} onClick={() => to(i.expected_quantity - 1)} aria-label={`One fewer ${i.item_name}`} className={round}>−</button>
                <span className="w-7 text-center text-[15px] font-semibold tabular-nums">{i.expected_quantity}</span>
                <button type="button" onClick={() => to(i.expected_quantity + 1)} aria-label={`One more ${i.item_name}`} className={round}>+</button>
              </div>);

        })}
        </div>
      )}

      <form onSubmit={add} className="flex flex-col gap-3 pt-1">
        <div className="flex gap-2.5">
          <Field label="Add an item"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Bath towels" className={INPUT} /></Field>
          <div className="w-[84px] shrink-0"><Field label="How many"><input type="number" inputMode="numeric" min={1} value={qty} onChange={(e) => setQty(e.target.value)} className={INPUT} /></Field></div>
        </div>
        <Chips label="Kind of item" options={CATEGORIES.map((c) => [c, c] as [string, string])} value={category} onChange={setCategory} />
        <div><button disabled={busy || !name.trim()} className={BTN}>{busy ? 'Adding…' : 'Add item'}</button></div>
      </form>
    </div>);

}

/** The extras of one stay, in a sheet over the guest's page. */
export function ChecklistEditor({ propertyId, propertyName, onClose, bookingId, guestName }: {
  propertyId: number; propertyName: string; onClose: () => void;
  /**
   * The property's list is right for towels and coffee pods. It is wrong
   * for "the cot is out for this family" — true of one booking and
   * nonsense on every other.
   */
  bookingId?: number; guestName?: string;
}) {
  return (
    <>
      <div className="fixed inset-0 bg-black/30 z-[60]" onClick={onClose} />
      <div className="fixed inset-x-0 bottom-0 z-[70] bg-white rounded-t-[16px] shadow-2xl p-5 pb-8
                      max-h-[85vh] overflow-y-auto
                      sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2
                      sm:w-[460px] sm:rounded-2xl sm:pb-5 sm:max-h-[80vh]">
        <div className="flex justify-between items-start mb-1">
          <div>
            <p className="text-[18px] font-semibold">{bookingId ? 'Just for this stay' : 'Checklist'}</p>
            <p className="text-[13px] text-[#666666]">{bookingId ? `${guestName || 'This booking'}, ${propertyName}` : propertyName}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-11 h-11 -mr-2 -mt-2 flex items-center justify-center">
            <X className="w-5 h-5 text-[#666666]" />
          </button>
        </div>
        <Checklist propertyId={propertyId} bookingId={bookingId} />
      </div>
    </>);

}

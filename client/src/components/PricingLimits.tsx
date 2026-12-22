import React, { useState } from 'react';
import { AutoData, AutoSettings, hasLowest } from './autoPricing';
import { Group } from './MenuList';
import { Amount, BTN_MAIN, Field, INPUT, MONTHS, PAGE, Said, cash, send } from './PricingParts';

/** What automatic pricing may never do. Saving does not switch it on. */
export function PricingLimits({ propertyId, data, onSaved }: { propertyId: number; data: AutoData; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState<AutoSettings>(data.settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const change = (next: Partial<AutoSettings>) => { setForm({ ...form, ...next }); setDone(''); setError(''); };
  const num = (v: string) => (v === '' ? null : Number(v));
  const setMonth = (m: number, v: string) => {
    const floors = { ...form.floors };
    if (v === '') delete floors[m]; else floors[m] = Number(v);
    change({ floors });
  };
  const own = MONTHS.filter((_, i) => form.floors[i + 1]);
  const listed = own.length > 1 ? `${own.slice(0, -1).join(', ')} and ${own[own.length - 1]} have their own price` : own.length ? `${own[0]} has its own price` : '';

  const save = async () => {
    if (form.mode !== 'off' && !hasLowest(form)) return setError('Set a lowest price for the other months: automatic pricing is on.');
    setBusy(true); setError('');
    const r = await send(`/api/properties/${propertyId}/auto-pricing`, 'PUT', form);
    if (!r.error) await onSaved();
    setBusy(false);
    if (r.error) return setError(r.error);
    setDone(form.mode === 'off' ? 'Saved. Automatic pricing is still off.' : 'Saved. Used from the next morning run.');
  };

  return (
    <form className={PAGE} onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Group title="Limits">
        <div className="p-4 grid grid-cols-2 gap-x-2.5 gap-y-3 items-end">
          <Field label="Lowest price, other months">
            <Amount placeholder="Not set" value={form.floor} onChange={(v) => change({ floor: num(v) })} />
          </Field>
          <Field label="Highest price">
            <Amount placeholder="No limit" value={form.ceiling} onChange={(v) => change({ ceiling: num(v) })} />
          </Field>
          <Field label="Biggest change a day" unit="%">
            <input type="number" inputMode="numeric" min={1} max={50} required value={form.max_step ?? ''} onChange={(e) => change({ max_step: num(e.target.value) as number })} className={INPUT} />
          </Field>
          <Field label="Days ahead">
            <input type="number" inputMode="numeric" min={14} max={180} required value={form.horizon ?? ''} onChange={(e) => change({ horizon: num(e.target.value) as number })} className={INPUT} />
          </Field>
        </div>
      </Group>
      <Group title="Lowest price by month"
      note={form.floor ? `${listed ? `${listed}. ` : ''}${own.length === 12 ? '' : `The ${own.length ? 'other ' : ''}months use ${cash(form.floor, data.currency)}.`}` : listed ? `${listed}.` : undefined}>
        <div className="p-4 grid grid-cols-3 gap-x-2.5 gap-y-3">
          {MONTHS.map((m, i) =>
          <Field key={m} label={m}>
              <Amount placeholder={form.floor ? form.floor.toLocaleString('en-US') : 'Not set'} value={form.floors[i + 1]} onChange={(v) => setMonth(i + 1, v)} />
            </Field>
          )}
        </div>
      </Group>
      <Said error={error} done={done} />
      <button disabled={busy} className={BTN_MAIN}>{busy ? 'Saving…' : 'Save'}</button>
    </form>);

}

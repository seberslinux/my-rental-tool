import React, { useEffect, useRef, useState } from 'react';
import { apiGet, Unauthorized } from '../data/session';
import { Group } from './MenuList';
import { Amount, BTN, BTN_MAIN, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, Toggle, cash, count, date, send } from './PricingParts';

/**
 * What each kind of night is worth, and the rules that move it.
 *
 * Nothing is stored until Save, and nothing reaches Smoobu until the list
 * of old and new prices has been seen and approved. That list belongs to
 * exactly what was on the screen when it was asked for, so any change
 * after it takes the list away again.
 */

interface Param { key: string; label: string; type: 'int' | 'percent' | 'money' | 'bool'; unit?: string; default: number | boolean; min: number; max: number }
interface Rule { key: string; label: string; blurb: string; params: Param[] }
type Config = Record<string, { enabled: boolean; params: Record<string, any> }>;
type Plan = Record<string, { price: string; min_stay: string }>;
interface PreviewRow {
  date: string; label: string; new_price: number; current_price: number | null; new_min_stay: number | null; changes: boolean;
  trail: { label: string; price?: number; change?: number; why: string }[];
  views: { channels: Record<string, { net: number }> };
}
interface Preview {
  occupancy: number | null; totals: { current: number; strategies: number };
  channels: { key: string; label: string; markup: number }[]; rows: PreviewRow[];
}

/** Most ordinary first; a night takes the most special one that fits. */
const KINDS: [string, string, string][] = [
  ['weekday', 'Weekday', 'Everything else'],
  ['weekend', 'Weekend', 'Friday and Saturday'],
  ['school_holiday', 'School holidays', 'Where your guests come from'],
  ['public_holiday', 'Public holiday', 'In the middle of the week'],
  ['long_weekend', 'Long weekend', 'Three or four nights'],
];
const ORDER = ['lead_time', 'floor', 'orphan_gap', 'pace'];
const NAMES: Record<string, string> = { orphan_gap: 'Gaps between bookings' };
const inWords = (r: Rule, p: Record<string, any>, currency: string) =>
  r.key === 'lead_time' ? `From ${count(p.start_days, 'day')} before, up to ${p.max_discount}% off` :
  r.key === 'floor' ? (p.min_price > 0 ? cash(p.min_price, currency) : 'No price set') :
  r.key === 'orphan_gap' ? `Up to ${count(p.max_gap, 'night')}, ${p.discount}% off${p.release_min_stay ? ', minimum stay dropped to fit' : ''}` :
  r.key === 'pace' ? `Moves prices up to ${p.max_adjust}% when bookings run ahead of or behind ${p.target}%` : r.blurb;

const localDay = (add = 0) => { const d = new Date(); d.setDate(d.getDate() + add); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function PriceRules({ propertyId, onChanged }: { propertyId: number; onChanged: () => Promise<void> }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [config, setConfig] = useState<Config>({});
  const [currency, setCurrency] = useState('ZAR');
  const [saved, setSaved] = useState('');
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [from, setFrom] = useState(localDay());
  const [to, setTo] = useState(localDay(90));
  const [view, setView] = useState('base');
  const [channels, setChannels] = useState<Preview['channels']>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<'' | 'save' | 'preview' | 'send'>('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  // Which preview is the current one: an answer to an older question is dropped.
  const asked = useRef(0);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [p, s, prop, fees] = await Promise.all([
          apiGet<{ plan: Record<string, any> }>(`/api/properties/${propertyId}/rate-plan`),
          apiGet<{ catalogue: Rule[]; config: Config }>(`/api/properties/${propertyId}/rate-strategies`),
          apiGet<any>(`/api/properties/${propertyId}`),
          apiGet<{ channels: { channel: string; label: string; smoobu_markup: number }[] }>(`/api/properties/${propertyId}/channel-fees`)]);
        if (!live) return;
        const next: Plan = {};
        for (const [k] of KINDS) next[k] = { price: p.plan[k] ? String(Math.round(p.plan[k].price)) : '', min_stay: p.plan[k]?.min_stay ? String(p.plan[k].min_stay) : '' };
        setPlan(next);
        setRules([...s.catalogue].sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key)));
        setConfig(s.config || {});
        setSaved(JSON.stringify([next, s.config || {}]));
        setCurrency(prop.currency || 'ZAR');
        setChannels(fees.channels.map((f) => ({ key: f.channel, label: f.label, markup: f.smoobu_markup })));
      } catch (e) {
        if (live && !(e instanceof Unauthorized)) setFailed(true);
      }
    })();
    return () => { live = false; };
  }, [propertyId]);

  if (failed) return <div className={PAGE}><p className={NOTE}>Could not load your price rules. Reload the page to try again.</p></div>;
  if (!plan) return <div className={PAGE}><p className={NOTE}>Loading…</p></div>;

  const dirty = JSON.stringify([plan, config]) !== saved;
  const stale = () => { asked.current++; setPreview(null); setAsking(false); setDone(''); setError(''); setBusy((b) => b === 'preview' ? '' : b); };
  const setNight = (k: string, f: 'price' | 'min_stay', v: string) => { setPlan({ ...plan, [k]: { ...plan[k], [f]: v } }); stale(); };
  const setRule = (k: string, next: { enabled?: boolean; params?: Record<string, any> }) => {
    const c = config[k] || { enabled: false, params: {} };
    setConfig({ ...config, [k]: { enabled: next.enabled ?? c.enabled, params: { ...c.params, ...next.params } } });
    stale();
  };

  const store = async () => {
    const [a, b] = await Promise.all([
      send(`/api/properties/${propertyId}/rate-plan`, 'PUT', { plan }),
      send(`/api/properties/${propertyId}/rate-strategies`, 'PUT', { config })]);
    if (a.error || b.error) { setError(a.error || b.error || ''); return false; }
    setSaved(JSON.stringify([plan, config]));
    return true;
  };
  const save = async () => {
    setBusy('save'); setError(''); setDone('');
    const ok = await store();
    setBusy('');
    if (ok) setDone('Saved. Nothing was sent to Smoobu.');
  };
  const look = async () => {
    const mine = ++asked.current;
    setBusy('preview'); setError(''); setDone(''); setPreview(null);
    const r = await send(`/api/properties/${propertyId}/rate-plan/preview`, 'POST', { from, to, strategies: config, plan });
    if (mine !== asked.current) return;
    setBusy('');
    if (r.error) setError(r.error); else setPreview(r as unknown as Preview);
  };
  const apply = async () => {
    setBusy('send'); setError('');
    // Stored first, so what Smoobu gets is what this page shows tomorrow.
    if (!(await store())) { setBusy(''); setAsking(false); return; }
    const r = await send(`/api/properties/${propertyId}/rate-plan/apply`, 'POST', { from, to });
    if (!r.error) await onChanged();
    setBusy(''); setAsking(false); setPreview(null);
    if (r.error) setError(r.error); else setDone(`Sent ${count(r.applied ?? changing.length, 'night')} to Smoobu.`);
  };

  const changing = preview ? preview.rows.filter((r) => r.changes) : [];
  const markup = channels.find((c) => c.key === view)?.markup || 0;
  const shown = (n: number | null) => cash(n == null ? null : n * (1 + markup / 100), currency);

  return (
    <div className={PAGE}>
      <Group title="What a night is worth" note="Tap a price to change it, or to set a minimum stay for those nights.">
        {KINDS.map(([k, name, text]) => {
          const p = plan[k];
          return (
            <Row key={k} title={name} lines={[text, p.min_stay && `Minimum ${count(Number(p.min_stay), 'night')}`]}
            right={p.price ? cash(Number(p.price), currency) : 'Left alone'}
            onClick={() => setEditing(editing === k ? null : k)} expanded={editing === k}>
              {editing === k &&
              <div className="flex gap-2.5">
                  <Field label="Price a night"><Amount autoFocus placeholder="Left alone" value={p.price} onChange={(v) => setNight(k, 'price', v)} /></Field>
                  <Field label="Minimum nights"><input type="number" inputMode="numeric" min={1} max={30} placeholder="As it is" value={p.min_stay} onChange={(e) => setNight(k, 'min_stay', e.target.value)} className={INPUT} /></Field>
                </div>
              }
            </Row>);

        })}
      </Group>

      <Group title="Rules">
        {rules.map((r) => {
          const c = config[r.key] || { enabled: false, params: {} };
          const val = (p: Param) => c.params[p.key] ?? p.default;
          const all = Object.fromEntries(r.params.map((p) => [p.key, val(p)]));
          const name = NAMES[r.key] || r.label;
          return (
            <div key={r.key}>
              <div className="flex items-start">
                <button type="button" aria-expanded={editing === r.key} onClick={() => setEditing(editing === r.key ? null : r.key)} className="flex-1 min-w-0 text-left pl-4 py-3 pr-3">
                  <span className="block text-[15px] leading-[21px] font-medium text-[#222222]">{name}</span>
                  <span className="block text-[13px] leading-[18px] text-[#666666] mt-0.5">{inWords(r, all, currency)}</span>
                </button>
                <span className="pr-4 pt-3"><Toggle on={c.enabled} label={name} onChange={() => setRule(r.key, { enabled: !c.enabled })} /></span>
              </div>
              {editing === r.key &&
              <div className="px-4 pb-3.5 grid grid-cols-2 gap-2.5 items-end">
                  <p className={`${NOTE} col-span-2`}>{r.blurb}</p>
                  {r.params.map((p) => p.type === 'bool' ?
                <div key={p.key} className="col-span-2 flex items-center gap-3 text-[13px] text-[#222222]"><span className="flex-1">{p.label}</span><Toggle on={Boolean(val(p))} label={p.label} onChange={() => setRule(r.key, { params: { [p.key]: !val(p) } })} /></div> :
                <Field key={p.key} label={p.type === 'money' ? 'Lowest price' : p.label} unit={p.type === 'percent' ? '%' : p.unit === 'days out' ? 'days' : p.unit}>
                      <input type="number" inputMode="numeric" min={p.min} max={p.max} value={String(val(p))} onChange={(e) => setRule(r.key, { params: { [p.key]: Number(e.target.value) } })} className={INPUT} />
                    </Field>
                )}
                </div>
              }
            </div>);

        })}
      </Group>
      {dirty && <button type="button" disabled={busy !== ''} onClick={save} className={`${BTN} -mt-2 mb-[22px]`}>{busy === 'save' ? 'Saving…' : 'Save without sending'}</button>}

      <Group title="Preview" note="Shows each night’s old and new price and why. Nothing goes to Smoobu until you approve it.">
        <div className="p-4 grid grid-cols-2 gap-2.5">
          <Field label="From"><input type="date" value={from} onChange={(e) => { setFrom(e.target.value); stale(); }} className={INPUT} /></Field>
          <Field label="To"><input type="date" min={from} value={to} onChange={(e) => { setTo(e.target.value); stale(); }} className={INPUT} /></Field>
          <div className="col-span-2">
            <Field label="Show">
              <select value={view} onChange={(e) => setView(e.target.value)} className={INPUT}>
                <option value="base">Your rate</option>
                {channels.map((c) => <option key={c.key} value={c.key}>What {c.label} guests pay{c.markup ? ` (+${c.markup}%)` : ''}</option>)}
              </select>
            </Field>
          </div>
          <button type="button" disabled={busy !== '' || !from || !to} onClick={look} className={`${BTN_MAIN} col-span-2`}>{busy === 'preview' ? 'Working it out…' : 'See what would change'}</button>
        </div>
      </Group>
      <Said error={error} done={done} />

      {preview &&
      <>
          <Group title={changing.length ? `${count(changing.length, 'night')} would change` : 'Nothing would change'}
        right={changing.length && view === 'base' ? `${cash(preview.totals.current, currency)} to ${cash(preview.totals.strategies, currency)}` : undefined}
        note={preview.occupancy != null ? `${Math.round(preview.occupancy * 100)}% of these dates is already booked. Booked nights are never changed.` : undefined}>
            {changing.length === 0 && <Row title="Those nights already have these prices" />}
            {changing.length > 0 &&
          <div className="max-h-[420px] overflow-y-auto divide-y divide-[#F0F0F0]">
                {changing.map((r) =>
            <Row key={r.date} title={date(r.date, true)} lines={[`${r.label}${r.new_min_stay ? `, minimum ${count(r.new_min_stay, 'night')}` : ''}`]}
            right={`${shown(r.current_price)} to ${shown(r.new_price)}`}
            onClick={() => setOpen(open === r.date ? null : r.date)} expanded={open === r.date}>
                    {open === r.date &&
              <div className="rounded-[8px] bg-[#F7F7F7] px-3 py-2 text-[13px] leading-[19px] text-[#666666]">
                        {r.trail.map((t, i) =>
                <p key={i} className="flex gap-2"><span className="flex-1"><b className="font-semibold text-[#222222]">{t.label}</b>{t.why ? `: ${t.why}` : ''}</span><span className="tabular-nums">{t.price != null ? cash(t.price, currency) : t.change != null ? `${t.change > 0 ? '+' : ''}${t.change}%` : ''}</span></p>
                )}
                        {view !== 'base' && r.views?.channels?.[view] && <p className="flex"><span className="flex-1">You keep</span><span className="tabular-nums">{cash(r.views.channels[view].net, currency)}</span></p>}
                      </div>
              }
                  </Row>
            )}
              </div>
          }
          </Group>
          {changing.length > 0 && !asking && <button type="button" onClick={() => setAsking(true)} className={BTN_MAIN}>Send {count(changing.length, 'night')} to Smoobu</button>}
          {asking &&
        <Confirm title={`Change ${count(changing.length, 'night')} in Smoobu?`} text="This saves the rules above and sends the new prices to Smoobu, which passes them on to Airbnb, Booking.com and Vrbo."
        action="Send to Smoobu" busy={busy === 'send'} onYes={apply} onNo={() => setAsking(false)} />
        }
        </>
      }
    </div>);

}

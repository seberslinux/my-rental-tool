import React, { useCallback, useEffect, useState } from 'react';
import { apiGet, Unauthorized } from '../data/session';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { Amount, BTN, BTN_MAIN, Field, Row, Said, cash, date, send } from './PricingParts';

/**
 * Whether guests can book: how far ahead the house is on sale, and whether
 * any price is outside the two you set.
 *
 * It shows the morning run's answer rather than asking Smoobu on every
 * visit; "Check now" is for when something was just changed. A house that
 * was never checked says so, and is never shown as fine. What a channel
 * pays out is in the table above it, as a figure and not as a warning.
 */

interface Finding { key: string; severity: 'red' | 'amber' | 'green'; title: string; detail: string; count: number; examples: string[]; dismiss_key?: string; dismissed?: boolean }
interface Result { property_id: number; property: string; horizon: { priced_to: string | null; days: number; target: number } | null; findings: Finding[] }

export function ChannelHealthCard({ propertyId }: { propertyId: number }) {
  const [result, setResult] = useState<Result | null>(null);
  const [ranAt, setRanAt] = useState<string | null>(null);
  const [limits, setLimits] = useState<{ floor: number; ceiling: number; currency: string } | null>(null);
  const [form, setForm] = useState<{ floor: string; ceiling: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const take = useCallback((d: { results?: Result[]; ran_at?: string | null }) => {
    setResult((d.results || []).find((r) => r.property_id === propertyId) || null);
    setRanAt(d.ran_at || null);
  }, [propertyId]);
  const readLimits = useCallback(async () => {
    const p = await apiGet<any>(`/api/properties/${propertyId}`);
    setLimits({ floor: Number(p.price_floor) || 0, ceiling: Number(p.price_ceiling) || 0, currency: p.currency || 'ZAR' });
  }, [propertyId]);
  useEffect(() => {
    const say = (e: unknown) => { if (!(e instanceof Unauthorized)) setError('Could not read the last check.'); };
    apiGet<any>('/api/health/channels').then(take).catch(say);
    readLimits().catch(say);
  }, [take, readLimits]);

  const check = async () => {
    setBusy(true); setError(''); setDone('');
    const r = await send('/api/health/channels/run', 'POST');
    setBusy(false);
    if (r.error) setError(r.error); else take(r as Parameters<typeof take>[0]);
  };
  const putAway = async (f: Finding) => {
    const r = await send('/api/dashboard/dismiss', 'POST', { key: f.dismiss_key, severity: f.severity });
    if (r.error) return setError(r.error);
    setResult((x) => x && { ...x, findings: x.findings.map((y) => y.dismiss_key === f.dismiss_key ? { ...y, dismissed: true } : y) });
  };
  const save = async () => {
    setBusy(true); setError('');
    const r = await send(`/api/properties/${propertyId}`, 'PUT', { price_floor: Number(form!.floor) || 0, price_ceiling: Number(form!.ceiling) || 0 });
    if (!r.error) await readLimits().catch(() => {});
    setBusy(false);
    if (r.error) return setError(r.error);
    setForm(null); setDone('Saved. Used from the next check.');
  };

  const problems = result ? result.findings.filter((f) => f.severity !== 'green' && !f.dismissed && !f.key.startsWith('markup_')) : [];
  const h = result?.horizon;
  const c = limits?.currency;
  return (
    <>
      <Said error={error} done={done} />
      <Group title="Can guests book your dates?" right={ranAt ? `Checked ${date(ranAt)}` : 'Checked every morning'}>
        <Row
          icon={<span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${problems.length ? 'bg-[#FAEEDA] text-[#7A470A]' : 'bg-[#F0F0F0] text-[#5A5A5A]'}`}><Icon name={problems.length ? 'bell' : 'check'} size={17} /></span>}
          title="Airbnb and Booking.com"
          lines={[!result ? 'Not checked yet' : h ? `On sale for the next ${h.days} days${h.days < h.target ? ` of ${h.target}` : ''}` : 'How far ahead is unknown', result && !problems.length && 'Nothing to fix']}>
          <div className="pl-11"><button type="button" disabled={busy} onClick={check} className={BTN}>{busy && !form ? 'Checking…' : 'Check now'}</button></div>
        </Row>
        {problems.map((f) =>
        <Row key={f.key} title={f.title} lines={[f.detail, f.examples.length > 0 && `${f.examples.join(', ')}${f.count > f.examples.length ? ` and ${f.count - f.examples.length} more` : ''}`]}>
            {f.dismiss_key && <button type="button" onClick={() => putAway(f)} className={BTN}>Hide</button>}
          </Row>
        )}
        {limits &&
        <Row title="Prices to check for" expanded={Boolean(form)}
        lines={[limits.floor || limits.ceiling ? [limits.floor && `below ${cash(limits.floor, c)}`, limits.ceiling && `above ${cash(limits.ceiling, c)}`].filter(Boolean).join(' or ').replace(/^./, (x) => x.toUpperCase()) : 'Not set, so prices are not checked']}
        onClick={() => setForm(form ? null : { floor: limits.floor ? String(Math.round(limits.floor)) : '', ceiling: limits.ceiling ? String(Math.round(limits.ceiling)) : '' })}>
            {form &&
          <form onSubmit={(e) => { e.preventDefault(); save(); }}>
                <div className="flex gap-2.5">
                  <Field label="Lower than"><Amount placeholder="Not set" value={form.floor} onChange={(v) => setForm({ ...form, floor: v })} /></Field>
                  <Field label="Higher than"><Amount placeholder="Not set" value={form.ceiling} onChange={(v) => setForm({ ...form, ceiling: v })} /></Field>
                </div>
                <button disabled={busy} className={`${BTN_MAIN} mt-3`}>Save</button>
              </form>
          }
          </Row>
        }
      </Group>
    </>);

}

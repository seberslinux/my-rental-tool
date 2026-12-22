import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Sparkles } from 'lucide-react';
import { apiGet, Unauthorized } from '../data/session';
import { CARD, HEADING } from './TodayPanel';

/**
 * How you are doing, and what is worth changing.
 *
 * The figures and the suggestions are worked out by the server. Claude
 * words the comparison once a day; until it has, the same facts are shown
 * in the server's own sentences, so this never waits for it.
 *
 * Nothing here changes anything by itself. "Allow 1 night" first lists
 * the nights, and Smoobu is only told once that list is confirmed.
 */

interface Gap {key: string;property_id: number;property: string;date: string;nights: number;min_stay: number;price: number;}
interface Suggestion {
  kind: 'short_stay' | 'price_down' | 'price_up';keys: string[];
  title: string;detail: string;property_id?: number;gaps?: Gap[];
}
interface Outlook {
  income: {change_pct: number;direction: 'up' | 'down' | 'same';} | null;
  suggestions: Suggestion[];
}
interface Summary {headline: string;text: string;at: string | null;by: 'claude' | 'rules';}

const nightLabel = (g: Gap) => {
  const d = new Date(`${g.date}T00:00:00`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
  return g.nights === 1 ? d : `${d}, ${g.nights} nights`;
};

async function post<T>(url: string, body: unknown): Promise<T & {error?: string;}> {
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { ...data, error: data.error || 'That did not work. Try again.' };
  } catch {
    return { error: 'Could not reach the server. Try again.' } as T & {error?: string;};
  }
}

export function HomeOutlook({ propertyId = 0, onNavigate, onOpenRates }: {
  propertyId?: number;
  onNavigate?: (tab: string) => void;
  onOpenRates?: (propertyId: number) => void;
}) {
  const [outlook, setOutlook] = useState<Outlook | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);
  const [done, setDone] = useState('');

  const load = useCallback(async (live: () => boolean = () => true) => {
    try {
      const d = await apiGet<{outlook: Outlook | null;summary: Summary | null;write?: boolean;}>(
        `/api/home/outlook${propertyId ? `?property_id=${propertyId}` : ''}`);
      if (!live()) return;
      setOutlook(d.outlook);
      setSummary(d.summary);
      setFailed(false);
      if (d.write) {
        // First visit of the day. If Claude cannot, what is shown stays.
        const w = await post<{summary?: Summary;}>('/api/home/outlook/summary', {});
        if (live() && w.summary) setSummary(w.summary);
      }
    } catch (e) {
      if (live() && !(e instanceof Unauthorized)) setFailed(true);
    }
  }, [propertyId]);

  useEffect(() => {
    let live = true;
    setDone('');
    load(() => live);
    return () => { live = false; };
  }, [load]);

  if (failed) {
    return (
      <section className="mb-6">
        <h2 className={HEADING}>How you are doing</h2>
        <div className={`${CARD} px-4 py-3 flex items-center gap-2`}>
          <span className="flex-1 text-[14px] text-[#717171]">Could not work this out just now.</span>
          <button onClick={() => load()} className="text-[13px] font-semibold text-[#D70466]">Try again</button>
        </div>
      </section>);
  }
  if (!outlook || !summary) return null;

  const { income, suggestions } = outlook;
  const n = suggestions.length;
  return (
    <>
      <section className="mb-6">
        <h2 className={HEADING}>How you are doing</h2>
        <div className={`${CARD} overflow-hidden`}>
          <div className="px-4 py-4">
            <p className="text-[18px] font-semibold text-[#222222] leading-snug">{summary.headline}</p>
            {summary.text.split(/\n\n+/).map((p) =>
            <p key={p} className="mt-2 text-[14px] text-[#222222] leading-relaxed">{p}</p>
            )}
            {summary.by === 'claude' &&
            <p className="mt-2 flex items-center gap-1.5 text-[12px] text-[#717171]"><Sparkles className="w-3 h-3" /> Claude, today</p>
            }
          </div>
          <button onClick={() => onNavigate && onNavigate('analytics')}
          className="w-full text-left px-4 py-3 border-t border-[#F0F0F0] flex items-center gap-3">
            <span className="flex-1 min-w-0">
              <span className="block text-[15px] font-medium text-[#222222]">See the numbers</span>
              {income &&
              <span className="block text-[13px] text-[#717171]">
                  {income.direction === 'same' ? 'Income so far this year is the same as last year' :
                `Income so far this year is ${income.change_pct}% ${income.direction} on last year`}
                </span>
              }
            </span>
            <ChevronRight className="w-4 h-4 text-[#B0B0B0] shrink-0" />
          </button>
        </div>
      </section>

      <section className="mb-6">
        <h2 className={HEADING}>Worth changing</h2>
        {done && <p role="status" className="mb-2 text-[13px] text-[#0F6E56]">{done}</p>}
        <div className={`${CARD} overflow-hidden`}>
          {n === 0 ?
          <p className="px-4 py-3 text-[14px] text-[#222222]">Nothing needs changing now.</p> :
          suggestions.map((s, i) =>
          <SuggestionRow key={s.keys.join()} s={s} first={i === 0} onOpenRates={onOpenRates} onDone={(text) => { setDone(text); load(); }} />
          )}
        </div>
      </section>
    </>);

}

function SuggestionRow({ s, first, onOpenRates, onDone }: {
  s: Suggestion;first: boolean;
  onOpenRates?: (propertyId: number) => void;
  onDone: (text: string) => void;
}) {
  const gaps = s.gaps || [];
  const [checking, setChecking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(gaps.map((g) => g.key)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const one = gaps.every((g) => g.nights === 1);

  const hide = async () => {
    setBusy(true);
    setError('');
    const r = await post('/api/home/dismiss', { keys: s.keys });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onDone('');
  };

  const allow = async () => {
    setBusy(true);
    setError('');
    const r = await post<{changed?: Gap[];skipped?: Gap[];}>('/api/home/short-stays', {
      gaps: gaps.filter((g) => picked.has(g.key)).map((g) => ({ property_id: g.property_id, date: g.date, nights: g.nights })),
    });
    setBusy(false);
    const changed = (r.changed || []).length, skipped = (r.skipped || []).length;
    if (r.error && !changed) { setError(r.error); return; }
    onDone([
    changed ? `${changed} ${changed === 1 ? 'gap' : 'gaps'} can now be booked.` : '',
    skipped ? `${skipped} left alone: no longer open in Smoobu.` : '',
    r.error || ''].filter(Boolean).join(' '));
  };

  return (
    <div className={`px-4 py-3.5 ${first ? '' : 'border-t border-[#F0F0F0]'}`}>
      <p className="text-[15px] font-medium text-[#222222] leading-snug">{s.title}</p>
      <p className="mt-0.5 text-[13px] text-[#717171] leading-snug">{s.detail}</p>

      {checking &&
      <fieldset className="mt-3 rounded-[10px] bg-[#F7F7F7] px-3 py-1" disabled={busy}>
          <legend className="sr-only">Nights to change</legend>
          {gaps.map((g) =>
        <label key={g.key} className="flex items-center gap-3 py-2 text-[14px] text-[#222222]">
              <input type="checkbox" checked={picked.has(g.key)} className="w-[18px] h-[18px] accent-[#222222]"
          onChange={() => setPicked((p) => { const x = new Set(p); if (x.has(g.key)) x.delete(g.key);else x.add(g.key); return x; })} />
              <span className="flex-1 min-w-0">
                {nightLabel(g)} · {g.property}
                <span className="block text-[12px] text-[#717171]">
                  Minimum stay {g.min_stay} → {g.nights} · price stays R{g.price.toLocaleString('en-US')}
                </span>
              </span>
            </label>
        )}
        </fieldset>
      }
      {error && <p role="alert" className="mt-2 text-[13px] text-[#991B1B]">{error}</p>}

      <div className="mt-2.5 flex items-center gap-4">
        {s.kind === 'short_stay' ?
        <button disabled={busy || checking && picked.size === 0} onClick={() => checking ? allow() : setChecking(true)}
        className="h-[36px] px-4 rounded-[8px] bg-[#222222] text-white text-[13px] font-semibold disabled:opacity-50">
            {busy && checking ? 'Changing in Smoobu…' : checking ? 'Change in Smoobu' : one ? 'Allow 1 night' : 'Allow shorter stays'}
          </button> :
        <button onClick={() => s.property_id && onOpenRates && onOpenRates(s.property_id)}
        className="h-[36px] px-4 rounded-[8px] border border-[#DDDDDD] text-[13px] font-semibold text-[#222222]">See prices</button>
        }
        <button disabled={busy} onClick={() => checking ? setChecking(false) : hide()}
        className="h-[36px] text-[13px] font-semibold text-[#717171] disabled:opacity-50">{checking ? 'Cancel' : 'Hide'}</button>
      </div>
    </div>);

}

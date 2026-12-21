import React, { useEffect, useState } from 'react';
import { Sparkles, ChevronDown, RefreshCw } from 'lucide-react';
import { apiGet } from '../data/session';

/**
 * Claude's advice on earning more from the months ahead.
 *
 * The server puts the figures together — what is booked and open, what
 * the competitors on Airbnb have sold and ask, last year, the holidays —
 * and asks Claude what to do now and month by month. Nothing is changed
 * by it: the advice is text, and prices are still set on the Rates page.
 *
 * The last answer is kept and shown with its date, because asking again
 * takes a minute and costs an API call. It is folded to its first
 * section until opened; the rest is detail for when there is time.
 */

interface Advice {text: string;question: string;at: string;}

/** "## Heading" and "- line" are the whole format the prompt asks for. */
function sections(text: string) {
  const out: {title: string;lines: {bullet: boolean;text: string;}[];}[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ')) { out.push({ title: line.slice(3).trim(), lines: [] }); continue; }
    if (!out.length) out.push({ title: '', lines: [] });
    const bullet = /^[-•*]\s+/.test(line);
    out[out.length - 1].lines.push({ bullet, text: line.replace(/^[-•*]\s+/, '').replace(/\*\*/g, '') });
  }
  return out;
}

const when = (iso: string) => {
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 864e5);
  const time = d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
  if (days <= 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  return d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
};

export function RevenueAdvice({ propertyId = 0 }: {propertyId?: number;}) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [advice, setAdvice] = useState<Advice | null>(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    apiGet<{available: boolean;advice: Advice | null;}>(
      propertyId ? `/api/revenue-advice?property_id=${propertyId}` : '/api/revenue-advice').
    then((d) => { if (live) { setAvailable(d.available); setAdvice(d.advice); } }).
    catch(() => { if (live) setAvailable(null); });
    return () => { live = false; };
  }, [propertyId]);

  const ask = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/revenue-advice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ property_id: propertyId || undefined, question: question.trim() || undefined })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(body.error || 'Could not get the advice'); return; }
      setAdvice(body.advice);
      setOpen(true);
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };

  // Nothing to show and nothing to ask with: say nothing at all.
  if (available === null || (!available && !advice)) return null;

  const parts = advice ? sections(advice.text) : [];
  const shown = open ? parts : parts.slice(0, 2);

  return (
    <div className="mb-6">
      <div className="text-[12px] font-semibold uppercase tracking-[0.5px] text-[#B0B0B0] pb-2">
        Earning more
      </div>
      <div className="bg-white rounded-[12px] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.03)] px-4 py-3">
        {advice ?
        <>
            {advice.question &&
          <p className="text-[13px] text-[#717171] mb-2">You asked: {advice.question}</p>
          }
            {shown.map((s, i) =>
          <div key={`${s.title}:${i}`} className={i > 0 ? 'mt-3' : ''}>
                {s.title && <div className="text-[13px] font-semibold text-[#222222] mb-1">{s.title}</div>}
                {s.lines.map((l, j) =>
            <div key={j} className={`text-[14px] text-[#222222] leading-snug ${l.bullet ? 'flex gap-2 py-[2px]' : 'py-[2px]'}`}>
                    {l.bullet && <span className="text-[#B0B0B0] shrink-0">•</span>}
                    <span>{l.text}</span>
                  </div>
            )}
              </div>
          )}
            {parts.length > 2 &&
          <button onClick={() => setOpen((v) => !v)}
          className="mt-2 flex items-center gap-1 text-[13px] font-semibold text-[#717171]">
                {open ? 'Show less' : 'Month by month'}
                <ChevronDown className={`w-3.5 h-3.5 ${open ? 'rotate-180' : ''}`} />
              </button>
          }
            <p className="mt-2 text-[12px] text-[#B0B0B0]">
              Claude, {when(advice.at)}, from your bookings, rates and the competitors on Airbnb. Advice only: nothing was changed.
            </p>
          </> :

        <p className="text-[14px] text-[#222222] leading-snug">
            Ask Claude where money is being left: what to do now, and whether to hold, lower or raise prices
            in each of the next four months, from your bookings, your rates and what the competitors on Airbnb are selling.
          </p>
        }

        {available &&
        <div className="mt-3 pt-3 border-t border-[#F0F0F0]">
            <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={500}
            disabled={busy}
            placeholder="Anything in particular? e.g. should I lower February?"
            className="w-full h-[40px] px-3 rounded-[8px] border border-[#DDDDDD] text-[14px] text-[#222222] placeholder:text-[#B0B0B0] disabled:opacity-60" />
            <div className="mt-2 flex items-center gap-3">
              <button
              onClick={ask}
              disabled={busy}
              className="flex items-center gap-1.5 h-[38px] px-4 rounded-[8px] bg-[#222222] text-white text-[14px] font-semibold disabled:opacity-60">
                {busy ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {busy ? 'Claude is reading the figures…' : advice ? 'Ask again' : 'Ask Claude'}
              </button>
              {busy && <span className="text-[12px] text-[#717171]">This takes about a minute.</span>}
            </div>
            {error && <p className="mt-2 text-[13px] text-[#991B1B]">{error}</p>}
          </div>
        }
      </div>
    </div>);

}

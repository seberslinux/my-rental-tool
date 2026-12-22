import React, { useEffect, useRef, useState } from 'react';
import { dateKey } from '../data/properties';
import { Icon } from './Icon';
import { BTN, BTN_MAIN, NOTE, nextDay, send, shortDate } from './PricingParts';

/**
 * One guest's messages: read them, answer them, let Claude draft.
 *
 * What Smoobu sends by itself (confirmation, arrival, review) is long and
 * always the same, so it is shown as its subject and opened when wanted.
 * Those messages carry a subject; what the host writes does not.
 */

export interface Message { id: number; from: 'guest' | 'you'; subject: string; text: string; at?: string | null; empty?: boolean }
/** Claude's summary; stale once a message came after it. */
export interface Summary { text: string; stale?: boolean }
export interface Conversation {
  booking: {
    smoobu_id: number; guest_name: string; property: string; property_id: number; check_in: string; check_out: string;
    platform: string; status: string; created_at?: string | null; adults?: number | null; children?: number | null;
    /** The conversation on the channel's own site, where photos still are. */
    channel_link?: { label: string; url: string } | null;
  };
  messages: Message[];
  needs_answer: boolean;
  /** Whether Claude is set up to draft and summarise. */
  ai?: boolean;
  summary?: Summary | null;
}

/** Smoobu's "YYYY-MM-DD HH:MM:SS" as "today 14:52", "yesterday 11:06" or "28 Aug". */
export function when(at: string | null | undefined, words = true): string {
  if (!at) return '';
  const day = at.slice(0, 10);
  const now = dateKey(new Date());
  if (day === now) return `${words ? 'today ' : ''}${at.slice(11, 16)}`;
  if (day === nextDay(now, -1)) return words ? `yesterday ${at.slice(11, 16)}` : 'Yesterday';
  return shortDate(day);
}

/** Something in [square brackets]: a placeholder Claude left for the host. */
const PLACEHOLDER = /\[[^\]\n]{1,200}\]/;
/** Shown before "earlier messages". */
const RECENT = 12;
const LINK = 'block pt-1.5 text-[13px] font-semibold text-[#222222] underline underline-offset-2';

export function StayMessages({ convo, first, onChange, onAnswered }: {
  convo: Conversation; first: string; onChange: (c: Conversation) => void;
  /** This guest is no longer waiting. */
  onAnswered: () => void;
}) {
  const id = convo.booking.smoobu_id;
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number[]>([]);
  const [draft, setDraft] = useState('');
  const [drafted, setDrafted] = useState(false);
  const [busy, setBusy] = useState<'' | 'send' | 'draft' | 'summary' | 'needs'>('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [summaryError, setSummaryError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);

  // The box grows with what is in it, so a drafted reply can be read whole.
  useEffect(() => {
    if (!box.current) return;
    box.current.style.height = 'auto';
    box.current.style.height = `${Math.max(132, box.current.scrollHeight + 2)}px`;
  }, [draft]);

  // A sent reply makes the page longer: keep the box and its "Sent." in view.
  useEffect(() => { if (done) document.getElementById('reply')?.scrollIntoView({ block: 'end' }); }, [done]);

  const shown = all ? convo.messages : convo.messages.slice(-RECENT);
  const last = convo.messages[convo.messages.length - 1];

  const reply = async () => {
    const text = draft.trim();
    setDone('');
    if (!text) return setError('Write something first.');
    if (drafted && PLACEHOLDER.test(text)) return setError('Choose or fill in the parts in [square brackets] first.');
    setBusy('send'); setError('');
    const r = await send(`/api/messages/${id}`, 'POST', { text });
    setBusy('');
    // Kept in the box: a reply that did not go must not be lost.
    if (r.error) return setError(r.error);
    setDraft(''); setDrafted(false); setDone(r.warning || 'Sent.');
    if (convo.needs_answer) onAnswered();
    onChange({ ...convo, needs_answer: false, messages: r.messages || convo.messages });
  };
  /** What is in the box is the host's own few words to turn into a reply. */
  const draftIt = async () => {
    setBusy('draft'); setError(''); setDone('');
    const r = await send(`/api/messages/${id}/draft`, 'POST', { instructions: draft.trim() });
    setBusy('');
    if (r.error) return setError(r.error);
    setDraft(r.draft); setDrafted(true);
  };
  const summarise = async () => {
    setBusy('summary'); setSummaryError('');
    const r = await send(`/api/messages/${id}/summary`, 'POST', { refresh: Boolean(convo.summary) });
    setBusy('');
    if (r.error) return setSummaryError(r.error);
    onChange({ ...convo, summary: r.summary });
  };
  const mark = async (needs: boolean) => {
    setBusy('needs'); setError(''); setDone('');
    const r = await send(`/api/messages/${id}/needs-answer`, 'PUT', { message_id: last.id, needs });
    setBusy('');
    if (r.error) return setError(r.error);
    if (!needs) onAnswered();
    onChange({ ...convo, needs_answer: needs });
  };

  return (
    <section className="mb-[22px]">
      <div className="flex justify-between items-baseline gap-3">
        <h2 className="text-[15px] font-semibold text-[#222222]">Messages</h2>
        {convo.ai && convo.messages.length > 0 && !convo.summary &&
        <button type="button" disabled={busy === 'summary'} onClick={summarise} className="text-[13px] text-[#666666] underline underline-offset-2">{busy === 'summary' ? 'Reading…' : 'Summarise with Claude'}</button>}
      </div>
      {summaryError && <p role="alert" className="mt-2 text-[13px] text-[#991B1B]">{summaryError}</p>}
      {convo.summary &&
      <div className="mt-2.5 bg-white border border-[#EBEBEB] rounded-[12px] px-4 py-3">
          <p className="text-[13px] font-semibold text-[#222222]">Summary by Claude</p>
          <p className="mt-1 text-[13px] leading-[19px] text-[#222222] whitespace-pre-wrap">{convo.summary.text}</p>
          <button type="button" disabled={busy === 'summary'} onClick={summarise} className={LINK}>{busy === 'summary' ? 'Reading…' : convo.summary.stale ? 'Update with the new messages' : 'Write it again'}</button>
        </div>
      }

      {shown.length < convo.messages.length &&
      <button type="button" onClick={() => setAll(true)} className={`${BTN} mt-2.5`}>Show {convo.messages.length - shown.length} earlier</button>}
      {convo.messages.length === 0 && <p className={`${NOTE} mt-2`}>No messages yet.</p>}
      {shown.map((m) => {
        const mine = m.from === 'you';
        const auto = mine && Boolean(m.subject);
        const folded = auto && !open.includes(m.id);
        const link = convo.booking.channel_link;
        return (
          <div key={m.id} className={`mt-2.5 w-fit max-w-[290px] sm:max-w-[400px] rounded-[14px] border px-3.5 py-2.5 text-[15px] leading-[21px] text-[#222222] break-words ${mine ? 'ml-auto bg-[#E9EEF5] border-[#DCE4EE]' : 'bg-white border-[#EBEBEB]'}`}>
            {auto && <p className={folded ? '' : 'font-semibold mb-1.5'}>{m.subject}</p>}
            {!folded && (m.empty ?
            // Smoobu sends a photo with no text and no attachment.
            link ? <a href={link.url} target="_blank" rel="noopener noreferrer" className="underline">Sent a photo or file. Open it on {link.label}</a> :
            <p>Sent a photo or file. Open it on {convo.booking.platform || 'the channel'} to see it.</p> :
            <p className="whitespace-pre-wrap">{m.text}</p>)}
            {auto && <button type="button" onClick={() => setOpen(folded ? [...open, m.id] : open.filter((x) => x !== m.id))} className={LINK}>{folded ? 'Show message' : 'Hide message'}</button>}
            <p className="mt-1 text-[12px] leading-4 text-[#666666]">{auto ? 'Automatic' : mine ? 'You' : first}{m.at && `, ${when(m.at)}`}</p>
          </div>);

      })}

      <div id="reply" className="scroll-mb-[80px] lg:scroll-mb-4">
        <label htmlFor="reply-text" className="block mt-[18px] mb-1.5 text-[13px] text-[#666666]">Your reply</label>
        <textarea
          id="reply-text" ref={box} value={draft} maxLength={2000}
          onChange={(e) => { setDraft(e.target.value); setError(''); setDone(''); }}
          placeholder={convo.ai ? 'Write a reply, or a few words for Claude to work from' : ''}
          className="block w-full min-h-[132px] resize-none rounded-[12px] border border-[#C9C9C9] bg-white p-3 text-[16px] lg:text-[15px] leading-[21px] text-[#222222]" />
        {error && <p role="alert" className="mt-2 text-[13px] text-[#991B1B]">{error}</p>}
        {done && <p role="status" className="mt-2 text-[13px] text-[#0B5C47]">{done}</p>}
        {drafted && !error && <p className={`${NOTE} mt-2`}>Written by Claude. Check it before you send.</p>}
        <div className="flex flex-wrap gap-2 mt-2">
          <button type="button" disabled={busy === 'send' || busy === 'draft'} onClick={reply} className={`${BTN_MAIN} gap-1.5`}><Icon name="send" size={16} />{busy === 'send' ? 'Sending…' : 'Send'}</button>
          {convo.ai && <button type="button" disabled={busy === 'send' || busy === 'draft'} onClick={draftIt} className={`${BTN} gap-1.5`}><Icon name="spark" size={16} />{busy === 'draft' ? 'Writing…' : 'Draft with Claude'}</button>}
        </div>
        {last?.from === 'guest' &&
        <button type="button" disabled={busy === 'needs'} onClick={() => mark(!convo.needs_answer)} className="mt-1 min-h-[44px] text-[13px] text-[#666666] underline underline-offset-2">
            {convo.needs_answer ? 'No answer needed' : 'Mark as needing an answer'}
          </button>
        }
      </div>
    </section>);

}

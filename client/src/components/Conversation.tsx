import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, AlertCircle, Send, Sparkles } from 'lucide-react';
import { apiGet, Unauthorized } from '../data/session';

/**
 * One guest's conversation: read it, answer it, let Claude draft.
 *
 * The same component on the Messages page and inside a booking's sheet,
 * so a reply works the same way wherever the guest was opened from.
 */

interface Message {id: number;from: 'guest' | 'you';subject: string;text: string;at?: string | null;empty?: boolean;}

interface Conversation {
  booking: {smoobu_id: number;guest_name: string;property: string;check_in: string;check_out: string;platform: string;
    /** The conversation on the channel's own site, where photos still are. */
    channel_link?: {label: string;url: string;} | null;};
  messages: Message[];
  /** Whether Claude is set up to draft and summarise. */
  ai?: boolean;
  summary?: Summary | null;
}

/** Claude's summary; stale once a message came after it. */
interface Summary {text: string;through_message_id: number | null;at: string;stale?: boolean;}

/** Something in [square brackets]: a placeholder Claude left for the host. */
const PLACEHOLDER = /\[[^\]\n]{1,60}\]/;

async function postJson<T>(url: string, body: unknown): Promise<{ok: true;data: T;} | {ok: false;error: string;}> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || 'That did not work. Try again.' };
  return { ok: true, data };
}

const CARD = 'bg-white rounded-[12px] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.03)]';

/** Under a message: the time today, otherwise the date with it. */
function stamp(at: string | null | undefined): string {
  if (!at) return '';
  const d = new Date(at.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' })}, ${time}`;
}

const stay = (b: Conversation['booking']) => {
  const fmt = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
  return `${b.property} · ${fmt(b.check_in)} – ${fmt(b.check_out)}`;
};

/** Messages shown before "earlier ones" in a booking's own sheet. */
const RECENT = 4;

export function ConversationView({ bookingId, onBack, embedded = false, onReplied }: {
  bookingId: number;
  onBack?: () => void;
  /** Inside a booking's sheet, which already names the guest and scrolls. */
  embedded?: boolean;
  onReplied?: () => void;
}) {
  const [convo, setConvo] = useState<Conversation | null>(null);
  const [failed, setFailed] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [drafted, setDrafted] = useState(false);
  const [summarising, setSummarising] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  const [showAll, setShowAll] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);

  // The box grows with what is in it, so a drafted reply can be read
  // whole before it is sent; past its ceiling it scrolls.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight}px`;
  }, [draft]);

  const load = useCallback(async () => {
    setFailed('');
    try {
      setConvo(await apiGet<Conversation>(`/api/messages/${bookingId}`));
    } catch (e) {
      if (!(e instanceof Unauthorized)) setFailed('Could not load this conversation.');
    }
  }, [bookingId]);

  useEffect(() => { load(); }, [load]);
  // In a sheet this would scroll the booking's details out of view.
  useEffect(() => { if (!embedded) endRef.current?.scrollIntoView({ block: 'end' }); }, [convo, embedded]);

  /** Claude drafts a reply; what is in the box is the host's instructions. */
  const draftWithClaude = async () => {
    setDrafting(true);
    setError('');
    const r = await postJson<{draft: string;}>(`/api/messages/${bookingId}/draft`, { instructions: draft.trim() });
    setDrafting(false);
    if (!r.ok) { setError(r.error); return; }
    setDraft(r.data.draft);
    setDrafted(true);
  };

  const summarise = async (refresh: boolean) => {
    setSummarising(true);
    setSummaryError('');
    const r = await postJson<{summary: Summary;}>(`/api/messages/${bookingId}/summary`, { refresh });
    setSummarising(false);
    if (!r.ok) { setSummaryError(r.error); return; }
    setConvo((c) => c ? { ...c, summary: r.data.summary } : c);
  };

  const send = async () => {
    const text = draft.trim();
    if (!text) { setError('Write something first'); return; }
    if (drafted && PLACEHOLDER.test(text)) {
      setError('Fill in the parts in [square brackets] first.');
      return;
    }
    setSending(true);
    setError('');
    const res = await fetch(`/api/messages/${bookingId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ text }),
    });
    const body = await res.json().catch(() => ({}));
    setSending(false);
    if (!res.ok) {
      // Kept in the box: a reply that did not go must not be lost.
      setError(body.error || 'That did not send.');
      return;
    }
    setDraft('');
    setDrafted(false);
    if (onReplied) onReplied();
    if (body.messages) setConvo((c) => c ? { ...c, messages: body.messages } : c);else
    load();
  };

  const all = convo ? convo.messages : [];
  const visible = embedded && !showAll ? all.slice(-RECENT) : all;

  return (
    <div className={embedded ? 'rounded-xl bg-[#F7F7F7] overflow-hidden' : 'flex flex-col min-h-full bg-[#F7F7F7]'}>
      {!embedded &&
      <div className="sticky top-0 z-10 bg-white border-b border-[#EBEBEB] px-4 py-3 flex items-center gap-3">
        <button onClick={onBack} aria-label="Back to messages" className="p-1 -ml-1">
          <ArrowLeft className="w-5 h-5 text-[#222222]" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[16px] font-semibold text-[#222222] leading-snug">
            {convo ? convo.booking.guest_name : 'Conversation'}
          </div>
          {convo && <div className="text-[12px] text-[#717171]">{stay(convo.booking)} · {convo.booking.platform}</div>}
        </div>
        {convo?.booking.channel_link &&
        <a
          href={convo.booking.channel_link.url}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 text-[13px] font-semibold text-[#FF385C]">
            Open in {convo.booking.channel_link.label}
          </a>
        }
      </div>
      }

      <div className="flex-1 px-4 py-4 space-y-2 lg:max-w-[860px] w-full">
        {failed &&
        <div className={`${CARD} px-4 py-3 flex items-center gap-2`}>
            <AlertCircle className="w-4 h-4 text-[#D93900] shrink-0" />
            <span className="text-[14px] flex-1">{failed}</span>
            <button onClick={load} className="text-[13px] font-semibold text-[#FF385C]">Try again</button>
          </div>
        }
        {!convo && !failed && <p className="text-[13px] text-[#717171]">Loading messages…</p>}
        {visible.length < all.length &&
        <button onClick={() => setShowAll(true)} className="block w-full py-1 text-[13px] font-semibold text-[#717171]">
            Show {all.length - visible.length} earlier
          </button>
        }
        {convo?.ai && convo.messages.length > (embedded ? RECENT : 0) &&
        <div className={`${CARD} px-4 py-3`}>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#FF385C] shrink-0" />
              <span className="text-[13px] font-semibold text-[#222222] flex-1">Summary</span>
              {convo.summary && !summarising &&
            <button onClick={() => summarise(true)} className="text-[12px] font-semibold text-[#FF385C]">
                  {convo.summary.stale ? 'Update' : 'Redo'}
                </button>
            }
            </div>
            {summarising ?
          <p className="text-[13px] text-[#717171] mt-1.5">Claude is reading the conversation…</p> :
          convo.summary ?
          <>
                <p className="text-[13px] text-[#222222] leading-snug mt-1.5 whitespace-pre-wrap">{convo.summary.text}</p>
                {convo.summary.stale &&
            <p className="text-[11px] text-[#B0B0B0] mt-1">New messages since this summary.</p>
            }
              </> :

          <button onClick={() => summarise(false)} className="mt-1.5 text-[13px] font-semibold text-[#FF385C]">
                Summarise with Claude
              </button>
          }
            {summaryError && <p className="text-[12px] text-[#991B1B] mt-1">{summaryError}</p>}
          </div>
        }
        {convo && convo.messages.length === 0 &&
        <p className="text-[13px] text-[#717171] text-center py-6">No messages yet. Say hello.</p>
        }
        {convo && visible.map((m) =>
        <div key={m.id} className={`flex flex-col ${m.from === 'you' ? 'items-end' : 'items-start'}`}>
            <div className={`max-w-[82%] rounded-[16px] px-3.5 py-2.5 text-[14px] leading-snug whitespace-pre-wrap break-words ${
          m.from === 'you' ? 'bg-[#222222] text-white rounded-br-[4px]' : 'bg-white text-[#222222] rounded-bl-[4px] shadow-[0_0_0_1px_rgba(0,0,0,0.06)]'}`}>
              {m.subject && m.from === 'you' && <div className="text-[11px] opacity-70 mb-0.5">{m.subject}</div>}
              {/* A photo or file: Smoobu sends it with no text and no
                  attachment, so say there is something rather than
                  showing nothing — or dropping it, which made a guest
                  look as if they had sent nothing at all. */}
              {m.empty ? (
            convo.booking.channel_link ?
            <a href={convo.booking.channel_link.url} target="_blank" rel="noopener noreferrer"
            className="italic underline opacity-80">
                    Sent a photo or file — open it in {convo.booking.channel_link.label}
                  </a> :
            <span className="italic opacity-70">
                    Sent a photo or file — open it in {convo.booking.platform || 'the channel'} to see it
                  </span>) :
            m.text}
            </div>
            {m.at && <span className="text-[11px] text-[#B0B0B0] mt-0.5 px-1 tabular-nums">{stamp(m.at)}</span>}
          </div>
        )}
      </div>

      {/* bottom-0: the page's own padding already clears the menu, and a
          sticky offset is counted from inside that padding. */}
      {(!embedded || convo) &&
      <div className={embedded ? 'px-3 pb-3' : 'sticky bottom-0 bg-white border-t border-[#EBEBEB] px-3 py-2.5'}>
        {error && <p className="text-[12px] text-[#991B1B] mb-1.5 px-1">{error}</p>}
        <div className="flex items-end gap-2 lg:max-w-[860px]">
          <textarea
            ref={boxRef}
            value={draft}
            onChange={(e) => { setDraft(e.target.value); if (error) setError(''); }}
            placeholder={convo?.ai ? 'Write a reply or notes' : 'Write a reply'}
            rows={1}
            maxLength={2000}
            className="flex-1 resize-none rounded-[18px] border border-[#DDDDDD] px-3.5 py-[7px] text-[16px] lg:text-[14px] leading-snug max-h-[240px]" />
          {convo?.ai &&
          <button
            onClick={draftWithClaude}
            disabled={drafting || sending}
            aria-label={draft.trim() ? 'Draft a reply with Claude from your notes' : 'Draft a reply with Claude'}
            title={draft.trim() ? 'Draft a reply from your notes' : 'Draft a reply'}
            className="shrink-0 w-[38px] h-[38px] rounded-full border border-[#DDDDDD] text-[#FF385C] flex items-center justify-center disabled:opacity-50">
              <Sparkles className={`w-4 h-4 ${drafting ? 'animate-pulse' : ''}`} />
            </button>
          }
          <button
            onClick={send}
            disabled={sending || drafting}
            aria-label="Send reply"
            className="shrink-0 w-[38px] h-[38px] rounded-full bg-[#FF385C] text-white flex items-center justify-center disabled:opacity-50">
            <Send className="w-4 h-4" />
          </button>
        </div>
        <p className="text-[11px] text-[#B0B0B0] mt-1 px-1">
          {drafting ? 'Claude is drafting…' :
          drafted ? 'Drafted by Claude. Check it, and fill in anything in [brackets], before you send.' :
          'Goes to the guest through the channel they booked on.'}
        </p>
      </div>
      }
      {/* After the reply box, so the last message ends above it; the margin is the menu. */}
      <div ref={endRef} className="scroll-mb-[64px]" />
    </div>);

}

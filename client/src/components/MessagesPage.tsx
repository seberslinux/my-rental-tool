import React, { useEffect, useState } from 'react';
import { useLoad } from '../data/direct';
import { dateKey } from '../data/properties';
import { when } from './Conversation';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, NOTE, PAGE, shortDate } from './PricingParts';

/**
 * Guest messages from every channel, the guests who want an answer first.
 *
 * Smoobu gathers them into one inbox and takes the reply back to the
 * channel; this keeps no copy. What wants an answer is worked out from the
 * guest's words (guest-messages.js), and the host can overrule it on the
 * guest's own page.
 */

interface Thread {
  booking_id: number; guest_name: string; property: string; check_in: string | null; check_out: string | null; status: string | null;
  latest: { text: string; at: string | null; from: 'guest' | 'you' | null };
  unread: boolean; needs_answer: boolean;
}

const PAGE_SIZE = 20;
const dates = (from: string, to: string) => from.slice(0, 7) === to.slice(0, 7) ? `${Number(from.slice(8))} to ${shortDate(to)}` : `${shortDate(from)} to ${shortDate(to)}`;
/** "Hill Top Lodge, staying until 26 Dec". */
function stayOf(t: Thread) {
  const now = dateKey(new Date());
  const house = t.property;
  if (t.status === 'cancelled') return `${house}, cancelled`;
  if (!t.check_in || !t.check_out) return house;
  if (t.check_out < now) return `${house}, stayed ${dates(t.check_in, t.check_out)}`;
  if (t.check_in <= now) return `${house}, staying until ${shortDate(t.check_out)}`;
  return `${house}, ${dates(t.check_in, t.check_out)}`;
}

export function MessagesPage({ propertyId = 0, onOpen, onWaiting }: {
  propertyId?: number; onOpen: (bookingId: number) => void;
  /** How many guests are waiting, for the badge in the menu. */
  onWaiting: (n: number) => void;
}) {
  const { data, failed, load } = useLoad<{ threads: Thread[] }>(`/api/messages/threads${propertyId ? `?property_id=${propertyId}` : ''}`);
  const [all, setAll] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const threads = data?.threads || [];
  // Longest wait first: that guest is the one to answer next.
  const waiting = threads.filter((t) => t.needs_answer).reverse();
  const rest = all ? threads : threads.filter((t) => !t.needs_answer);
  useEffect(() => { if (data && !propertyId) onWaiting(waiting.length); }, [data]);

  if (failed) return <div className={`${PAGE} flex items-center gap-3`}><p className={`${NOTE} flex-1`}>Could not reach Smoobu for your messages.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  if (!data) return <div className={PAGE}><p role="status" className={NOTE}>Reading your messages…</p></div>;
  const chip = (on: boolean) => `min-h-[44px] px-3.5 rounded-full border text-[13px] font-semibold ${on ? 'bg-[#222222] border-[#222222] text-white' : 'bg-white border-[#D5D5D5] text-[#222222]'}`;
  return (
    <div className={`${PAGE} !pt-4`}>
      <div className="flex flex-wrap gap-2 mb-[22px]">
        <button type="button" aria-pressed={!all} onClick={() => setAll(false)} className={chip(!all)}>Needs an answer ({waiting.length})</button>
        <button type="button" aria-pressed={all} onClick={() => setAll(true)} className={chip(all)}>All</button>
      </div>
      {!all &&
      <Group title="Needs an answer">
          {waiting.length === 0 ? <p className={`${NOTE} px-4 py-3`}>Nobody is waiting for an answer.</p> : waiting.map((t) => <Guest key={t.booking_id} t={t} waiting onOpen={onOpen} />)}
        </Group>
      }
      {(rest.length > 0 || all) &&
      <Group title={all ? 'All messages' : 'No answer needed'} note={all || threads.length === 0 ? undefined : 'Sorted by what the guest wrote. If one is wrong, open it and mark it as needing an answer.'}>
          {rest.length === 0 ? <p className={`${NOTE} px-4 py-3`}>No messages yet. When a guest writes, it shows here.</p> :
        rest.slice(0, limit).map((t) => <Guest key={t.booking_id} t={t} waiting={all && t.needs_answer} onOpen={onOpen} />)}
        </Group>
      }
      {rest.length > limit && <button type="button" onClick={() => setLimit(limit + PAGE_SIZE)} className={`${BTN} -mt-2`}>Show more</button>}
    </div>);

}

function Guest({ t, waiting = false, onOpen }: { t: Thread; waiting?: boolean; onOpen: (id: number) => void }) {
  const words = t.latest.text.replace(/\s+/g, ' ').trim();
  return (
    <button type="button" onClick={() => onOpen(t.booking_id)} className={`w-full text-left flex gap-3 px-4 py-3 hover:bg-[#FAFAFA] ${waiting ? 'items-center' : 'items-start'}`}>
      {waiting && <span className="w-8 h-8 rounded-full bg-[#FCEBEB] text-[#A32D2D] flex items-center justify-center shrink-0"><Icon name="msg" size={17} /></span>}
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] leading-[21px] font-medium text-[#222222]">{t.guest_name.trim().split(/\s+/)[0]}</span>
        <span className="block text-[13px] leading-[18px] text-[#666666] mt-0.5">{stayOf(t)}</span>
        <span className="block text-[13px] leading-[18px] text-[#666666] mt-0.5 line-clamp-3 break-words">
          {t.latest.from === 'guest' ? words ? `“${words}”` : 'Sent a photo or file' : `You: ${words}`}
        </span>
      </span>
      <span className="text-[15px] leading-[21px] font-semibold text-[#222222] whitespace-nowrap tabular-nums">{when(t.latest.at, false)}</span>
      {waiting && <Icon name="right" size={16} className="text-[#8A8A8A]" />}
    </button>);

}

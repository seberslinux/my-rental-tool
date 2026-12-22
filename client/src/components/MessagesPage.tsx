import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, AlertCircle, MessageCircle } from 'lucide-react';
import { apiGet, Unauthorized } from '../data/session';
import { ConversationView } from './Conversation';

/**
 * Guest messages: read them, answer them.
 *
 * Smoobu already gathers every channel's messages into one inbox, so an
 * Airbnb guest and a Booking.com guest are answered from the same place,
 * and the reply goes back through whichever channel they booked on. This
 * page reads that inbox and writes to it; it keeps no copy.
 *
 * Text only, on purpose. A guest's message can arrive as HTML, and the
 * server reduces it to words before it gets here — nothing a guest typed
 * is ever rendered as markup.
 */

interface Thread {
  booking_id: number;
  guest_name: string;
  property_id: number;
  property: string;
  latest: {id: number | null;text: string;at: string | null;};
  unread: boolean;
}

const CARD = 'bg-white rounded-[12px] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.03)]';

/** Smoobu's "YYYY-MM-DD HH:MM:SS", said the way a person would. */
function when(at: string | null): string {
  if (!at) return '';
  const d = new Date(at.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  if (sameDay) return d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((today.getTime() - d.getTime()) / 86400000);
  if (days < 7) return d.toLocaleDateString('en-ZA', { weekday: 'short' });
  return d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
}

export function MessagesPage({ initialBookingId = null, onUnreadChange, propertyId = 0 }: {
  /** Open straight into one conversation — the push notification's link. */
  initialBookingId?: number | null;
  /** How many conversations are waiting, for the tab badge. */
  onUnreadChange?: (n: number) => void;
  propertyId?: number;
}) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [failed, setFailed] = useState('');
  const [openId, setOpenId] = useState<number | null>(initialBookingId);

  const loadThreads = useCallback(async () => {
    setFailed('');
    try {
      const d = await apiGet<{threads: Thread[];unread: number;}>(
        propertyId ? `/api/messages/threads?property_id=${propertyId}` : '/api/messages/threads');
      setThreads(d.threads || []);
      if (onUnreadChange && !propertyId) onUnreadChange(d.unread || 0);
    } catch (e) {
      if (!(e instanceof Unauthorized)) setFailed('Could not reach Smoobu for your messages.');
    }
  }, [propertyId, onUnreadChange]);

  useEffect(() => { loadThreads(); }, [loadThreads]);
  useEffect(() => { if (initialBookingId) setOpenId(initialBookingId); }, [initialBookingId]);

  if (openId) {
    return (
      <ConversationView
        bookingId={openId}
        onBack={() => { setOpenId(null); loadThreads(); }} />);
  }

  return (
    <div className="p-4 lg:px-8 lg:py-6 bg-[#F7F7F7] min-h-full">
      <div className="lg:max-w-[860px]">
        {failed ?
        <div className={`${CARD} px-4 py-3 flex items-center gap-2`}>
            <AlertCircle className="w-4 h-4 text-[#D93900] shrink-0" />
            <span className="text-[14px] text-[#222222] flex-1">{failed}</span>
            <button onClick={loadThreads} className="flex items-center gap-1 text-[13px] font-semibold text-[#FF385C]">
              <RefreshCw className="w-3.5 h-3.5" /> Try again
            </button>
          </div> :
        threads === null ?
        <p className="text-[14px] text-[#717171] px-1">Loading your messages…</p> :
        threads.length === 0 ?
        <div className={`${CARD} px-4 py-6 text-center`}>
            <MessageCircle className="w-6 h-6 text-[#B0B0B0] mx-auto mb-2" />
            <p className="text-[15px] font-medium text-[#222222]">No conversations yet</p>
            <p className="text-[13px] text-[#717171]">When a guest writes, it shows up here and on your phone.</p>
          </div> :

        <div className={`${CARD} overflow-hidden`}>
            {threads.map((t, i) =>
          <button
            key={t.booking_id}
            onClick={() => setOpenId(t.booking_id)}
            className={`w-full text-left flex items-start gap-3 px-4 py-3 ${i > 0 ? 'border-t border-[#F0F0F0]' : ''}`}>
                <span className={`mt-[7px] w-[8px] h-[8px] rounded-full shrink-0 ${t.unread ? 'bg-[#FF385C]' : 'bg-transparent'}`}
            aria-label={t.unread ? 'Unread' : undefined} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className={`flex-1 text-[15px] text-[#222222] leading-snug ${t.unread ? 'font-semibold' : 'font-medium'}`}>
                      {t.guest_name}
                    </span>
                    <span className="shrink-0 text-[12px] text-[#717171] tabular-nums">{when(t.latest.at)}</span>
                  </div>
                  <div className="text-[12px] text-[#717171]">{t.property}</div>
                  <div className={`text-[13px] leading-snug line-clamp-2 ${t.unread ? 'text-[#222222]' : 'text-[#717171]'}`}>
                    {t.latest.text}
                  </div>
                </div>
              </button>
          )}
          </div>
        }
      </div>
    </div>);

}

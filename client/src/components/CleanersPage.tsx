import React, { useState } from 'react';
import { useLoad } from '../data/direct';
import { cleaningDays, dateKey } from '../data/properties';
import { CleanRow, waLink } from './CleanRow';
import { Cleaner } from './CleanerPage';
import { Group, MenuRow } from './MenuList';
import { months } from './MoneyCosts';
import { BTN, NOTE, PAGE, Row, cash, count, monthOf, nextDay, shortDate } from './PricingParts';

/**
 * Cleaners: who comes next, who there is, and what they earn this month.
 *
 * A chosen cleaner counts as arranged. Whether they answered in the app is
 * not shown, because several of them do not use it.
 */

interface Pay { month: string; cleaners: { cleaner_id: number; cleaner_name: string; subtotal: number; jobs: { job_id: number; property_name: string; cleaning_date: string; amount: number }[] }[]; grand_total: number }

const FIRST = 4;
const OVER = ['declined', 'cancelled', 'completed', 'ready'];
export const dayName = (iso: string) => {
  const now = dateKey(new Date());
  if (iso === now) return 'Today';
  if (iso === nextDay(now)) return 'Tomorrow';
  return `${new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })} ${shortDate(iso)}`;
};

/** Every clean still ahead: the ones with a cleaner and the checkouts without. */
function nextCleans() {
  const now = dateKey(new Date());
  return Object.keys(cleaningDays).filter((d) => d >= now).sort().flatMap((date) => {
    const day = cleaningDays[date];
    return [
    ...day.jobs.filter((j) => !j.done && !OVER.includes(j.status)).map((j) => ({ key: `j${j.id}`, date, propertyId: j.property_id, house: j.property_name, job: j })),
    ...day.unmet.map((u) => ({ key: `u${date}-${u.property_id}`, date, propertyId: u.property_id, house: u.property_name, job: null }))];
  });
}

export function CleanersPage({ onOpen, onChanged }: {
  /** One cleaner's page; 0 is a new one. */
  onOpen: (id: number, name?: string) => void;
  onChanged: () => Promise<void>;
}) {
  const { data: cleaners, failed, load } = useLoad<Cleaner[]>('/api/cleaners');
  const [month, setMonth] = useState(dateKey(new Date()).slice(0, 7));
  const pay = useLoad<Pay>(`/api/cleaners/pay-summary?month=${month}`);
  const [limit, setLimit] = useState(FIRST);
  const [open, setOpen] = useState(0);
  if (failed) return <div className={`${PAGE} flex items-center gap-3`}><p className={`${NOTE} flex-1`}>Could not read your cleaners just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  if (!cleaners) return <div className={PAGE}><p role="status" className={NOTE}>Reading your cleaners…</p></div>;

  const cleans = nextCleans();
  const now = dateKey(new Date());
  return (
    <div className={PAGE}>
      <Group title="Next cleans" note="A cleaner you choose counts as arranged. They don’t have to answer in the app.">
        {cleans.length === 0 && <p className={`${NOTE} px-4 py-3`}>No cleans planned yet.</p>}
        {cleans.slice(0, limit).map((c) => {
          const phone = cleaners.find((x) => x.id === c.job?.cleaner_id)?.phone;
          const day = dayName(c.date);
          return (
            <CleanRow
              key={c.key} title={`${day}, ${c.house}`} date={c.date} propertyId={c.propertyId} job={c.job} reason="checkout"
              more={[c.job?.reason === 'checkin' ? 'Before arrival' : c.job?.reason === 'other' ? 'Extra visit' : '', c.job?.note].filter(Boolean).join(', ')}
              whatsApp={phone && waLink(phone, `Hi ${c.job!.cleaner_name}, about ${c.house} ${day === 'Today' || day === 'Tomorrow' ? day.toLowerCase() : `on ${day}`}: `)}
              onChanged={async () => { await onChanged(); pay.load(); }} />);

        })}
        {cleans.length > limit &&
        <button type="button" onClick={() => setLimit(limit + 10)} className="w-full min-h-[44px] text-[14px] font-semibold text-[#222222] hover:bg-[#FAFAFA]">Show more</button>}
      </Group>

      <div className="-mb-2.5">
        <Group title="Your cleaners">
          {cleaners.length === 0 && <p className={`${NOTE} px-4 py-3`}>Nobody yet.</p>}
          {cleaners.map((c) => <MenuRow key={c.id} icon="users" tone="blue" title={c.name} onClick={() => onOpen(c.id, c.name)} />)}
        </Group>
      </div>
      <button type="button" onClick={() => onOpen(0)} className={`${BTN} mb-[22px]`}>Add a cleaner</button>

      <Group title={`Pay in ${monthOf(month)}`} note="Every clean that month with a cleaner, at their rate, also when it was not ticked off in the app." right={
      <select aria-label="Month" value={month} onChange={(e) => { setMonth(e.target.value); setOpen(0); }} className="min-h-[32px] bg-transparent text-[13px] text-[#666666]">
          {months().map((m) => <option key={m} value={m}>{monthOf(m)} {m.slice(0, 4)}</option>)}
        </select>}>
        {pay.failed ? <p className={`${NOTE} px-4 py-3`}>Could not read the pay just now.</p> :
        !pay.data || pay.data.month !== month ? <p role="status" className={`${NOTE} px-4 py-3`}>Reading…</p> :
        pay.data.cleaners.length === 0 ? <p className={`${NOTE} px-4 py-3`}>No cleans in {monthOf(month)}.</p> :
        <>
            {pay.data.cleaners.map((c) => {
            const ahead = c.jobs.filter((j) => j.cleaning_date.slice(0, 10) > now).length;
            return (
              <Row
                key={c.cleaner_id} title={c.cleaner_name} right={cash(c.subtotal)}
                lines={[`${count(c.jobs.length, 'clean')}${ahead ? `, ${ahead === c.jobs.length ? 'all' : ahead} still to come` : ''}`]}
                onClick={() => setOpen(open === c.cleaner_id ? 0 : c.cleaner_id)} expanded={open === c.cleaner_id}>
                  {open === c.cleaner_id && c.jobs.map((j) =>
                <p key={j.job_id} className="flex gap-3 text-[13px] leading-[22px] text-[#666666]">
                      <span className="flex-1 min-w-0">{shortDate(j.cleaning_date)}, {j.property_name}</span><span className="tabular-nums">{cash(j.amount)}</span>
                    </p>
                )}
                </Row>);

          })}
            {pay.data.cleaners.length > 1 && <Row title="Together" right={cash(pay.data.grand_total)} />}
          </>}
      </Group>
    </div>);

}

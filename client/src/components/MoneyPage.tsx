import React, { useState } from 'react';
import { useLoad } from '../data/direct';
import { ChannelType } from '../data/properties';
import { ChannelIcon } from './ChannelIcon';
import { Group } from './MenuList';
import { BTN, NOTE, PAGE, Row, Stats, cash, monthOf, nextDay, shortDate, span } from './PricingParts';

/**
 * Money: what is coming in and when, then what came in each month.
 *
 * Channel payouts are expected on each channel's payout rule (Smoobu does
 * not say when Airbnb or Booking.com actually paid), net of commission,
 * bank charges and VAT. Direct bookings come from their payment links, so
 * a deposit's balance can be overdue.
 */

export type Channel = 'Airbnb' | 'Booking.com' | 'VRBO';
export interface Rule { from: 'check_in' | 'check_out'; days: number }
interface Payout {
  date: string; property: string; guest: string; channel: string;
  check_in: string; check_out: string; amount: number; status: 'received' | 'expected' | 'overdue';
  kind: 'payout' | 'payment' | 'deposit' | 'balance'; booking_id: number;
}
type Split = { [channel in Channel | 'Direct']: number } & { month: string; total: number };
export interface Overview {
  currency: string; today: string; rules: Record<Channel, Rule>;
  totals: { overdue: number; next_7: number; next_14: number; next_30: number; this_month: number };
  upcoming: Payout[]; months: Split[]; focus: Split;
}

const BLUE = '#3A6EA5';
const ALL: (Channel | 'Direct')[] = ['Airbnb', 'Booking.com', 'VRBO', 'Direct'];
const TYPE: Record<string, ChannelType> = { Airbnb: 'airbnb', 'Booking.com': 'bcom', VRBO: 'vrbo', Direct: 'direct' };
export const channelName = (c: string) => (c === 'VRBO' ? 'Vrbo' : c);
export const ruleText = (r: Rule) => `${r.days} ${r.days === 1 ? 'day' : 'days'} after ${r.from === 'check_in' ? 'check-in' : 'check-out'}`;
export const useMoney = (propertyId: number) => useLoad<Overview>(`/api/money${propertyId ? `?property_id=${propertyId}` : ''}`);

export function MoneyPage({ propertyId = 0, onOpen }: { propertyId?: number; onOpen: (tab: string, part?: string) => void }) {
  const { data, failed, load } = useMoney(propertyId);
  const [later, setLater] = useState(false);
  const [earlier, setEarlier] = useState(false);
  if (failed) return <div className={`${PAGE} flex items-center gap-3`}><p className={`${NOTE} flex-1`}>Could not read the payments just now.</p><button type="button" onClick={load} className={BTN}>Try again</button></div>;
  if (!data) return <div className={PAGE}><p role="status" className={NOTE}>Reading the payments…</p></div>;
  const cur = data.currency;
  const upcoming = data.upcoming.filter((p) => p.amount > 0);
  const sum = (ps: Payout[]) => cash(ps.reduce((s, p) => s + p.amount, 0), cur);
  const overdue = upcoming.filter((p) => p.status === 'overdue');
  const between = (from: number, to: number) => upcoming.filter((p) => p.status !== 'overdue' && p.date > nextDay(data.today, from) && p.date <= nextDay(data.today, to));
  const groups: [string, Payout[]][] = [
  ['Overdue', overdue],
  ['Next 7 days', upcoming.filter((p) => p.status !== 'overdue' && p.date <= nextDay(data.today, 7))],
  ['In 8 to 14 days', between(7, 14)], ['In 15 to 30 days', between(14, 30)]];
  const rest = between(30, 9999);
  if (later) groups.push(['Later', rest]);
  const shown = groups.filter(([, ps]) => ps.length > 0);
  const note = 'Dates follow each channel’s payout timing. They are not read from your bank.';
  const focus = ALL.filter((c) => data.focus[c] > 0).sort((a, b) => data.focus[b] - data.focus[a]);
  return (
    <div className={PAGE}>
      <Group title="Coming in" right="After fees">
        <Stats items={[{ value: cash(data.totals.next_7, cur), label: 'next 7 days' }, { value: cash(data.totals.next_14, cur), label: 'next 14 days' }, { value: cash(data.totals.next_30, cur), label: 'next 30 days' }]} />
        <Row title="Overdue" lines={[overdue.length ? 'Money that should have arrived' : 'Nothing is late']} right={cash(data.totals.overdue, cur)} />
        <Row title={`Arrived in ${monthOf(data.today)}`} right={cash(data.totals.this_month, cur)} />
      </Group>

      {shown.map(([title, ps], i) =>
      <Group key={title} title={title} right={sum(ps)} note={i === shown.length - 1 ? note : undefined}>
          {ps.map((p, n) => <PayoutRow key={`${p.booking_id}-${p.kind}-${n}`} p={p} cur={cur} house={!propertyId} />)}
        </Group>
      )}
      {shown.length === 0 && <p className={`${NOTE} mb-[22px]`}>Nothing is expected in the next 30 days.</p>}
      {rest.length > 0 && !later && <button type="button" onClick={() => setLater(true)} className={`${BTN} -mt-2 mb-[22px]`}>Show later payments, {sum(rest)}</button>}

      {(focus.length > 0 || data.months.length > 0) &&
      <Group title={`${monthOf(data.focus.month)} by channel`} right="Expected">
          {focus.length > 0 ?
        <div className="px-4 py-2.5">
              {focus.map((c) =>
          <div key={c} className="grid grid-cols-[92px_minmax(0,136px)_1fr] sm:grid-cols-[140px_minmax(0,1fr)_84px] gap-2.5 items-center h-7 text-[13px] text-[#222222]">
                  <span>{channelName(c)}</span>
                  <span className="h-3 rounded-full bg-[#F0F0F0] overflow-hidden"><span className="block h-full rounded-full" style={{ width: `${100 * data.focus[c] / data.focus[focus[0]]}%`, background: BLUE }} /></span>
                  <span className="text-right font-semibold tabular-nums">{cash(data.focus[c], cur)}</span>
                </div>
          )}
            </div> :
        <p className={`${NOTE} px-4 py-3`}>Nothing expected yet.</p>}
          {data.months.length > 0 &&
        <Row title="Earlier months" lines={['Each month by channel']} onClick={() => setEarlier(!earlier)} expanded={earlier} />}
          {earlier && data.months.map((m) =>
        <Row key={m.month} title={`${monthOf(m.month)} ${m.month.slice(0, 4)}`} right={cash(m.total, cur)}
        lines={[ALL.filter((c) => m[c]).map((c) => `${channelName(c)} ${cash(m[c], cur)}`).join(', ')]} />)}
        </Group>
      }

      <Group title="More">
        <Row title="Costs and what is left" lines={['Cleaning, supplies, repairs, monthly costs']} onClick={() => onOpen('money-costs')} />
        <Row title="When channels pay" lines={[`Airbnb ${ruleText(data.rules.Airbnb)}, Booking.com ${ruleText(data.rules['Booking.com'])}`]} onClick={() => onOpen('money-costs', 'rules')} />
      </Group>
    </div>);

}

function PayoutRow({ p, cur, house }: { p: Payout; cur: string; house: boolean }) {
  const [open, setOpen] = useState(false);
  const late = p.status === 'overdue';
  const what = { payout: '', payment: 'Paid direct. ', deposit: 'Deposit. ', balance: 'Balance. ' }[p.kind];
  return (
    <Row
      icon={<ChannelIcon type={TYPE[p.channel] || 'direct'} size={32} />} title={p.guest || 'Guest'} right={cash(p.amount, cur)}
      lines={[
      <span className={late ? 'text-[#991B1B]' : ''}>{what}{late ? 'Was due' : 'Expected'} {shortDate(p.date)}</span>,
      open && `${house ? `${p.property}. ` : ''}Stay from ${span(p.check_in, p.check_out)}`]}
      onClick={() => setOpen(!open)} expanded={open} />);

}

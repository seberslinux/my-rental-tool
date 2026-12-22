import React, { useState } from 'react';
import { Property, getRate } from '../data/properties';
import { Choice, Night, RUN_TIME, hasLowest, useAutoPricing } from './autoPricing';
import { ChannelFees } from './ChannelFees';
import { Group } from './MenuList';
import { NightsPanel } from './NightsPanel';
import { PriceRules } from './PriceRules';
import { PricingLimits } from './PricingLimits';
import { PricingNights } from './PricingNights';
import { BTN, BTN_MAIN, Confirm, NOTE, PAGE, PricingTabs, Row, Said, Stats, cash, count, date, nextDay, send, shortDate, span } from './PricingParts';

/**
 * Pricing: what is still open, what it should bring in, and who sets the
 * price. Everything that is only looked at now and then (limits, rules,
 * fees, every night) is one tap below, on its own page.
 *
 * Two things here change prices in Smoobu, automatic pricing and a night's
 * own buttons, and each says what it will do before it does it.
 */

export type PricingSection = 'rates' | 'rates-limits' | 'rates-nights' | 'rates-rules' | 'rates-fees';

interface Props {
  house: Property;
  section: PricingSection;
  onNavigate: (tab: string, anchor?: string) => void;
  /** Prices or nights changed: the calendar has to be read again. */
  onChanged: () => Promise<void>;
  onPaymentLink: (propertyId: number, from: string, to: string) => void;
}

export function RatesPage(props: Props) {
  const { house, section } = props;
  if (section === 'rates-rules') return <PriceRules propertyId={house.id} onChanged={props.onChanged} />;
  if (section === 'rates-fees') return <ChannelFees propertyId={house.id} />;
  return <WithPrices {...props} />;
}

function WithPrices(props: Props) {
  const auto = useAutoPricing(props.house.id);
  if (auto.failed && !auto.data) {
    return (
      <div className={PAGE}>
        {props.section === 'rates' && <PricingTabs value="rates" onChange={props.onNavigate} />}
        <p className={NOTE}>Could not work out the prices. <button onClick={auto.load} className="font-semibold text-[#D91C45]">Try again</button></p>
      </div>);

  }
  if (!auto.data) {
    return (
      <div className={PAGE}>
        {props.section === 'rates' && <PricingTabs value="rates" onChange={props.onNavigate} />}
        <p className={NOTE}>Working out your prices…</p>
      </div>);

  }
  if (props.section === 'rates-limits') return <PricingLimits propertyId={props.house.id} data={auto.data} onSaved={auto.load} />;
  if (props.section === 'rates-nights') return <PricingNights data={auto.data} />;
  return <Overview {...props} auto={auto} />;
}

const ABOUT: Record<Choice, string> = {
  occupancy: 'Cheaper, to fill the calendar',
  balanced: 'A little lower, surer to sell',
  revenue: 'Higher, even if some stay empty',
};

/** Open nights in a row. A sold or blocked night ends the row. */
function inRows(nights: Night[]) {
  const rows: Night[][] = [];
  for (const n of nights) {
    const row = rows[rows.length - 1];
    if (row && nextDay(row[row.length - 1].date) === n.date) row.push(n);
    else rows.push([n]);
  }
  return rows;
}

function Overview({ house, onNavigate, onChanged, onPaymentLink, auto }: Props & { auto: ReturnType<typeof useAutoPricing> }) {
  const data = auto.data!;
  const { settings, totals, currency: c } = data;
  const [asking, setAsking] = useState<Choice | 'off' | 'send' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [picked, setPicked] = useState<{ from: string; to: string; short: boolean; start: 'price' | 'short' } | null>(null);
  const now = totals.current;
  const label = (k: Choice) => data.modes.find((m) => m.key === k)?.label || k;
  const lowest = hasLowest(settings);

  // The run's own rule: a price only moves when it is 2% or more away.
  const moves = (k: Choice) => {
    let up = 0, down = 0;
    for (const n of data.nights) {
      const r = n.recommended?.[k];
      if (!r || !n.current) continue;
      if (r.rate >= n.current * 1.02) up++;
      else if (r.rate <= n.current * 0.98) down++;
    }
    return `About ${count(up + down, 'night')} would change: ${up} up, ${down} down.`;
  };
  const limits = [
    settings.floor ? `never below ${cash(settings.floor, c)}${Object.keys(settings.floors).length ? ', or the month’s own lowest price' : ''}` : 'never below each month’s lowest price',
    settings.ceiling ? `never above ${cash(settings.ceiling, c)}` : '',
    `at most ${settings.max_step}% a day`].filter(Boolean).join(', ');

  const run = async (call: () => ReturnType<typeof send>, said: (r: any) => string) => {
    setBusy(true); setError(''); setDone('');
    const r = await call();
    setBusy(false);
    setAsking(null);
    if (r.error) setError(r.error); else setDone(said(r));
    await auto.load();
  };
  const setMode = (mode: Choice | 'off') => run(
    () => send(`/api/properties/${house.id}/auto-pricing`, 'PUT', { ...settings, mode }),
    () => mode === 'off' ? 'Automatic pricing is off. Your prices stay as they are.' : `Automatic pricing is on. The first prices go to Smoobu at ${RUN_TIME}.`);
  const sendNow = () => run(
    () => send(`/api/properties/${house.id}/auto-pricing/run`, 'POST'),
    (r) => { onChanged(); return `Sent to Smoobu: ${count(r.changed, 'night')} changed, ${r.up} up, ${r.down} down.`; });

  const against = (k: Choice) => {
    const n = totals[k].nights - now.nights, m = totals[k].money - now.money;
    const nights = n === 0 ? 'Same nights' : `${count(Math.abs(n), n > 0 ? 'more night' : 'fewer night')}`;
    return `${nights}, ${m === 0 ? 'same money as' : `${cash(Math.abs(m), c)} ${m > 0 ? 'more' : 'less'} against`} today`;
  };

  const rows = inRows(data.nights);
  const lastNight = data.nights.length ? data.nights[data.nights.length - 1].date : '';
  const few = data.open_nights - data.priced_nights;
  const latest = data.changes[0];

  return (
    <div className={PAGE}>
      <PricingTabs value="rates" onChange={onNavigate} />

      <Group title={`Next ${settings.horizon} days`} note={few > 0 ? `${count(few, 'open night')} ${few === 1 ? 'has' : 'have'} too few competitor prices to judge, so ${few === 1 ? 'it is' : 'they are'} not counted here.` : undefined}>
        <Stats items={[
        { value: String(data.open_nights), label: 'nights open' },
        { value: String(now.nights), label: 'likely to sell' },
        { value: cash(now.money, c), label: 'expected at today’s prices' }]} />
      </Group>

      <Said error={error} done={done} />
      <Group
        title="Automatic pricing"
        right={<span className={`text-[12px] font-semibold px-2 py-[3px] rounded-[6px] ${settings.mode === 'off' ? 'bg-[#F0F0F0] text-[#5A5A5A]' : 'bg-[#EAF4F0] text-[#0B5C47]'}`}>{settings.mode === 'off' ? 'Off' : 'On'}</span>}
        note={settings.mode === 'off' ? 'Choosing one asks you to confirm first. It then updates open nights in Smoobu every morning.' : `New prices go to Smoobu every morning at ${RUN_TIME}. Booked and blocked nights are never changed.`}>
        {data.modes.map((m) => {
          const on = settings.mode === m.key;
          return (
            <div key={m.key}>
              <Row
                title={m.label}
                lines={[ABOUT[m.key], `About ${count(totals[m.key].nights, 'night')}, ${cash(totals[m.key].money, c)}`, against(m.key)]}
                right={<button type="button" disabled={busy} onClick={() => setAsking(on ? 'off' : m.key)} className={BTN}>{on ? 'Switch off' : 'Choose'}</button>} />
              {on && asking !== 'off' && asking !== 'send' &&
              <div className="px-4 pb-3.5"><button type="button" disabled={busy} onClick={() => setAsking('send')} className={BTN}>Send prices now</button></div>
              }
              {asking === m.key &&
              <div className="px-4 pb-3.5">
                  {lowest ?
                <Confirm
                  title={settings.mode === 'off' ? `Switch on “${m.label}”?` : `Change from “${label(settings.mode as Choice)}” to “${m.label}”?`}
                  text={<>From {RUN_TIME} it sends new prices to Smoobu every morning, without asking again. {moves(m.key)} Your limits: {limits}.</>}
                  action={settings.mode === 'off' ? 'Switch on' : 'Change'}
                  busy={busy} onYes={() => setMode(m.key)} onNo={() => setAsking(null)} /> :
                <Confirm
                  title="Set a lowest price first"
                  text="Automatic pricing needs to know what it may never go below."
                  action="Set limits" onYes={() => onNavigate('rates-limits')} onNo={() => setAsking(null)} />}
                </div>
              }
              {on && asking === 'off' &&
              <div className="px-4 pb-3.5">
                  <Confirm title="Switch automatic pricing off?" text="Your prices stay as they are now. Nothing more is sent until you switch it on again."
                action="Switch off" busy={busy} onYes={() => setMode('off')} onNo={() => setAsking(null)} />
                </div>
              }
              {on && asking === 'send' &&
              <div className="px-4 pb-3.5">
                  <Confirm title="Send new prices to Smoobu now?" text={<>{moves(m.key)} Your limits: {limits}.</>}
                action="Send now" busy={busy} onYes={sendNow} onNo={() => setAsking(null)} />
                </div>
              }
            </div>);

        })}
      </Group>

      {rows.length > 0 &&
      <Group title="Next open nights">
          {rows.slice(0, 3).map((row) => {
          const from = row[0].date, to = row[row.length - 1].date;
          const prices = row.map((n) => n.current).filter((x): x is number => x != null);
          const low = prices.length ? Math.min(...prices) : null;
          const min = getRate(house.id, new Date(`${from}T00:00:00`))?.minStay || 1;
          // A row that runs to the edge of what was read may go on past it.
          const short = min > row.length && row.length <= 6 && to < lastNight;
          const first = row.find((n) => n.recommended);
          return (
            <Row
              key={from}
              title={span(from, to, true)}
              right={low == null ? 'No price' : `${cash(low, c)}${Math.max(...prices) > low ? '+' : ''}`}
              lines={short ? [
              row.length === 1 ? 'One night between two stays' : `${row.length} nights between two stays`,
              `Your minimum is ${min} nights, so nobody can book ${row.length === 1 ? 'it' : 'them'}`] :
              [
              first && first.ours_total != null && first.market != null && `${data.conversion.stay} nights from ${shortDate(first.date)}: you ${cash(first.ours_total, c)}, they ask ${cash(first.market, c)}`,
              first && first.current_chance != null && `About ${Math.round(first.current_chance * 10)} in 10 chance to sell`,
              !first && 'Too few competitor prices to compare']}>
                <div className="flex flex-wrap gap-2">
                  {short && <button type="button" onClick={() => setPicked({ from, to, short, start: 'short' })} className={BTN_MAIN}>Allow {count(row.length, 'night')}</button>}
                  {!short && row.length > 1 && <button type="button" onClick={() => onNavigate('rates-nights')} className={BTN}>See prices</button>}
                  <button type="button" onClick={() => setPicked({ from, to, short, start: 'price' })} className={BTN}>Change price</button>
                </div>
              </Row>);

        })}
          <Row title={`All ${count(data.open_nights, 'open night')}`} onClick={() => onNavigate('rates-nights')} />
        </Group>
      }

      <Group title="Your settings">
        <Row title="Automatic pricing limits" lines={['Lowest price per month, biggest daily change']} onClick={() => onNavigate('rates-limits')} />
        <Row title="Price rules" lines={['Weekday, weekend, holidays, last minute']} onClick={() => onNavigate('rates-rules')} />
        <Row title="Fees and channel prices" lines={['Airbnb, Booking.com and Vrbo']} onClick={() => onNavigate('rates-fees')} />
        <Row title="Changes sent" lines={[latest ? `Last run: ${date(latest.changed_at)}` : 'Automatic pricing has not changed anything yet']} onClick={() => onNavigate('rates-nights', 'changes')} />
      </Group>

      {picked &&
      <NightsPanel
        key={`${picked.from}:${picked.start}`}
        property={house} from={picked.from} to={picked.to} wholeGap={picked.short} start={picked.start}
        onClose={() => setPicked(null)}
        onChanged={async () => { await onChanged(); await auto.load(); }}
        onPaymentLink={onPaymentLink} />
      }
    </div>);

}

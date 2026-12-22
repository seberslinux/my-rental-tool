import React, { useState } from 'react';
import { Group } from './MenuList';
import type { Analysis, Period } from './PeerAnalysis';
import { Chips, NOTE, PAGE, Row, Table, cash, count, date, monthOf, span, nextDay } from './PricingParts';
import { PropertyPeers, competitorRows, daysAhead, shortName } from './peersShared';

/** What the competitors sold since they are being followed, and what we did. */

const ahead = (n: number | null) => n === 0 ? 'the same day' : `${daysAhead(n)} ahead`;

type By = 'week' | 'month' | 'season';

export function PeersSales({ p, a }: { p: PropertyPeers; a?: Analysis }) {
  const [by, setBy] = useState<By>('month');
  const [all, setAll] = useState(false);
  const [more, setMore] = useState(false);
  if (!a || !a.total.bookings) return <div className={PAGE}><p className={NOTE}>No sales seen yet. They show from the second time the calendars are read.</p></div>;
  const c = a.currency;
  const est = (x: Period) => x.revenue == null ? '–' : `${x.estimated ? 'about ' : ''}${cash(x.revenue, c)}`;
  const houses = competitorRows(p, a);
  const them = houses.filter((h) => !h.l.is_own).length;
  const own = houses.find((h) => h.l.is_own && h.s) || houses.find((h) => h.l.is_own);
  // Several listings can be ours; the sales are the house's, so one row.
  const list = houses.filter((h) => !h.l.is_own || h === own);

  const periods: { key: string; name: string; it: Period; you?: Period }[] =
  by === 'week' ? a.weeks.map((w) => ({ key: w.week, name: span(w.week, nextDay(w.week, 6)).replace(/([A-Z][a-z]{2})[a-z]+/g, '$1'), it: w, you: w.you })) :
  by === 'month' ? a.months.map((m) => ({ key: m.month, name: monthOf(m.month).slice(0, 3), it: m, you: m.you })) :
  a.seasons.map((s) => ({ key: s.season, name: s.season, it: s, you: s.you }));
  const detail = (who: string, x?: Period) => !x || !x.bookings ? `${who}: nothing sold.` :
  `${who}: ${count(x.bookings, 'booking')}, ${est(x)}${x.median_lead_days == null ? '' : `, booked ${ahead(x.median_lead_days)}`}.`;

  const sales = a.weeks.flatMap((w) => w.sales);
  const shown = sales.slice(0, more ? 60 : 4);

  return (
    <div className={PAGE}>
      <Group title={a.since ? `Since ${date(a.since)}` : 'So far'} note={`“They” is all ${count(them, 'house')} together.`}>
        <Table cols="1fr 1.4fr 1fr" head={['', 'They', 'You']} rows={([
        ['Bookings', (x) => String(x.bookings)],
        ['Nights', (x) => String(x.nights)],
        ['Income', (x) => est(x).replace(/^a/, 'A')],
        ['Average night', (x) => cash(x.avg_nightly, c)],
        ['Booked ahead', (x) => daysAhead(x.median_lead_days).replace(/^s/, 'S')]] as [string, (x: Period) => string][]).
        map(([name, f]) => ({ key: name, cells: [name, f(a.total), a.you ? f(a.you) : '–'] }))} />
      </Group>

      <h2 className="text-[15px] font-semibold text-[#222222] mb-3">{by === 'week' ? 'Nights sold, by week of booking' : `Nights sold, by ${by} of stay`}</h2>
      <Chips label="Group by" className="mb-3" options={[['week', 'Week'], ['month', 'Month'], ['season', 'Season']]} value={by} onChange={setBy} />
      <Group note="Tap a line for bookings, income and who sold most.">
        <Table key={by} cols={by === 'month' ? '.8fr 1.2fr .8fr 1.1fr 1.1fr' : '1.5fr .9fr .7fr 1.1fr 1fr'} head={['', by === 'month' ? 'Their nights' : 'Theirs', 'Yours', 'Their price', 'Yours']} rows={periods.map((x) => ({
          key: x.key,
          cells: [x.name, x.it.nights, x.you?.nights ?? 0, cash(x.it.avg_nightly, c), cash(x.you?.avg_nightly, c)],
          more: <>{detail('They', x.it)}<br />{detail('You', x.you)}{x.it.top_listing && <><br />Sold most: {x.it.top_listing.name}, {count(x.it.top_listing.nights, 'night')}.</>}</>,
        }))} />
      </Group>

      <Group title="House by house" note="Tap a house for more, and for its page on Airbnb.">
        <Table cols="1.8fr 1fr .8fr 1fr" head={['House', 'Bookings', 'Nights', 'A night']} rows={list.slice(0, all ? undefined : 7).map(({ l, s, taken, leader }) => ({
          key: String(l.id), mine: l.is_own,
          cells: [l.is_own ? 'You' : shortName(l.name), s?.bookings ?? 0, s?.nights ?? 0, cash(s?.avg_nightly, c)],
          more: <>
              {taken == null ? '' : `${taken}% of the next 30 days taken. `}
              {s && s.bookings ? `Sold for ${est(s)}, booked ${ahead(s.median_lead_days)}. ` : 'Nothing sold yet. '}
              {leader && 'One of the most expensive. '}
              <a href={l.url} target="_blank" rel="noreferrer" className="font-semibold text-[#D91C45] whitespace-nowrap">Open on Airbnb</a>
            </>,
        }))} />
        {!all && list.length > 7 && <Row title={`Show all ${list.length} houses`} onClick={() => setAll(true)} />}
      </Group>

      <Group title="Newest sales">
        {shown.map((s, i) =>
        <Row key={i} title={s.own ? `You${s.channel ? `, ${({ airbnb: 'Airbnb', booking: 'Booking.com', vrbo: 'Vrbo' } as Record<string, string>)[s.channel] || s.channel}` : ''}` : s.name}
        lines={[`${span(s.check_in, s.check_out)}, ${count(s.nights, 'night')}${s.lead_days == null ? '' : s.lead_days === 0 ? ', booked the same day' : `, ${count(s.lead_days, 'day')} ahead`}`, s.leader && 'One of the most expensive']}
        right={s.nightly == null ? 'No price' : `${s.estimated ? '~' : ''}${cash(s.nightly, c)}`} />
        )}
        {shown.length === 0 && <Row title="None in the last weeks" />}
        {!more && sales.length > shown.length && <Row title={`Show ${Math.min(60, sales.length)} sales`} onClick={() => setMore(true)} />}
      </Group>
      <p className={NOTE}>
        Prices are what a guest pays a night with cleaning, before Airbnb’s service fee. Yours count Airbnb and Booking.com, not direct bookings or stays of
        28 nights and more. “About” and ~ mean a competitor’s nearest price was used. The most expensive houses are not in the averages.
      </p>
    </div>);

}

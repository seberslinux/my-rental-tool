import React, { useState } from 'react';
import { AutoData, Choice, Night } from './autoPricing';
import { Group } from './MenuList';
import { BTN, NOTE, PAGE, Row, cash, count, date, monthOf } from './PricingParts';

const NAMES: [Choice, string][] = [['occupancy', 'Most nights'], ['balanced', 'Balanced'], ['revenue', 'Most money']];

/** Every open night: your price, the competitors', and the three choices. */
export function PricingNights({ data }: { data: AutoData }) {
  const [all, setAll] = useState(false);
  const [allChanges, setAllChanges] = useState(false);
  const { currency: c, conversion: v } = data;
  const nights = data.nights.slice(0, all ? undefined : 14);
  const months = new Map<string, Night[]>();
  for (const n of nights) months.set(n.date.slice(0, 7), [...(months.get(n.date.slice(0, 7)) || []), n]);
  const changes = data.changes.slice(0, allChanges ? undefined : 4);

  return (
    <div className={PAGE}>
      <p className={`${NOTE} -mt-3 mb-[22px]`}>Your rate, before channel fees. Booked and blocked nights are never changed.</p>
      {[...months].map(([key, list]) =>
      <Group key={key} title={monthOf(key)}>
          {list.map((n) =>
        <div key={n.date} className="px-4 py-3.5">
              <div className="flex justify-between text-[15px] font-semibold text-[#222222] tabular-nums"><span>{date(n.date, true)}</span><span>{cash(n.current, c)}</span></div>
              {n.recommended ?
          <>
                  <p className="text-[13px] leading-[18px] text-[#666666] mt-0.5">
                    {v.stay} nights: you {cash(n.ours_total, c)}, competitors {cash(n.market, c)}<br />
                    {n.fullness}% of competitors full, {count(n.lead || 0, 'day')} away
                    {n.target != null && data.settings.mode !== 'off' && <><br />Next run: {cash(n.target, c)}</>}
                  </p>
                  <div className="flex gap-2.5 mt-2.5 px-3 py-2.5 bg-[#F7F7F7] rounded-[8px] tabular-nums">
                    {NAMES.map(([k, name]) =>
              <div key={k} className="flex-1 min-w-0">
                        <p className="text-[12px] text-[#666666]">{name}</p>
                        <p className="text-[14px] font-semibold text-[#222222]">{cash(n.recommended![k].rate, c)}</p>
                        <p className="text-[12px] text-[#666666]">{Math.round(n.recommended![k].chance * 100)}% chance</p>
                      </div>
              )}
                  </div>
                </> :
          <p className="text-[13px] leading-[18px] text-[#666666] mt-0.5">{n.skip === 'floor above ceiling' ? 'Your lowest price is above your highest price' : 'Too few competitor prices to compare'}</p>
          }
            </div>
        )}
        </Group>
      )}
      {data.nights.length === 0 && <p className={`${NOTE} mb-[22px]`}>No open nights in the next {data.settings.horizon} days.</p>}
      {!all && data.nights.length > nights.length &&
      <button type="button" onClick={() => setAll(true)} className={`${BTN} -mt-2 mb-[22px]`}>Show all {data.nights.length} nights</button>
      }

      <div id="changes" className="scroll-mt-4">
        <Group title="Changes sent" right={data.changes[0] ? date(data.changes[0].changed_at) : undefined}>
          {changes.map((x, i) => <Row key={i} title={date(x.date, true)} lines={[x.changed_at.slice(0, 10) !== data.changes[0].changed_at.slice(0, 10) && `Sent ${date(x.changed_at)}`]} right={`${cash(x.old_price, c)} to ${cash(x.new_price, c)}`} />)}
          {changes.length === 0 && <Row title="Nothing sent yet" lines={['Prices automatic pricing sends to Smoobu are listed here']} />}
        </Group>
        {!allChanges && data.changes.length > changes.length &&
        <button type="button" onClick={() => setAllChanges(true)} className={`${BTN} -mt-2 mb-[22px]`}>Show all changes</button>
        }
      </div>
      <p className={NOTE}>
        How it compares: guests look at the price of the whole stay, so yours is {v.stay} nights at your rate{v.markup ? ` plus the ${v.markup}% Airbnb adds` : ''} and
        your {cash(v.cleaning, c)} cleaning. Theirs is the middle price for the nearest similar stay with their own cleaning
        {v.competitors_cleaning != null ? ` (about ${cash(v.competitors_cleaning, c)})` : ''}, without the most expensive houses. The chances are estimates.
      </p>
    </div>);

}

import React, { useEffect, useState } from 'react';
import { apiGet } from '../data/session';

/**
 * Website: who visits scarboroughgetaways.com, where they come from, and
 * what that brings in bookings.
 *
 * From the app's own visitor counter (src/services/site-analytics.js): no
 * cookies and no banner, so every visitor is counted. A visitor counts
 * once a day; "where from" is the site, app or ad link of their first page.
 */

interface Report {
  from: string; to: string;
  totals: {
    visitors: number; pageviews: number; book_clicks: number; picked_dates: number; started_payment: number;
    enquiries: number; bookings: number; booked_value: number; conversion: number | null;
  };
  days: { day: string; visitors: number }[];
  sources: { source: string; visitors: number; book_clicks: number; bookings: number }[];
  unmatched_bookings: number;
  pages: { path: string; views: number; visitors: number }[];
  campaigns: { source: string; campaign: string; visitors: number }[];
}

const CARD = 'bg-white rounded-[12px] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.03)]';
const PERIODS = [7, 30, 90];
const PAGE_NAMES: Record<string, string> = {
  '/': 'Home',
  '/the-scarborough-loft/': 'Scarborough Loft',
  '/hill-top-lodge/': 'Hilltop Lodge',
  '/book/the-loft': 'Loft booking page',
  '/book/hill-top-lodge': 'Lodge booking page',
};
const money = (n: number) => `R${Math.round(n).toLocaleString('en-ZA')}`;
const short = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });

function Tile({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className={`${CARD} px-4 py-3`}>
      <div className="text-[12px] text-[#717171]">{label}</div>
      <div className="text-[20px] font-semibold text-[#222222] tabular-nums">{value}</div>
      {sub && <div className="text-[12px] text-[#717171] mt-0.5">{sub}</div>}
    </div>);
}

/** Visitors per day as bars; the busiest day is full height. */
function Bars({ days }: { days: Report['days'] }) {
  const top = Math.max(1, ...days.map((d) => d.visitors));
  return (
    <div>
      <div className="flex items-end gap-[2px] h-[96px]" role="img" aria-label="Visitors per day">
        {days.map((d) =>
          <div key={d.day} className="flex-1 bg-[#FF385C] rounded-t-[2px] min-h-[2px] opacity-90"
            style={{ height: `${Math.max(2, (d.visitors / top) * 100)}%` }}
            title={`${short(d.day)}: ${d.visitors} visitor${d.visitors === 1 ? '' : 's'}`} />
        )}
      </div>
      <div className="flex justify-between text-[11px] text-[#717171] mt-1">
        <span>{short(days[0].day)}</span><span>{short(days[days.length - 1].day)}</span>
      </div>
    </div>);
}

export function WebsitePage() {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    apiGet<Report>(`/api/website-analytics?days=${days}`).then(setReport).catch(() => setError('Could not load the website numbers.'));
  }, [days]);

  const t = report?.totals;
  return (
    <div className="px-4 py-4 space-y-4 max-w-[860px] mx-auto">
      <div className="flex bg-[#F0F0F0] rounded-[10px] p-1">
        {PERIODS.map((p) =>
          <button key={p} onClick={() => setDays(p)}
            className={`flex-1 h-[34px] rounded-[8px] text-[14px] font-medium ${days === p ? 'bg-white shadow-sm text-[#222222]' : 'text-[#717171]'}`}>
            Last {p} days
          </button>
        )}
      </div>

      {error && <p className="text-[14px] text-[#991B1B]">{error}</p>}
      {!report && !error && <p className="text-[14px] text-[#717171]">Loading…</p>}

      {report && t &&
      <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Tile label="Visitors" value={t.visitors} sub={`${t.pageviews} pages viewed`} />
            <Tile label="Looked at dates" value={t.book_clicks} sub={`${t.picked_dates} picked dates`} />
            <Tile label="Booked on the website" value={t.bookings} sub={t.bookings ? money(t.booked_value) : undefined} />
            <Tile label="Visitors who booked" value={t.conversion == null ? '—' : `${t.conversion}%`} sub={`${t.enquiries} WhatsApp or email`} />
          </div>

          {t.visitors === 0 ?
        <div className={`${CARD} p-4 text-[14px] text-[#484848]`}>
              No visits counted in these days yet. Counting starts once the website update is live.
            </div> :
        <>
              <div className={`${CARD} p-4`}>
                <div className="text-[14px] font-semibold text-[#222222] mb-3">Visitors per day</div>
                <Bars days={report.days} />
              </div>

              <div className={`${CARD} p-4`}>
                <div className="text-[14px] font-semibold text-[#222222] mb-1">Where visitors came from</div>
                <div className="text-[12px] text-[#717171] mb-2">The site, app or ad link that brought them, from their first page.</div>
                <table className="w-full text-[14px]">
                  <thead>
                    <tr className="text-[12px] text-[#717171] text-left">
                      <th className="font-normal py-1">Source</th>
                      <th className="font-normal py-1 text-right">Visitors</th>
                      <th className="font-normal py-1 text-right">Looked at dates</th>
                      <th className="font-normal py-1 text-right">Booked</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.sources.map((s) =>
                  <tr key={s.source} className="border-t border-[#F0F0F0]">
                        <td className="py-2 text-[#222222]">{s.source}</td>
                        <td className="py-2 text-right tabular-nums">{s.visitors}</td>
                        <td className="py-2 text-right tabular-nums">{s.book_clicks}</td>
                        <td className={`py-2 text-right tabular-nums ${s.bookings ? 'font-semibold text-[#008A05]' : ''}`}>{s.bookings}</td>
                      </tr>
                  )}
                  </tbody>
                </table>
                {report.unmatched_bookings > 0 &&
              <p className="text-[12px] text-[#717171] mt-2">
                    {report.unmatched_bookings} website booking{report.unmatched_bookings === 1 ? '' : 's'} came from a visit we didn't see, for example a link opened on another device.
                  </p>
              }
              </div>

              <div className="grid md:grid-cols-2 gap-4">
                <div className={`${CARD} p-4`}>
                  <div className="text-[14px] font-semibold text-[#222222] mb-2">Top pages</div>
                  {report.pages.map((p) =>
                <div key={p.path} className="flex justify-between py-1.5 border-t border-[#F0F0F0] first:border-0 text-[14px]">
                      <span className="text-[#222222] truncate pr-3">{PAGE_NAMES[p.path] || p.path}</span>
                      <span className="tabular-nums text-[#484848] whitespace-nowrap">{p.views} views</span>
                    </div>
                )}
                </div>
                <div className={`${CARD} p-4`}>
                  <div className="text-[14px] font-semibold text-[#222222] mb-2">Campaigns</div>
                  {report.campaigns.length === 0 ?
                <p className="text-[13px] text-[#717171]">
                      None yet. Add <span className="font-mono text-[12px]">?utm_source=instagram&amp;utm_campaign=summer</span> to a link in a post or ad to see it here.
                    </p> :
                report.campaigns.map((c) =>
                <div key={`${c.source}-${c.campaign}`} className="flex justify-between py-1.5 border-t border-[#F0F0F0] first:border-0 text-[14px]">
                      <span className="text-[#222222] truncate pr-3">{c.campaign} <span className="text-[#717171]">· {c.source}</span></span>
                      <span className="tabular-nums text-[#484848]">{c.visitors}</span>
                    </div>
                )}
                </div>
              </div>
            </>
        }
          <p className="text-[12px] text-[#717171]">
            Counted by the app itself, without cookies. A visitor counts once a day. Bots are left out.
          </p>
        </>
      }
    </div>);
}

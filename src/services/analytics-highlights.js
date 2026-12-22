/**
 * What stands out in a period, as facts. The page puts them into words.
 *
 * Small numbers are left alone: a few arrivals say nothing about which
 * days guests prefer.
 */

const MIN_ARRIVALS = 10;
const QUIET_PCT = 40;
const STEADY_PCT = 5;

const yearBefore = (key) => `${Number(key.slice(0, 4)) - 1}${key.slice(4)}`;
const change = (now, before) => Math.round((100 * (now - before)) / before);

/**
 * months:    [{ month: 'YYYY-MM', total }] of the period, by arrival month
 * prior:     the same for the year before
 * occupancy: [{ month, occupancy_rate }], one per house and month
 * arrivals:  [{ day: 0-6, bookings_starting }], Sunday first
 * houses:    how many houses the occupancy is spread over
 */
function highlights({ months, prior, occupancy, arrivals, houses, today }) {
  const now = today.slice(0, 7);
  const before = new Map(prior.map((m) => [m.month, m.total]));
  const income = new Map(months.map((m) => [m.month, m.total]));
  const out = [];

  // The newest month most of which is known: this one from the 16th.
  const known = months.map((m) => m.month).filter((k) => k < now || (k === now && Number(today.slice(8, 10)) > 15));
  const key = known[known.length - 1];
  if (key && before.get(yearBefore(key)) > 0) {
    const last = before.get(yearBefore(key));
    const pct = change(income.get(key), last);
    out.push({ kind: 'month', month: key, total: income.get(key), last_year: last, change_pct: Math.abs(pct) < STEADY_PCT ? 0 : pct });
  }

  // The longest run of quiet months, all of them over.
  const fullness = (k) => {
    const sum = occupancy.filter((o) => o.month === k).reduce((s, o) => s + o.occupancy_rate, 0);
    return houses ? sum / houses : 0;
  };
  let run = [];
  let best = [];
  for (const { month } of months) {
    run = month < now && fullness(month) < QUIET_PCT ? [...run, month] : [];
    if (run.length > best.length) best = run;
  }
  // Quiet all the way through is not something that stands out.
  if (best.length && best.length < months.filter((m) => m.month < now).length) {
    const total = best.reduce((s, k) => s + income.get(k), 0);
    const last = best.reduce((s, k) => s + (before.get(yearBefore(k)) || 0), 0);
    // Few nights but more money than last year is not a weak spell.
    if (last <= 0 || total <= last) out.push({
      kind: 'quiet', from: best[0], to: best[best.length - 1], total,
      change_pct: last > 0 ? change(total, last) : null,
      occupancy: Math.round(best.reduce((s, k) => s + fullness(k), 0) / best.length),
    });
  }

  const all = arrivals.reduce((s, d) => s + d.bookings_starting, 0);
  if (all >= MIN_ARRIVALS) {
    const top = [...arrivals].sort((a, b) => b.bookings_starting - a.bookings_starting).slice(0, 2);
    const both = top[0].bookings_starting + top[1].bookings_starting;
    // Two days in seven are 29% of an even spread.
    if (both / all >= 0.35) out.push({ kind: 'arrivals', days: top.map((d) => d.day), count: both, of: all });
  }
  return out;
}

module.exports = { highlights };

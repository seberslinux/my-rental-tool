/**
 * "How you are doing", in Claude's words, once a day.
 *
 * Claude is handed the comparison `outlook` worked out and writes it as a
 * headline and two short paragraphs. It decides nothing: the figures and
 * the suggestions below it on Home come from rules. Its text is checked
 * before it is kept. A number that was not in what it was given means the
 * text is thrown away and the rule-written one is shown instead, because
 * a wrong figure on the front page is worse than plain wording.
 *
 * Written before breakfast for whoever has opened Home in the past week,
 * and otherwise on the first visit of the day. One request a day either
 * way. No guest names or messages are in it.
 */

const { getAll, getOne, run } = require('../db/database');
const ai = require('./ai-assist');
const { outlook, inWords } = require('./outlook');

const SYSTEM = `You write a few sentences for the owner of a small holiday rental business, who reads them on a phone each morning. The question they answer is: how are we doing, compared with last year and with similar places?

Use only the figures you are given, exactly as written. Do no sums of your own and never invent a number. "booked" is nights booked now for that month; "last_year" is how many were booked for the same month at this same date last year, so the two compare fairly. "verdict" is the conclusion: "same" means the difference is too small to mean anything, so say they are about the same. "own_pct" and "similar_pct" are how full the house and similar places on Airbnb are. "income" is this year so far against the same days last year.

A month further away is always emptier than a near one. Never call a month slow, weak or worrying only because it is empty: say so only when it is behind last year. Being emptier than similar places while level with last year is worth mentioning calmly.

Answer in plain text, in this shape:
- First line: the conclusion in one short sentence, under 60 characters. If one month goes the other way, say so, as in "You are ahead of last year, except in May."
- A blank line, then one or two short paragraphs, under 70 words in all.

Do not suggest price changes or other actions; the app lists those separately. No greeting, no headings, no bullet points, no exclamation marks.`;

const scopeKey = (ids) => [...ids].sort((a, b) => a - b).join(',');

/** What Claude is told: the comparison, without ids or the suggestions. */
function factsFor(o) {
  const strip = (m) => ({ month: m.month, booked: m.booked, last_year: m.last_year, difference: m.difference, verdict: m.verdict });
  return {
    all_houses: { next_three_months: { ...o.last_year.overall }, months: o.last_year.months.map(strip) },
    houses: o.last_year.houses.map((h) => ({ name: h.name, months: h.months.map(strip) })),
    income: o.income ? { change_pct: o.income.change_pct, direction: o.income.direction } : null,
    similar_places: o.similar.map((h) => ({
      house: h.name,
      months: h.months.map((m) => ({ month: m.month, own_pct: m.own_pct, similar_pct: m.similar_pct })),
    })),
  };
}

const numbersIn = (s) => (String(s).match(/\d+(?:[ ,\u00a0]\d{3})*(?:\.\d+)?/g) || []).map((n) => Number(n.replace(/[ ,\u00a0]/g, '')));

/** Claude's answer as headline and text, or null when it cannot be trusted. */
function checked(answer, facts) {
  const [headline, ...rest] = String(answer).trim().split('\n');
  const text = rest.join('\n').trim();
  if (!headline || headline.length > 90 || !text || text.length > 900) return null;
  const known = new Set(numbersIn(JSON.stringify(facts)));
  if (numbersIn(`${headline}\n${text}`).some((n) => !known.has(n))) return null;
  return { headline: headline.replace(/^[#*\s]+|[*\s]+$/g, ''), text: text.replace(/\*\*/g, '') };
}

/** Today's text for these properties, if Claude has written one. */
async function stored(ids, today) {
  const row = await getOne('SELECT headline, body, created_at FROM home_summaries WHERE scope = $1 AND day = $2', [scopeKey(ids), today]);
  return row ? { headline: row.headline, text: row.body, at: row.created_at, by: 'claude' } : null;
}

/** Somebody looked, so tomorrow's is worth writing before they do. */
const seen = (ids) => run('UPDATE home_summaries SET seen_at = NOW() WHERE scope = $1', [scopeKey(ids)]);

const byRule = (o) => ({ ...inWords({ lastYear: o.last_year, similar: o.similar }), at: null, by: 'rules' });

// One attempt per set of houses every half hour, so a failing key or a
// page left open cannot turn into a request on every visit.
const tried = new Map();
const RETRY_MS = 30 * 60_000;

async function write(ids, { today = new Date().toISOString().slice(0, 10), o = null, force = false } = {}) {
  const have = await stored(ids, today);
  if (have) return have;
  const current = o || await outlook(ids, today);
  const key = `${scopeKey(ids)}:${today}`;
  if (!ai.available() || (!force && Date.now() - (tried.get(key) || 0) < RETRY_MS)) return byRule(current);
  tried.clear();
  tried.set(key, Date.now());

  const facts = factsFor(current);
  const answer = await ai.ask({ system: SYSTEM, prompt: `<figures>\n${JSON.stringify(facts, null, 1)}\n</figures>\n\nWrite this morning's summary.`, effort: 'medium' });
  const good = checked(answer, facts);
  if (!good) {
    console.error('Home summary: thrown away, it did not match the figures.');
    return byRule(current);
  }
  await run(
    `INSERT INTO home_summaries (scope, day, headline, body, facts, created_at, seen_at) VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
     ON CONFLICT (scope) DO UPDATE SET day = EXCLUDED.day, headline = EXCLUDED.headline, body = EXCLUDED.body,
       facts = EXCLUDED.facts, created_at = NOW()`,
    [scopeKey(ids), today, good.headline, good.text, JSON.stringify(facts)]
  );
  return stored(ids, today);
}

/** Before breakfast: for everybody who opened Home in the past week. */
async function writeForToday() {
  if (!ai.available()) return 0;
  let n = 0;
  for (const r of await getAll("SELECT scope FROM home_summaries WHERE seen_at > NOW() - INTERVAL '7 days'")) {
    try {
      const s = await write(r.scope.split(',').map(Number), { force: true });
      if (s.by === 'claude') n++;
    } catch (err) { console.error('Home summary failed:', err.message); }
  }
  return n;
}

module.exports = { write, writeForToday, stored, seen, byRule, factsFor, checked, SYSTEM };

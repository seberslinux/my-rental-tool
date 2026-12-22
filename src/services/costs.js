/**
 * What is left of a month once the houses have been paid for.
 *
 * Income is what is kept after channel fees, night by night, as Business
 * and Analytics count it (revenue.js). Costs come from where each is
 * already kept, so nothing is typed twice:
 *
 * - cleaning: every cleaning planned or done with a cleaner on it, at that
 *   cleaner's rate. Not only the ones ticked off in the app: a cleaner who
 *   does not use it is paid all the same.
 * - repairs: the cost noted on a repair, in the month it was fixed.
 * - one-off costs: the `expenses` ledger.
 * - monthly costs: `property_costs`, one amount per house and name. They
 *   carry no dates, so the amount as it is now counts in every month.
 */

const { getAll, getOne, run } = require('../db/database');
const { FEE_COLUMNS } = require('./channel-fees');
const { bulkConvert, bulkConvertExpenses, getDisplayCurrency } = require('./exchange-rates');
const { STILL_ON_SQL } = require('./job-life');
const { revenueInWindow } = require('./revenue');

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const round = (n) => Math.round(n * 100) / 100;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Which line a one-off cost belongs to. Anything else is "Other costs". */
const LINE = {
  cleaning: 'cleaning', supplies: 'supplies', laundry: 'supplies', 'repair & maintenance': 'repairs', repairs: 'repairs', improvements: 'repairs',
};
const LINES = [['cleaning', 'Cleaning'], ['supplies', 'Supplies and laundry'], ['repairs', 'Repairs'], ['monthly', 'Monthly costs'], ['other', 'Other costs']];

const monthAfter = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
};

/** One month: kept after fees, each kind of cost with what is in it, and what is left. */
async function month(propertyIds, key) {
  if (!MONTH.test(key || '')) throw fail('The month looks like 2026-12');
  const from = `${key}-01`;
  const to = monthAfter(key);
  const mine = [propertyIds, from, to];
  const [bookings, jobs, repairs, ledger, monthly, currency] = await Promise.all([
    getAll(
      `SELECT b.property_id, b.check_in, b.check_out, b.status, b.platform, b.total_price, b.price_per_night, b.length_of_stay,
              b.currency, b.commission, ${FEE_COLUMNS}
         FROM bookings b JOIN properties p ON p.id = b.property_id
        WHERE b.status = 'confirmed' AND ($1::int[] IS NULL OR b.property_id = ANY($1::int[])) AND b.check_out > $2 AND b.check_in < $3`, mine),
    getAll(
      `SELECT p.name AS property, c.name AS cleaner, COUNT(*)::int AS n,
              SUM(CASE WHEN c.rate_type = 'flat' THEN c.flat_rate ELSE c.hourly_rate * COALESCE(p.cleaning_hours_required, 0) END)::float AS amount
         FROM cleaning_jobs j JOIN properties p ON p.id = j.property_id JOIN cleaners c ON c.id = j.cleaner_id
        WHERE j.${STILL_ON_SQL} AND ($1::int[] IS NULL OR j.property_id = ANY($1::int[]))
          AND j.cleaning_date::text >= $2 AND j.cleaning_date::text < $3
        GROUP BY p.name, c.id, c.name ORDER BY p.name, c.name`, mine),
    getAll(
      `SELECT p.name AS property, m.title, m.cost::float AS amount, LEFT(COALESCE(NULLIF(m.resolved_date, ''), m.reported_date), 10) AS date
         FROM maintenance_issues m JOIN properties p ON p.id = m.property_id
        WHERE m.cost > 0 AND ($1::int[] IS NULL OR m.property_id = ANY($1::int[]))
          AND COALESCE(NULLIF(m.resolved_date, ''), m.reported_date) >= $2 AND COALESCE(NULLIF(m.resolved_date, ''), m.reported_date) < $3
        ORDER BY 4`, mine),
    getAll(
      `SELECT e.id, p.name AS property, e.category, e.description, e.amount, e.currency, LEFT(e.expense_date, 10) AS expense_date
         FROM expenses e JOIN properties p ON p.id = e.property_id
        WHERE ($1::int[] IS NULL OR e.property_id = ANY($1::int[])) AND e.expense_date >= $2 AND e.expense_date < $3
        ORDER BY e.expense_date, e.id`, mine),
    getAll(
      `SELECT pc.id, pc.property_id, p.name AS property, ec.name, pc.monthly_amount AS amount
         FROM property_costs pc JOIN properties p ON p.id = pc.property_id JOIN expense_categories ec ON ec.id = pc.category_id
        WHERE pc.monthly_amount > 0 AND ($1::int[] IS NULL OR pc.property_id = ANY($1::int[])) ORDER BY p.name, ec.name`, [propertyIds]),
    getDisplayCurrency(),
  ]);
  await bulkConvert(bookings, currency);
  await bulkConvertExpenses(ledger, currency);
  await bulkConvertExpenses(monthly, currency);

  const items = { cleaning: [], supplies: [], repairs: [], monthly: [], other: [] };
  for (const j of jobs) items.cleaning.push({ what: `${j.n} ${j.n === 1 ? 'cleaning' : 'cleanings'} by ${j.cleaner}`, property: j.property, amount: round(j.amount || 0) });
  for (const r of repairs) items.repairs.push({ what: r.title, property: r.property, date: r.date, amount: round(r.amount) });
  for (const e of ledger) {
    items[LINE[e.category.toLowerCase()] || 'other'].push({
      id: e.id, what: e.description || e.category, property: e.property, date: e.expense_date, amount: round(e.converted_amount),
    });
  }
  for (const m of monthly) items.monthly.push({ what: m.name, property: m.property, amount: round(m.converted_amount) });

  const lines = LINES.map(([id, label]) => ({ id, label, items: items[id], total: round(items[id].reduce((s, x) => s + x.amount, 0)) }))
    .filter((l) => l.id !== 'other' || l.items.length);
  const kept = round(revenueInWindow(bookings, from, to, { net: true }));
  return {
    month: key, currency, kept, lines, left: round(kept - lines.reduce((s, l) => s + l.total, 0)),
    monthly: monthly.map((m) => ({ id: m.id, property_id: m.property_id, property: m.property, name: m.name, amount: round(m.amount) })),
  };
}

const named = (name) => {
  const n = String(name || '').trim();
  if (!n || n.length > 40) throw fail('Say what the cost is for, in up to 40 characters');
  return n;
};
const positive = (amount) => {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0 || n > 10000000) throw fail('Fill in the amount');
  return round(n);
};

/** The category with this name, whatever its capitals; made when there is none. */
async function category(name) {
  const n = named(name);
  const known = await getOne('SELECT id, name FROM expense_categories WHERE LOWER(name) = LOWER($1)', [n]);
  if (known) return known;
  return getOne('INSERT INTO expense_categories (name, is_default) VALUES ($1, 0) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id, name', [n]);
}

async function add({ propertyId, kind, amount, date, note }) {
  const cost = positive(amount);
  if (!DATE.test(date || '') || Number.isNaN(Date.parse(date))) throw fail('Choose the date');
  const c = await category(kind);
  return getOne(
    'INSERT INTO expenses (property_id, category, amount, description, expense_date, currency) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [propertyId, c.name, cost, String(note || '').trim().slice(0, 200), date, await getDisplayCurrency()]
  );
}

/** The house a one-off or monthly cost belongs to, to check who may touch it. */
const houseOf = async (table, id) => {
  const row = Number.isInteger(id) ? await getOne(`SELECT property_id FROM ${table === 'monthly' ? 'property_costs' : 'expenses'} WHERE id = $1`, [id]) : null;
  return row ? row.property_id : null;
};
const remove = (id) => run('DELETE FROM expenses WHERE id = $1', [id]);

async function setMonthly({ propertyId, name, amount }) {
  const cost = positive(amount);
  const c = await category(name);
  return getOne(
    `INSERT INTO property_costs (property_id, category_id, monthly_amount) VALUES ($1, $2, $3)
     ON CONFLICT (property_id, category_id) DO UPDATE SET monthly_amount = EXCLUDED.monthly_amount RETURNING id`,
    [propertyId, c.id, cost]
  );
}
const removeMonthly = (id) => run('DELETE FROM property_costs WHERE id = $1', [id]);

module.exports = { month, add, remove, setMonthly, removeMonthly, houseOf };

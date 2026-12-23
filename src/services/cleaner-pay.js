/**
 * What one clean costs, in SQL, for a query that calls the job `j`, its
 * property `p` and its cleaner `c`.
 *
 * Costs and the Cleaners page both show this money, so it is worked out in
 * one place. A monthly wage is shared over that month's cleans, at every
 * house, so the shares add up to the wage.
 */
const { STILL_ON_SQL } = require('./job-life');

const PAY_SQL = `(CASE c.rate_type
  WHEN 'flat' THEN c.flat_rate
  WHEN 'monthly' THEN c.flat_rate / GREATEST(1, (
    SELECT COUNT(*) FROM cleaning_jobs m
     WHERE m.cleaner_id = c.id AND m.${STILL_ON_SQL}
       AND LEFT(m.cleaning_date::text, 7) = LEFT(j.cleaning_date::text, 7)))
  ELSE c.hourly_rate * COALESCE(p.cleaning_hours_required, 0) END)::float`;

module.exports = { PAY_SQL };

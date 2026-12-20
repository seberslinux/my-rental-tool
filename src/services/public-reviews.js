/**
 * Guest reviews for the website: the latest five-star ones of a property,
 * as the guest wrote them, under their first name only.
 *
 * The reviews themselves come from the listings (services/apify-reviews),
 * refreshed weekly. What goes out is what the listing already shows in
 * public — first name, month, text — and nothing else of the booking.
 * Only English reviews of a readable length are picked, so a card on the
 * website is never a wall of text or a one-word "Great".
 */

const { getAll, getOne } = require('../db/database');

const FIVE_STAR = 4.8;
const MIN_CHARS = 50;
const MAX_CHARS = 420;
const MAX_LIMIT = 12;

/** "Mary-Jane Smith" → "Mary-Jane": a first name, never a surname. */
function firstName(name) {
  const first = String(name || '').trim().split(/\s+/)[0] || '';
  return first.replace(/[^\p{L}'-]+$/u, '');
}

const tidy = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const monthYear = (ymd) => new Date(`${String(ymd).slice(0, 10)}T12:00:00Z`)
  .toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The latest five-star reviews worth showing, newest first, and the totals behind them. */
async function forWebsite(propertyId, { limit = 6 } = {}) {
  const n = Math.min(Math.max(Number(limit) || 6, 1), MAX_LIMIT);
  const rows = await getAll(
    `SELECT guest_name, platform, rating, comment, review_date FROM reviews
      WHERE property_id = $1 AND rating >= $2 AND (language = 'en' OR language LIKE 'en-%')
      ORDER BY review_date DESC, id DESC LIMIT 200`, [propertyId, FIVE_STAR]
  );
  const reviews = [];
  for (const r of rows) {
    const text = tidy(r.comment);
    const name = firstName(r.guest_name);
    if (!name || text.length < MIN_CHARS || text.length > MAX_CHARS) continue;
    reviews.push({ name, platform: r.platform, rating: Number(r.rating), date: monthYear(r.review_date), text });
    if (reviews.length >= n) break;
  }
  const totals = await getAll(
    `SELECT platform, count(*)::int AS reviews, sum((rating >= $2)::int)::int AS five_star, round(avg(rating)::numeric, 2)::float AS average
       FROM reviews WHERE property_id = $1 AND rating IS NOT NULL GROUP BY platform ORDER BY platform`, [propertyId, FIVE_STAR]
  );
  const latest = await getOne('SELECT max(review_date) AS d FROM reviews WHERE property_id = $1', [propertyId]);
  return { reviews, totals, latest_review: latest && latest.d ? String(latest.d).slice(0, 10) : null };
}

module.exports = { forWebsite, firstName, FIVE_STAR, MIN_CHARS, MAX_CHARS };

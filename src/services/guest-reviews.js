/**
 * What guests write on their thank-you page, until the host has read it.
 *
 * The page is open to anybody with the link, so a review waits here first.
 * The host puts it on the website, keeps it private, or deletes it; only
 * the first two make it one of the house's reviews.
 */

const { getAll, getOne, run } = require('../db/database');
const { notify } = require('./notify');

const MAX_COMMENT = 1500;
const MAX_NAME = 40;
// More than this unread is not guests writing.
const MAX_WAITING = 100;

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

async function submit(property, { name, rating, comment, may_publish, language }) {
  const who = String(name || '').trim().slice(0, MAX_NAME);
  const text = String(comment || '').trim().slice(0, MAX_COMMENT);
  const stars = Number(rating);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw refuse('stars');
  if (!text) throw refuse('comment');
  if (!who) throw refuse('name');
  const { rows } = await run(
    `INSERT INTO guest_reviews (property_id, name, rating, comment, may_publish, language)
     SELECT $1, $2, $3, $4, $5, $6 WHERE (SELECT count(*) FROM guest_reviews WHERE property_id = $1) < ${MAX_WAITING}
     RETURNING id`,
    [property.id, who, stars, text, may_publish === true, language === 'de' ? 'de' : 'en']
  );
  if (!rows.length) throw refuse('later', 429);
  await notify({
    event: 'guest_review', propertyId: property.id, link: '/reviews',
    title: `${who} wrote a review of ${String(property.name).trim()}`,
    body: `${stars} out of 5. Read it, then choose if it goes on your website.`,
  }).catch((err) => console.error('guest review notice:', err.message));
}

/** Unread reviews; propIds null is every house. */
const waiting = (propIds) => getAll(
  `SELECT g.id, g.property_id, p.name AS property_name, g.name, g.rating, g.comment, g.may_publish, to_char(g.created_at, 'YYYY-MM-DD') AS date
     FROM guest_reviews g JOIN properties p ON p.id = g.property_id
    WHERE $1::int[] IS NULL OR g.property_id = ANY($1::int[]) ORDER BY g.created_at, g.id`, [propIds]
);

const find = (id) => getOne('SELECT id, property_id, may_publish FROM guest_reviews WHERE id = $1', [id]);

/** Moves it to the house's reviews, on the website or not. One statement, so it cannot end up in both or neither. */
async function accept(id, website) {
  const { rows } = await run(
    `WITH read AS (DELETE FROM guest_reviews WHERE id = $1 AND (may_publish OR $2 = 'hide') RETURNING *)
     INSERT INTO reviews (property_id, platform, guest_name, rating, comment, review_date, external_id, language, website, may_publish)
     SELECT property_id, 'Direct', name, rating, comment, to_char(created_at, 'YYYY-MM-DD'), 'guest_' || id, language, $2, may_publish FROM read
     RETURNING id`, [id, website]
  );
  return rows.length > 0;
}

const remove = (id) => run('DELETE FROM guest_reviews WHERE id = $1', [id]);

module.exports = { submit, waiting, find, accept, remove, MAX_COMMENT, MAX_NAME };

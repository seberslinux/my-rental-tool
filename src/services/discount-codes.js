/**
 * Discount codes for returning guests.
 *
 * A guest who has stayed before is emailed a link to the booking page
 * with a code in it (?code=ANNA-7K3Q). The page takes the code off the
 * website price. A guest told their code another way can type it in
 * under the price ("Have a code?"); the website's own pages do not
 * mention codes.
 *
 * A code is for one guest and one booking by default: it is used up once
 * a booking with it is paid, and held while its checkout is open, so the
 * same code cannot be paid twice at once. It is good on every house that
 * takes bookings on the website, and lasts a year unless the owner says
 * otherwise or switches it off.
 */

const crypto = require('crypto');
const { getAll, getOne, run } = require('../db/database');

const DEFAULT_PERCENT = 10;
const DEFAULT_DAYS = 365;
const CODE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
// Letters and digits nobody misreads in an email: no 0/O, 1/I/L.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

const normalise = (code) => String(code || '').trim().toUpperCase();
const valid = (code) => CODE.test(normalise(code));

// A link holds its code while the guest is paying, and uses it once paid.
const HOLDING = `(l.status IN ('booking', 'booked', 'paid_unbooked')
  OR (l.status IN ('open', 'pending') AND l.expires_at > NOW()))`;

/** How many bookings hold or have used a code, optionally only those made before a link. */
async function usesOf(codeId, beforeLinkId = null) {
  const row = await getOne(
    `SELECT COUNT(*)::int AS n FROM payment_links l
      WHERE l.discount_code_id = $1 AND ${HOLDING} AND ($2::int IS NULL OR l.id < $2::int)`,
    [codeId, beforeLinkId]
  );
  return row.n;
}

function generate(label) {
  // The first name only: ANNA-7K3Q reads as hers, without her surname.
  const first = String(label || '').trim().split(/\s+/)[0] || '';
  const name = first.normalize('NFKD').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8);
  const tail = Array.from(crypto.randomBytes(4), (b) => ALPHABET[b % ALPHABET.length]).join('');
  return name.length >= 2 ? `${name}-${tail}` : `GUEST-${tail}`;
}

/** A new code. The label says who it is for; it shows only to the owner. */
async function create({ label, percent = DEFAULT_PERCENT, maxUses = 1, days = DEFAULT_DAYS, createdBy = null } = {}) {
  const pct = Number(percent);
  if (!Number.isInteger(pct) || pct < 1 || pct > 50) throw fail('The discount must be 1 to 50%');
  const uses = Number(maxUses);
  if (!Number.isInteger(uses) || uses < 1 || uses > 100) throw fail('A code can be used 1 to 100 times');
  const d = Number(days);
  if (!Number.isInteger(d) || d < 1 || d > 3 * 365) throw fail('A code can last 1 day to 3 years');
  for (let i = 0; i < 5; i++) {
    const row = await getOne(
      `INSERT INTO discount_codes (code, label, percent, max_uses, expires_on, created_by)
       VALUES ($1, $2, $3, $4, CURRENT_DATE + $5::int, $6)
       ON CONFLICT (code) DO NOTHING RETURNING id`,
      [generate(label), label ? String(label).trim().slice(0, 80) : null, pct, uses, d, createdBy]
    );
    if (row) return byId(row.id);
  }
  throw fail('Could not make a new code. Please try again.', 500);
}

const FIELDS = `id, code, label, percent, max_uses, to_char(expires_on, 'YYYY-MM-DD') AS expires_on, active, created_at`;

async function byId(id) {
  const c = await getOne(`SELECT ${FIELDS} FROM discount_codes WHERE id = $1`, [id]);
  return c && { ...c, uses: await usesOf(c.id) };
}

async function list() {
  const rows = await getAll(`SELECT ${FIELDS} FROM discount_codes ORDER BY created_at DESC LIMIT 200`);
  return Promise.all(rows.map(async (c) => ({ ...c, uses: await usesOf(c.id) })));
}

async function disable(id) {
  await run('UPDATE discount_codes SET active = FALSE WHERE id = $1', [id]);
  return byId(id);
}

/**
 * The code a guest brought, if it can be used now: { id, code, percent }.
 * Otherwise { error } in words the guest can read. No code at all is null.
 */
async function check(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  const notValid = { error: 'That discount code is not valid, so the usual price applies.' };
  if (!valid(raw)) return notValid;
  const c = await getOne(
    `SELECT id, code, percent, max_uses, active, expires_on >= CURRENT_DATE AS current FROM discount_codes WHERE code = $1`,
    [normalise(raw)]
  );
  if (!c || !c.active) return notValid;
  if (!c.current) return { error: 'That discount code has expired, so the usual price applies.' };
  if ((await usesOf(c.id)) >= c.max_uses) return { error: 'That discount code has already been used, so the usual price applies.' };
  return { id: c.id, code: c.code, percent: c.percent };
}

/** The rands a code takes off a total: whole rands, never the whole stay. */
const amountOff = (total, percent) => Math.min(Math.round(total * percent / 100), Math.max(total - 100, 0));

module.exports = { create, list, byId, disable, check, usesOf, amountOff, normalise, valid, DEFAULT_PERCENT };

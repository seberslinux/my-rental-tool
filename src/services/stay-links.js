/**
 * Which bookings are one stay.
 *
 * Smoobu cannot move a booking's dates, so a guest who stays on gets a
 * second booking that starts the day the first one ends (see
 * stay-extensions, which makes them). To Smoobu those are two stays. To
 * anybody deciding when to clean, or reading who leaves today, they are
 * one: nobody checks out in the middle, and nobody should be sent to
 * clean around guests who are still there.
 *
 * `booking_extensions` records the join. This module reads it and
 * applies it; it writes nothing and depends on nothing but the database,
 * so both the cleaning planner and the extension service can use it.
 */

const { getAll, getOne } = require('../db/database');

const ymd = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || '').slice(0, 10));

/** The joins that touch any of these bookings. */
async function linksAmong(smoobuIds) {
  const ids = [...new Set((smoobuIds || []).map(Number).filter(Number.isFinite))];
  if (!ids.length) return [];
  return getAll(
    `SELECT extension_smoobu_id, parent_smoobu_id FROM booking_extensions
      WHERE parent_smoobu_id = ANY($1::bigint[]) OR extension_smoobu_id = ANY($1::bigint[])`, [ids]
  );
}

/**
 * The booking that carries this one on, if it is still going ahead.
 *
 * An extension whose row has not arrived from Smoobu yet counts: it was
 * made a moment ago, and treating it as absent would send a cleaner to
 * the day the guests decided to stay past.
 */
async function liveExtensionOf(parentSmoobuId) {
  const row = await getOne(
    `SELECT e.extension_smoobu_id, b.check_out FROM booking_extensions e
       LEFT JOIN bookings b ON b.smoobu_id = e.extension_smoobu_id
      WHERE e.parent_smoobu_id = $1 AND (b.smoobu_id IS NULL OR b.status = 'confirmed')
      ORDER BY e.created_at DESC LIMIT 1`, [parentSmoobuId]
  );
  return row ? { smoobu_id: Number(row.extension_smoobu_id), check_out: row.check_out ? ymd(row.check_out) : null } : null;
}

/** The stay this booking extends, if it is an extension. */
async function parentOf(extensionSmoobuId) {
  const row = await getOne('SELECT parent_smoobu_id FROM booking_extensions WHERE extension_smoobu_id = $1', [extensionSmoobuId]);
  return row ? Number(row.parent_smoobu_id) : null;
}

/**
 * Bookings with each extended stay folded into one.
 *
 * Pure. A join counts only when both bookings are here, both confirmed,
 * at the same property, and the second starts the day the first ends —
 * so a cancelled extension, or one whose dates no longer meet, leaves
 * the original stay exactly as it was.
 *
 * The folded stay keeps the last booking's row (its id is the one the
 * checkout clean belongs to) with the first booking's arrival, guest and
 * booking date, and the nights and money of all of them. `extended_from`
 * lists the bookings folded in, oldest first.
 */
function joinExtended(stays = [], links = []) {
  if (!links.length) return stays;
  const byId = new Map(stays.map((s) => [Number(s.smoobu_id), s]));
  const next = new Map();
  for (const l of links) {
    const parent = byId.get(Number(l.parent_smoobu_id));
    const ext = byId.get(Number(l.extension_smoobu_id));
    if (!parent || !ext) continue;
    if (parent.status !== 'confirmed' || ext.status !== 'confirmed') continue;
    if (parent.property_id !== ext.property_id) continue;
    if (ymd(parent.check_out) !== ymd(ext.check_in)) continue;
    next.set(Number(parent.smoobu_id), ext);
  }
  if (!next.size) return stays;

  const continued = new Set([...next.values()].map((s) => Number(s.smoobu_id)));
  const out = [];
  for (const s of stays) {
    const id = Number(s.smoobu_id);
    if (continued.has(id)) continue; // folded into the stay it extends
    if (!next.has(id)) { out.push(s); continue; }
    const chain = [s];
    // A stay can be extended more than once; the guard is against a loop
    // in the data, which nothing should be able to write.
    for (let cur = next.get(id); cur && !chain.includes(cur); cur = next.get(Number(cur.smoobu_id))) chain.push(cur);
    const last = chain[chain.length - 1];
    out.push({
      ...last,
      check_in: s.check_in,
      guest_name: s.guest_name || last.guest_name,
      created_at: s.created_at,
      lead_time_days: s.lead_time_days,
      total_price: chain.reduce((a, b) => a + (Number(b.total_price) || 0), 0),
      length_of_stay: chain.reduce((a, b) => a + (Number(b.length_of_stay) || 0), 0),
      extended_from: chain.slice(0, -1).map((b) => Number(b.smoobu_id)),
    });
  }
  return out;
}

/**
 * The seams inside extended stays, for code that reads departures and
 * arrivals a row at a time rather than whole stays.
 *
 * `staysOn` holds the bookings whose last day nobody leaves on, and
 * `carriesOn` the ones whose first day nobody arrives on. Same rule as
 * joinExtended: both confirmed, same property, the dates meet.
 */
async function seams(smoobuIds) {
  const ids = [...new Set((smoobuIds || []).map(Number).filter(Number.isFinite))];
  const out = { staysOn: new Set(), carriesOn: new Set() };
  if (!ids.length) return out;
  const rows = await getAll(
    `SELECT e.parent_smoobu_id, e.extension_smoobu_id
       FROM booking_extensions e
       JOIN bookings p ON p.smoobu_id = e.parent_smoobu_id
       JOIN bookings x ON x.smoobu_id = e.extension_smoobu_id
      WHERE (e.parent_smoobu_id = ANY($1::bigint[]) OR e.extension_smoobu_id = ANY($1::bigint[]))
        AND p.status = 'confirmed' AND x.status = 'confirmed'
        AND p.property_id = x.property_id
        AND p.check_out::date = x.check_in::date`, [ids]
  );
  for (const r of rows) {
    out.staysOn.add(Number(r.parent_smoobu_id));
    out.carriesOn.add(Number(r.extension_smoobu_id));
  }
  return out;
}

/** joinExtended, with the joins looked up. */
async function joined(stays) {
  return joinExtended(stays, await linksAmong(stays.map((s) => s.smoobu_id)));
}

module.exports = { joinExtended, joined, linksAmong, liveExtensionOf, parentOf, seams };

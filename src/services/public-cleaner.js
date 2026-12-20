/**
 * A cleaner as it may leave the server.
 *
 * `cleaners.pin` holds a bcrypt hash of a four-digit PIN. Ten thousand
 * guesses recover any of them, so the hash is as good as the PIN itself
 * and must never be sent to anybody, the cleaner included. It used to
 * be: the routes read `SELECT * FROM cleaners` and sent the row as it
 * came, so every manager listing cleaners received every PIN.
 *
 * This lists what may be sent rather than deleting what may not. A
 * column added to `cleaners` later stays on the server until somebody
 * puts it here on purpose, instead of leaking until somebody notices.
 *
 * Whether a PIN is set is useful and harmless, so it goes out as
 * `has_pin`. It is only reported when the row was read with its `pin`
 * column; a row read without it says nothing rather than "no PIN".
 */
const PUBLIC_COLUMNS = ['id', 'name', 'phone', 'email', 'hourly_rate', 'flat_rate', 'rate_type', 'notes'];

// What the routes hang on a cleaner after reading it.
const ATTACHED = ['properties', 'availability', 'overrides'];

function publicCleaner(row) {
  if (!row) return row;
  const out = {};
  for (const key of [...PUBLIC_COLUMNS, ...ATTACHED]) {
    if (row[key] !== undefined) out[key] = row[key];
  }
  if ('pin' in row) out.has_pin = !!row.pin;
  return out;
}

module.exports = { publicCleaner, PUBLIC_COLUMNS };

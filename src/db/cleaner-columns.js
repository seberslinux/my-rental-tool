/**
 * The columns of a cleaner that may leave the server.
 *
 * `cleaners.pin` holds the bcrypt hash of a 4-digit PIN. Ten thousand
 * candidates is nothing to bcrypt: anyone holding the hash recovers the
 * PIN in minutes and can then sign in as that cleaner. `SELECT *` sent it
 * to every manager who opened the Cleaners page, and back again from
 * every profile save.
 *
 * So cleaner rows are read through this list, never `*`. A column added
 * to the table later stays on the server until somebody adds it here on
 * purpose, which is the right default for a table that holds a
 * credential. What the page can usefully know about the PIN is whether
 * there is one, so that is all `has_pin` says.
 *
 * Only the sign-in route reads `pin` itself, by name.
 */
const CLEANER_COLUMNS = ['id', 'name', 'phone', 'email', 'hourly_rate', 'flat_rate', 'rate_type', 'notes'];

/**
 * The select list for a cleaner row, optionally qualified by a table
 * alias: cleanerColumns('c') for `FROM cleaners c`.
 */
function cleanerColumns(alias) {
  const p = alias ? `${alias}.` : '';
  return [
    ...CLEANER_COLUMNS.map((col) => `${p}${col}`),
    `(${p}pin IS NOT NULL AND ${p}pin <> '') AS has_pin`,
  ].join(', ');
}

module.exports = { CLEANER_COLUMNS, cleanerColumns };

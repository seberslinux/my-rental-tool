const test = require('node:test');
const assert = require('node:assert/strict');
const { scrub } = require('../src/mcp/operations-tools');

test('guests are cut to first names wherever the app names them', () => {
  const out = scrub({
    board: [{ guest: 'Ana Silva', property: 'The loft' }],
    properties: [{ name: 'The loft', guest: { name: 'Sam Guestson', until: 'x' }, next_arrival: { name: 'Kim Other' } }],
    rows: [{ guest_name: 'Lee Long Name' }],
  });
  assert.equal(out.board[0].guest, 'Ana');
  assert.equal(out.properties[0].name, 'The loft', 'a property keeps its name');
  assert.equal(out.properties[0].guest.name, 'Sam');
  assert.equal(out.properties[0].next_arrival.name, 'Kim');
  assert.equal(out.rows[0].guest_name, 'Lee');
});

test('phone numbers, emails, PINs and tokens are left out', () => {
  const out = scrub({ cleaner: { name: 'Thandi', phone: '082', email: 'a@b', pin_hash: 'x' }, guest_phone: '083', token: 't' });
  assert.deepEqual(out, { cleaner: { name: 'Thandi' } });
});

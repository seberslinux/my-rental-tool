const test = require('node:test');
const assert = require('node:assert/strict');
const { joinExtended } = require('../src/services/stay-links');
const { planCleans } = require('../src/services/cleaning-plan');

/**
 * An extended stay is two bookings in Smoobu and one stay to everybody
 * else. joinExtended is where that is decided; these pin what counts.
 */

const stay = (smoobu_id, check_in, check_out, extra = {}) => ({
  smoobu_id, property_id: 1, guest_name: 'Anna Guest', check_in, check_out, platform: 'Airbnb',
  status: 'confirmed', total_price: 3000, length_of_stay: 2, ...extra,
});
const link = (parent_smoobu_id, extension_smoobu_id) => ({ parent_smoobu_id, extension_smoobu_id });

test('with no joins the bookings come back untouched', () => {
  const stays = [stay(1, '2030-01-10', '2030-01-12')];
  assert.equal(joinExtended(stays, []), stays);
});

test('a stay and its extension are one stay: first arrival, last departure, all the nights and money', () => {
  const out = joinExtended([
    stay(1, '2030-01-10', '2030-01-12'),
    stay(2, '2030-01-12', '2030-01-13', { platform: 'Direct booking', guest_name: 'Anna', total_price: 1500, length_of_stay: 1 }),
  ], [link(1, 2)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].smoobu_id, 2, 'the checkout clean belongs to the booking that ends the stay');
  assert.equal(out[0].check_in, '2030-01-10');
  assert.equal(out[0].check_out, '2030-01-13');
  assert.equal(out[0].guest_name, 'Anna Guest');
  assert.equal(out[0].total_price, 4500);
  assert.equal(out[0].length_of_stay, 3);
  assert.deepEqual(out[0].extended_from, [1]);
});

test('a stay extended twice is still one stay', () => {
  const out = joinExtended([
    stay(1, '2030-01-10', '2030-01-12'),
    stay(2, '2030-01-12', '2030-01-13'),
    stay(3, '2030-01-13', '2030-01-15'),
  ], [link(1, 2), link(2, 3)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].smoobu_id, 3);
  assert.equal(out[0].check_in, '2030-01-10');
  assert.equal(out[0].check_out, '2030-01-15');
  assert.deepEqual(out[0].extended_from, [1, 2]);
});

test('a cancelled extension leaves the original stay as it was', () => {
  const stays = [stay(1, '2030-01-10', '2030-01-12'), stay(2, '2030-01-12', '2030-01-13', { status: 'cancelled' })];
  const out = joinExtended(stays, [link(1, 2)]);
  assert.equal(out.length, 2);
  assert.equal(out[0].check_out, '2030-01-12');
});

test('bookings that do not meet are not joined, whatever the record says', () => {
  const gap = joinExtended([stay(1, '2030-01-10', '2030-01-12'), stay(2, '2030-01-14', '2030-01-15')], [link(1, 2)]);
  assert.equal(gap.length, 2);
  const elsewhere = joinExtended([stay(1, '2030-01-10', '2030-01-12'), stay(2, '2030-01-12', '2030-01-13', { property_id: 9 })], [link(1, 2)]);
  assert.equal(elsewhere.length, 2);
});

test('an extension whose original stay is not in the window stands alone', () => {
  const out = joinExtended([stay(2, '2030-01-12', '2030-01-13')], [link(1, 2)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].check_in, '2030-01-12');
});

test('the cleaning plan wants one clean for an extended stay, on the day the guests really leave', () => {
  const stays = [stay(1, '2030-01-10', '2030-01-12'), stay(2, '2030-01-12', '2030-01-13')];
  const apart = planCleans({ property: { id: 1 }, stays, jobs: [], from: '2030-01-01', to: '2030-01-31' });
  assert.deepEqual(apart.filter((c) => c.reason === 'checkout').map((c) => c.date), ['2030-01-12', '2030-01-13']);

  const joined = planCleans({ property: { id: 1 }, stays: joinExtended(stays, [link(1, 2)]), jobs: [], from: '2030-01-01', to: '2030-01-31' });
  const checkouts = joined.filter((c) => c.reason === 'checkout');
  assert.deepEqual(checkouts.map((c) => c.date), ['2030-01-13']);
  assert.equal(checkouts[0].booking_id, 2);
  assert.ok(!joined.some((c) => c.date === '2030-01-12'), 'nobody is sent on the day the guests stayed past');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { publicCleaner } = require('../src/services/public-cleaner');

const row = {
  id: 7, name: 'Ada', phone: '+27821234567', email: 'ada@example.test',
  hourly_rate: 80, flat_rate: 0, rate_type: 'hourly', notes: '',
  pin: '$2b$10$abcdefghijklmnopqrstuv',
};

test('drops the PIN hash and says whether one is set', () => {
  const out = publicCleaner(row);
  assert.equal('pin' in out, false);
  assert.equal(out.has_pin, true);
  assert.equal(publicCleaner({ ...row, pin: null }).has_pin, false);
});

test('keeps the profile and what the routes attach to it', () => {
  const out = publicCleaner({ ...row, properties: [{ id: 1 }], availability: [], overrides: [] });
  assert.deepEqual(out, {
    id: 7, name: 'Ada', phone: '+27821234567', email: 'ada@example.test',
    hourly_rate: 80, flat_rate: 0, rate_type: 'hourly', notes: '',
    properties: [{ id: 1 }], availability: [], overrides: [],
    has_pin: true,
  });
});

test('a column nobody listed stays on the server', () => {
  // A secret added to `cleaners` later must not go out by default.
  const out = publicCleaner({ ...row, reset_token: 'abc123' });
  assert.equal('reset_token' in out, false);
});

test('a row read without its pin column makes no claim about the PIN', () => {
  const { pin, ...withoutPin } = row;
  assert.equal('has_pin' in publicCleaner(withoutPin), false);
});

test('passes a missing row through', () => {
  assert.equal(publicCleaner(null), null);
  assert.equal(publicCleaner(undefined), undefined);
});

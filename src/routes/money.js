/**
 * The Money page: payouts expected and received, for the properties the
 * caller can see. Admins may change when each channel pays out.
 */
const express = require('express');
const { requireRole, scopeProperties, denyIfOutOfScope } = require('../middleware/auth');
const money = require('../services/money');
const costs = require('../services/costs');

const router = express.Router();
router.use(requireRole('admin', 'property_manager'), scopeProperties);

const send = (res, err) => {
  if (!err.status || err.status >= 500) console.error('money:', err.message);
  res.status(err.status || 500).json({ error: err.status && err.status < 500 ? err.message : 'Something went wrong' });
};

/** The properties asked for, within those the caller may see; null is all. */
function propertyIds(req) {
  let ids = req.accessiblePropertyIds;
  if (req.query.property_id && req.query.property_id !== 'all') {
    const asked = String(req.query.property_id).split(',').map(Number).filter(Number.isInteger);
    ids = ids === null ? asked : asked.filter((id) => ids.map(Number).includes(id));
  }
  return ids === null ? null : ids.map(Number);
}

router.get('/', async (req, res) => {
  try {
    res.json(await money.overview(propertyIds(req)));
  } catch (err) { send(res, err); }
});

/** The bookings list, each stay with paid and due: ?view=upcoming|past|due. */
router.get('/bookings', async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    res.json(await money.bookingsList(propertyIds(req), { today, view: String(req.query.view || 'upcoming') }));
  } catch (err) { send(res, err); }
});

router.put('/rules', requireRole('admin'), async (req, res) => {
  try { res.json(await money.saveRules(req.body || {})); } catch (err) { send(res, err); }
});

/** One month after costs: ?month=2026-12. */
router.get('/costs', async (req, res) => {
  try { res.json(await costs.month(propertyIds(req), String(req.query.month || new Date().toISOString().slice(0, 7)))); } catch (err) { send(res, err); }
});

router.post('/costs', async (req, res) => {
  const b = req.body || {};
  if (denyIfOutOfScope(req, res, b.property_id)) return;
  try {
    res.status(201).json(await costs.add({ propertyId: Number(b.property_id), kind: b.kind, amount: b.amount, date: b.date, note: b.note }));
  } catch (err) { send(res, err); }
});

router.put('/costs/monthly', async (req, res) => {
  const b = req.body || {};
  if (denyIfOutOfScope(req, res, b.property_id)) return;
  try { res.json(await costs.setMonthly({ propertyId: Number(b.property_id), name: b.name, amount: b.amount })); } catch (err) { send(res, err); }
});

const removal = (table, remove) => async (req, res) => {
  try {
    const id = Number(req.params.id);
    const house = await costs.houseOf(table, id);
    if (house == null) return res.status(404).json({ error: 'That cost is no longer there' });
    if (denyIfOutOfScope(req, res, house)) return;
    await remove(id);
    res.json({ removed: true });
  } catch (err) { send(res, err); }
};
router.delete('/costs/monthly/:id', removal('monthly', costs.removeMonthly));
router.delete('/costs/:id', removal('one-off', costs.remove));

module.exports = router;

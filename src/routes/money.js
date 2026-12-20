/**
 * The Money page: payouts expected and received, for the properties the
 * caller can see. Admins may change when each channel pays out.
 */
const express = require('express');
const { requireRole, scopeProperties } = require('../middleware/auth');
const money = require('../services/money');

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

module.exports = router;

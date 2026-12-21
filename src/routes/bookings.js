/**
 * Changing a booking: extend the stay, change its details, cancel it.
 * Admins and property managers, for the properties they manage. The
 * rules — what may be changed, and on which bookings — are in
 * services/stay-extensions; this only checks who is asking.
 *
 * Reading bookings (GET /api/bookings) and the host's own notes on one
 * (PUT /api/bookings/:id/extras) are in routes/api.js.
 */

const express = require('express');
const { getOne } = require('../db/database');
const { requireRole, scopeProperties, isPropertyInScope } = require('../middleware/auth');
const stays = require('../services/stay-extensions');
const { bookingBaseUrl } = require('../middleware/booking-host');

const router = express.Router();
router.use(requireRole('admin', 'property_manager'), scopeProperties);

const send = (res, err) => {
  if (!err.status || err.status >= 500) console.error('bookings:', err.message);
  const upstream = err.response && err.response.data && (err.response.data.detail || err.response.data.title);
  res.status(err.status || 502).json({ error: err.status ? err.message : `Smoobu refused: ${upstream || err.message}` });
};

/** The booking's Smoobu id, once it is known to be one of theirs. */
async function theirs(req, res) {
  const id = Number(req.params.smoobuId);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: 'That is not a booking' }); return null; }
  const b = await getOne('SELECT property_id FROM bookings WHERE smoobu_id = $1', [id]);
  if (!b || !isPropertyInScope(req, Number(b.property_id))) { res.status(404).json({ error: 'No booking like that here' }); return null; }
  return id;
}

router.post('/:smoobuId/extension/quote', async (req, res) => {
  try {
    const id = await theirs(req, res);
    if (!id) return;
    const { check_out, discount_percent } = req.body || {};
    res.json(await stays.quoteExtension(id, { checkOut: check_out, discountPercent: discount_percent }));
  } catch (err) { send(res, err); }
});

router.post('/:smoobuId/extension', async (req, res) => {
  try {
    const id = await theirs(req, res);
    if (!id) return;
    const b = req.body || {};
    const out = await stays.extend(id, {
      checkOut: b.check_out, amount: b.amount, pay: b.pay || 'link',
      email: b.email, phone: b.phone, note: b.note, hours: b.hours, userId: req.user.id,
    });
    // The address to send the guest, so no caller has to build it.
    if (out.mode === 'link') out.url = `${bookingBaseUrl() || `${req.protocol}://${req.get('host')}`}/pay/${out.link.token}`;
    res.status(201).json(out);
  } catch (err) { send(res, err); }
});

router.put('/:smoobuId', async (req, res) => {
  try {
    const id = await theirs(req, res);
    if (!id) return;
    res.json(await stays.update(id, req.body || {}));
  } catch (err) { send(res, err); }
});

router.post('/:smoobuId/cancel', async (req, res) => {
  try {
    const id = await theirs(req, res);
    if (!id) return;
    res.json(await stays.cancel(id));
  } catch (err) { send(res, err); }
});

module.exports = router;

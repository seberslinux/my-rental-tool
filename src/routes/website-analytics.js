/**
 * The Website page: the visitor counter's report (src/services/site-analytics.js).
 * The website is the whole business's, not one property's, so admins only.
 */
const express = require('express');
const { requireRole } = require('../middleware/auth');
const { getAll } = require('../db/database');
const { bookingBaseUrl } = require('../middleware/booking-host');
const analytics = require('../services/site-analytics');

const router = express.Router();
router.use(requireRole('admin'));

router.get('/', async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  try {
    const [report, houses] = await Promise.all([
      analytics.report({ from, to }),
      getAll('SELECT name, booking_slug FROM properties WHERE public_booking AND booking_slug IS NOT NULL ORDER BY name'),
    ]);
    res.json({
      ...report,
      // The pages a link in an ad or post can open.
      website_url: process.env.WEBSITE_URL || null,
      booking_base_url: bookingBaseUrl(),
      booking_pages: houses.map((h) => ({ path: `/book/${h.booking_slug}`, name: `${h.name} booking page` })),
    });
  } catch (err) {
    console.error('website analytics:', err.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

module.exports = router;

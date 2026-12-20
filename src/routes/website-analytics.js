/**
 * The Website page: the visitor counter's report (src/services/site-analytics.js).
 * The website is the whole business's, not one property's, so admins only.
 */
const express = require('express');
const { requireRole } = require('../middleware/auth');
const analytics = require('../services/site-analytics');

const router = express.Router();
router.use(requireRole('admin'));

router.get('/', async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  try {
    res.json(await analytics.report({ from, to }));
  } catch (err) {
    console.error('website analytics:', err.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

module.exports = router;

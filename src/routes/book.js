/**
 * The website's booking page, one per property: /book/<slug>.
 *
 * Public. The page shows a calendar of free nights, the price for the
 * chosen stay, and a short form; paying hands the guest to Paystack. The
 * price is worked out here every time — nothing the browser sends sets it.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const site = require('../services/website-booking');
const { HEARD_FROM } = require('../services/booking-extras');
const codes = require('../services/discount-codes');
const { page, esc, baseUrl } = require('./pay');
const reviews = require('../services/public-reviews');
const analytics = require('../services/site-analytics');
const guestReviews = require('../services/guest-reviews');
const thanks = require('./thanks-page');
const { getOne } = require('../db/database');

/** The website's origins (WEBSITE_URL, with and without www), allowed to show the booking page. */
function websiteOrigins() {
  try {
    const u = new URL(process.env.WEBSITE_URL || '');
    const bare = u.hostname.replace(/^www\./, '');
    return [`${u.protocol}//${bare}`, `${u.protocol}//www.${bare}`];
  } catch { return []; }
}

/** The website's two typefaces, which it serves itself. */
const websiteFonts = (web) => (web ? `
  @font-face { font-family:"Figtree"; src:url("${web}/fonts/figtree-latin-wght-normal.woff2") format("woff2"); font-weight:300 700; font-display:swap }
  @font-face { font-family:"Baskervville"; src:url("${web}/fonts/baskervville-latin-400-normal.woff2") format("woff2"); font-weight:400; font-display:swap }` : '');

/**
 * The check-in and check-out the website's bar asked for, or null.
 *
 * Both must be real ISO dates (YYYY-MM-DD), the check-out after the
 * check-in, and the check-in not gone by. Anything else is ignored: the
 * page then opens with nothing chosen, as it does without the parameters.
 */
function presetDates(query) {
  const day = (v) => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const t = Date.parse(`${v}T00:00:00Z`);
    return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v ? null : v;
  };
  const checkIn = day(query.check_in), checkOut = day(query.check_out);
  if (!checkIn || !checkOut || checkOut <= checkIn) return null;
  if (checkIn < new Date().toISOString().slice(0, 10)) return null;
  return { in: checkIn, out: checkOut };
}

// Making a booking starts a checkout; a handful an hour from one address
// is plenty for a real guest. Off in tests, like the app's other limits.
function bookRouter({ disableRateLimits = false } = {}) {
const router = express.Router();
const reserveLimiter = disableRateLimits ? (req, res, next) => next() : rateLimit({
  windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts — please try again later, or contact us.' },
});

const reviewLimiter = disableRateLimits ? (req, res, next) => next() : rateLimit({
  windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, message: { error: 'later' },
});

const notFound = (res) => res.status(404).send(page('Not available', '<div class="card"><h1>Not available</h1><p class="muted">This property cannot be booked here at the moment. Please contact us.</p></div>'));
const fail = (res, err) => {
  if (!err.status || err.status >= 500) console.error('book:', err.message);
  res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : 'Something went wrong — please try again in a moment.' });
};

router.get('/:slug', async (req, res) => {
  try {
    const p = await site.bySlug(req.params.slug);
    res.set('Cache-Control', 'no-store');
    if (!p) return notFound(res);
    // The website shows this page in its own booking section (?embed=1).
    // Only the website may frame it; payment leaves the frame for Paystack.
    const embed = req.query.embed === '1';
    // The website's check-in / check-out bar hands its dates on (?check_in=
    // &check_out=, ISO). Only a well-formed future range reaches the page;
    // whether it can actually be booked is for the calendar to decide.
    const preset = presetDates(req.query);
    // A returning guest's link carries their discount code (?code=). The
    // page only passes it on; the server decides what it is worth.
    const code = codes.valid(req.query.code) ? codes.normalise(req.query.code) : null;
    res.set('Content-Security-Policy', `frame-ancestors 'self' ${websiteOrigins().join(' ')}`.trim());
    const max = Number(p.max_guests) || 4;
    const terms = p.booking_terms ? `<details class="terms"><summary>Booking terms</summary><div>${esc(p.booking_terms).replace(/\n/g, '<br>')}</div></details>
      <label class="check"><input type="checkbox" id="agreed"> I accept the booking terms</label>` : '';
    // The page wears the website's look: its two typefaces (served by the
    // website, when one is configured), its ink, line and accent colours.
    const web = websiteOrigins()[0];
    const options = (from, to, sel) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => `<option${n === sel ? ' selected' : ''}>${n}</option>`).join('');
    res.send(page(`Book ${p.name}`, `
<style>${websiteFonts(web)}
  :root { --ink:#1f2427; --muted:#5c6568; --line:#dcd7cd; --bg:#efece6; --accent:#66797a; --accent-d:#4f6162 }
  body { font-family:"Figtree",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; font-weight:300 }
  b, strong { font-weight:500 }
  .card { border-radius:4px; box-shadow:0 0 0 1px var(--line) }
  h1 { font-family:"Baskervville",Georgia,"Times New Roman",serif; font-weight:400; font-size:26px; line-height:1.2; margin-bottom:8px }
  button { font-family:inherit; border-radius:3px; font-size:14px; font-weight:400; letter-spacing:.14em; text-transform:uppercase; transition:background .2s }
  #pay:hover:not([disabled]) { background:var(--accent-d) }
  .codebox { margin-top:10px; font-size:14px } .codeform { display:flex; gap:8px; margin-top:6px } .codeform input { flex:1; margin-top:0; text-transform:uppercase }
  .codeform button { width:auto; height:44px; margin:0; padding:0 18px; background:#fff; color:var(--ink); border:1px solid var(--ink) }
  button.link { width:auto; height:auto; margin:0; padding:0; background:none; color:var(--muted); font-size:14px; font-weight:300; letter-spacing:0; text-transform:none; text-decoration:underline; text-underline-offset:3px }
  .saving { margin-top:6px; padding-top:8px; border-top:1px solid var(--line); font-size:14px; color:var(--ink) }
  .cal { margin-top:16px } .cal-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px }
  .cal-head button { width:40px; height:40px; margin:0; background:#fff; color:var(--ink); border:1px solid var(--line); border-radius:50%; font-size:18px; letter-spacing:0 }
  .cal-head b { font-family:"Baskervville",Georgia,serif; font-weight:400; font-size:19px }
  .cal-head button:disabled { opacity:.3 } .grid { display:grid; grid-template-columns:repeat(7,1fr); gap:2px; text-align:center }
  .dow { font-size:12px; color:var(--muted); padding:4px 0 }
  .d { height:42px; border:0; background:none; border-radius:3px; font-size:15px; font-weight:400; letter-spacing:0; text-transform:none; color:var(--ink); margin:0; padding:0; width:100%; cursor:pointer }
  .d:not(.off):not(.empty):not(.edge):hover { background:var(--bg) }
  .d.off { color:#C2BDB3; text-decoration:line-through; cursor:default } .d.in { background:var(--bg); border-radius:0 }
  .d.edge { background:var(--accent); color:#fff } .d.empty { cursor:default }
  .guests { display:flex; gap:12px; margin-top:16px } .guests label { flex:1; font-size:13px; color:var(--muted) }
  select, input[type=text], input[type=email], input[type=tel] { width:100%; height:44px; padding:0 10px; border:1px solid var(--line); border-radius:3px; font:300 16px "Figtree",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#fff; color:var(--ink); margin-top:4px }
  select:focus, input:focus { outline:2px solid var(--accent); outline-offset:1px }
  .field { margin-top:12px; font-size:13px; color:var(--muted) } .two { display:flex; gap:12px } .two > * { flex:1 }
  .price { margin-top:16px; padding:14px 16px; background:var(--bg); border-radius:3px } .hide { display:none }
  .terms { margin-top:12px; font-size:14px } .terms div { padding:8px 0; color:var(--muted) } .check { display:flex; gap:8px; align-items:center; margin-top:8px; font-size:14px }
  button[disabled] { opacity:.4 }
  .plans { margin-top:12px; display:grid; gap:8px } .plan { display:flex; gap:10px; align-items:flex-start; padding:10px 12px; background:#fff; border:1px solid var(--line); border-radius:3px; font-size:14px; cursor:pointer }
  .plan input { margin-top:3px } .plan.on { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent) } .plan small { display:block; color:var(--muted) }
  ${embed ? 'body { background:transparent } main { max-width:600px; padding:0 } .card { background:none; box-shadow:none; border-radius:0; padding:24px clamp(16px,5vw,36px) 20px } .card > h1 { display:none } .cont { display:block; text-align:center; margin-top:12px; font-weight:600; color:var(--ink) }' : ''}
</style>
<div class="card">
  <h1>${esc(p.name)}</h1>
  <p class="muted">Book direct, below our Airbnb price · sleeps ${max} · check-in from ${esc(p.check_in_time || '15:00')}, check-out by ${esc(p.check_out_time || '10:00')}</p>
  <div class="cal">
    <div class="cal-head"><button type="button" id="prev" aria-label="Previous month">‹</button><b id="month"></b><button type="button" id="next" aria-label="Next month">›</button></div>
    <div class="grid" id="grid"></div>
    <p class="muted small" id="hint">Choose your check-in date.</p>
  </div>
  <div class="guests">
    <label>Adults<select id="adults">${options(1, max, Math.min(2, max))}</select></label>
    <label>Children<select id="children">${options(0, max - 1, 0)}</select></label>
  </div>
  <div class="price hide" id="price"></div>
  <div class="codebox hide" id="codebox">
    <button type="button" class="link" id="codeask" aria-expanded="false" aria-controls="codeform">Have a code?</button>
    <div class="codeform hide" id="codeform">
      <input type="text" id="codein" aria-label="Your code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="32">
      <button type="button" id="codeapply">Apply</button>
    </div>
  </div>
  <form id="form" class="hide" autocomplete="on">
    <div class="two">
      <label class="field">First name<input type="text" id="first" name="given-name" autocomplete="given-name" required></label>
      <label class="field">Last name<input type="text" id="last" name="family-name" autocomplete="family-name"></label>
    </div>
    <label class="field">Email (for your receipt)<input type="email" id="email" autocomplete="email" required></label>
    <label class="field">Mobile<input type="tel" id="phone" autocomplete="tel"></label>
    <label class="field">How did you hear about us? (optional)<select id="heard"><option value=""></option>${HEARD_FROM.map((h) => `<option>${h}</option>`).join('')}</select></label>
    ${terms}
    <button type="submit" id="pay">Pay</button>
    <p class="warn" id="error"></p>
    <p class="muted small" id="paynote">Card, Apple Pay or bank payment through Paystack. The full amount is paid now and your booking is confirmed straight away.</p>
  </form>
</div>
<script>
(function () {
  var slug = ${JSON.stringify(p.booking_slug)};
  var hasTerms = ${p.booking_terms ? 'true' : 'false'};
  var embed = ${embed ? 'true' : 'false'} && window.parent !== window;
  var preset = ${JSON.stringify(preset)};
  var code = ${JSON.stringify(code)};
  // In the website's page: tell it our height, so the frame never scrolls.
  if (embed) {
    var sendHeight = function () { window.parent.postMessage({ type: 'sg-booking-height', height: document.documentElement.scrollHeight }, '*'); };
    if (window.ResizeObserver) new ResizeObserver(sendHeight).observe(document.body);
    window.addEventListener('load', sendHeight); sendHeight();
  }
  // The visitor counter (src/services/site-analytics.js): what the guest
  // does here, never who they are. Inside the website's frame the website
  // has counted the visit; opened on its own, this page counts it.
  function count(kind, extra) {
    try {
      var msg = { k: kind, h: slug, p: location.pathname };
      for (var k in extra) msg[k] = extra[k];
      var body = JSON.stringify(msg);
      if (navigator.sendBeacon) navigator.sendBeacon('/book/visit', new Blob([body], { type: 'text/plain' }));
      else fetch('/book/visit', { method: 'POST', body: body, keepalive: true });
    } catch (e) { /* never in the guest's way */ }
  }
  if (!embed) {
    var qs = new URLSearchParams(location.search);
    count('pageview', { r: document.referrer, us: qs.get('utm_source'), um: qs.get('utm_medium'), uc: qs.get('utm_campaign'), g: qs.get('gclid') ? 1 : null, f: qs.get('fbclid') ? 1 : null });
  }
  // Paystack's checkout opens as the whole page, never inside the website's frame.
  function toCheckout(url) {
    if (!embed) { window.location.href = url; return; }
    try { window.top.location.href = url; } catch (e) { /* blocked: the link below */ }
    setTimeout(function () {
      $('error').innerHTML = '<a class="cont" target="_top" href="' + url.replace(/"/g, '&quot;') + '">Continue to secure payment →</a>';
    }, 1500);
  }
  var open = {}, minStay = {}, first = null, last = null, view = null, inDate = null, outDate = null, quote = null, plan = 'full';
  var $ = function (id) { return document.getElementById(id); };
  var iso = function (d) { return d.toISOString().slice(0, 10); };
  var add = function (s, n) { return iso(new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5)); };
  var rand = function (n) { return 'R' + Math.round(n).toLocaleString('en-US'); };
  var nice = function (s) { return new Date(s + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); };
  var longDay = function (s) { return new Date(s + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }); };
  // Half now and the rest later, when the stay is far enough off; else in full.
  function payText() { return plan === 'deposit' && quote.deposit ? 'Pay ' + rand(quote.deposit.amount) + ' now' : 'Pay ' + rand(quote.total); }
  function setPlan(p) {
    plan = quote && quote.deposit ? p : 'full';
    var boxes = document.querySelectorAll('.plan');
    for (var i = 0; i < boxes.length; i++) boxes[i].className = 'plan' + (boxes[i].getAttribute('data-plan') === plan ? ' on' : '');
    $('pay').textContent = payText();
    $('paynote').textContent = 'Card, Apple Pay or bank payment through Paystack. ' + (plan === 'deposit'
      ? 'Your booking is confirmed as soon as the deposit is paid. We send you a link for the balance before ' + longDay(quote.deposit.due) + '.'
      : 'The full amount is paid now and your booking is confirmed straight away.');
  }
  function freeBetween(a, b) { for (var d = a; d < b; d = add(d, 1)) if (!open[d]) return false; return true; }
  // A check-in is only offered when the shortest stay from it is free:
  // a lone open night under a two-night minimum is a dead end, not a date.
  function canStart(d) { return !!open[d] && freeBetween(d, add(d, Math.max(1, minStay[d] || 1))); }
  function canEnd(d) { return d > inDate && freeBetween(inDate, d) && (Date.parse(d) - Date.parse(inDate)) / 864e5 >= (minStay[inDate] || 1); }
  function draw() {
    var y = view.getUTCFullYear(), m = view.getUTCMonth();
    $('month').textContent = view.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    var start = new Date(Date.UTC(y, m, 1)), lead = (start.getUTCDay() + 6) % 7, days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    var html = ['Mo','Tu','We','Th','Fr','Sa','Su'].map(function (d) { return '<div class="dow">' + d + '</div>'; }).join('');
    for (var i = 0; i < lead; i++) html += '<span class="d empty"></span>';
    for (var n = 1; n <= days; n++) {
      var d = iso(new Date(Date.UTC(y, m, n)));
      // With a check-in chosen: a day can be the check-out when every
      // night up to it is free and the stay is long enough. The check-in
      // itself stays live (a second click clears it), and so does any
      // other day a stay could start on, so no choice is a dead end.
      var can = inDate && !outDate ? (d === inDate || canEnd(d) || canStart(d)) : canStart(d);
      var cls = 'd' + (can ? '' : ' off') + ((d === inDate || d === outDate) ? ' edge' : (inDate && outDate && d > inDate && d < outDate ? ' in' : ''));
      html += '<button type="button" class="' + cls + '" data-d="' + d + '"' + (can ? '' : ' disabled') + '>' + n + '</button>';
    }
    $('grid').innerHTML = html;
    $('prev').disabled = iso(start) <= first.slice(0, 8) + '01';
    $('next').disabled = iso(new Date(Date.UTC(y, m + 1, 1))) > last;
  }
  function pick(d) {
    if (inDate && !outDate && d === inDate) { inDate = null; $('hint').textContent = 'Choose your check-in date.'; }
    else if (inDate && !outDate && canEnd(d)) { outDate = d; $('hint').textContent = nice(inDate) + ' to ' + nice(outDate); price(); }
    else { inDate = d; outDate = null; quote = null; $('price').className = 'price hide'; $('form').className = 'hide';
      $('hint').textContent = 'Now choose your check-out date' + (minStay[d] > 1 ? ' (at least ' + minStay[d] + ' nights from ' + nice(d) + ').' : '.'); }
    draw();
  }
  function price() {
    var q = '?check_in=' + inDate + '&check_out=' + outDate + '&adults=' + $('adults').value + '&children=' + $('children').value + (code ? '&code=' + encodeURIComponent(code) : '');
    $('price').className = 'price'; $('price').textContent = 'Working out the price…';
    fetch('/book/' + slug + '/price' + q).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (res) {
      if (!res.ok) { $('price').innerHTML = '<span class="warn">' + (res.j.error || 'Not available') + '</span>'; $('form').className = 'hide'; return; }
      quote = res.j;
      if (!quote.bookable) { $('price').innerHTML = '<span class="warn">' + quote.reason + '</span>'; $('form').className = 'hide'; return; }
      count('select_dates');
      var d = quote.deposit;
      var stay = quote.nights + ' night' + (quote.nights === 1 ? '' : 's') + ' · cleaning fee included';
      $('price').innerHTML = (quote.code
        ? '<div class="row" style="border:0"><span>' + stay + '</span><span>' + rand(quote.before_code) + '</span></div>' +
          '<div class="row" style="border:0"><span>Returning-guest discount, ' + quote.code.percent + '%</span><span>−' + rand(quote.code.amount) + '</span></div>' +
          '<div class="row" style="border:0"><span>Total</span><b>' + rand(quote.total) + '</b></div>'
        : '<div class="row" style="border:0"><span>' + stay + '</span><b>' + rand(quote.total) + '</b></div>') +
        (quote.code_error ? '<div class="muted small">' + quote.code_error + '</div>' : '') +
        (quote.long_stay ? '<div class="muted small">Includes ' + quote.long_stay.percent + '% off the nightly rate for staying ' + quote.long_stay.from_nights + ' nights or more.</div>' : '') +
        (quote.airbnb_total > quote.total ? '<div class="saving">You save <b>' + rand(quote.airbnb_total - quote.total) + '</b> by booking direct <span class="muted">· ' + rand(quote.airbnb_total) + ' for the same stay on Airbnb</span></div>' : '') +
        (d ? '<div class="plans">' +
          '<label class="plan" data-plan="deposit"><input type="radio" name="plan" value="deposit"><span>Pay ' + rand(d.amount) + ' now<small>and ' + rand(d.balance) + ' by ' + longDay(d.due) + '</small></span></label>' +
          '<label class="plan" data-plan="full"><input type="radio" name="plan" value="full"><span>Pay ' + rand(quote.total) + ' now<small>the whole stay, nothing more to pay</small></span></label>' +
          '</div>' : '');
      $('form').className = '';
      $('codebox').className = quote.code ? 'codebox hide' : 'codebox';
      var radios = document.querySelectorAll('input[name=plan]');
      for (var i = 0; i < radios.length; i++) { radios[i].checked = radios[i].value === (d ? 'deposit' : 'full'); radios[i].onchange = function () { setPlan(this.value); }; }
      setPlan(d ? 'deposit' : 'full');
    }).catch(function () { $('price').innerHTML = '<span class="warn">Could not get the price. Please try again.</span>'; });
  }
  $('grid').addEventListener('click', function (e) { var d = e.target.getAttribute && e.target.getAttribute('data-d'); if (d && !e.target.disabled) pick(d); });
  $('prev').onclick = function () { view = new Date(Date.UTC(view.getUTCFullYear(), view.getUTCMonth() - 1, 1)); draw(); };
  $('next').onclick = function () { view = new Date(Date.UTC(view.getUTCFullYear(), view.getUTCMonth() + 1, 1)); draw(); };
  // A code given by phone or message can be typed in; the server decides what it is worth.
  $('codeask').onclick = function () {
    var open = $('codeform').className !== 'codeform';
    $('codeform').className = open ? 'codeform' : 'codeform hide';
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) $('codein').focus();
  };
  var applyCode = function () {
    var v = $('codein').value.replace(/\s+/g, '').toUpperCase();
    if (!v) return;
    code = v; if (inDate && outDate) price();
  };
  $('codeapply').onclick = applyCode;
  $('codein').onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); applyCode(); } };
  $('adults').onchange = $('children').onchange = function () { if (inDate && outDate) price(); };
  $('form').onsubmit = function (e) {
    e.preventDefault(); $('error').textContent = '';
    if (hasTerms && !$('agreed').checked) { $('error').textContent = 'Please accept the booking terms.'; return; }
    $('pay').disabled = true; $('pay').textContent = 'Taking you to payment…';
    fetch('/book/' + slug + '/reserve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      check_in: inDate, check_out: outDate, adults: Number($('adults').value), children: Number($('children').value),
      first_name: $('first').value, last_name: $('last').value, email: $('email').value, phone: $('phone').value, agreed: hasTerms ? $('agreed').checked : true,
      plan: plan, code: quote && quote.code ? code : null, heard_from: $('heard').value || null,
    }) }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (res) {
      if (res.ok && res.j.checkout_url) { count('begin_checkout'); toCheckout(res.j.checkout_url); return; }
      $('error').textContent = res.j.error || 'Could not start the payment.'; $('pay').disabled = false; $('pay').textContent = payText();
    }).catch(function () { $('error').textContent = 'Could not start the payment. Please try again.'; $('pay').disabled = false; });
  };
  fetch('/book/' + slug + '/availability').then(function (r) { return r.json(); }).then(function (a) {
    (a.open || []).forEach(function (d) { open[d] = true; }); minStay = a.min_stay || {}; first = a.from; last = a.to;
    var start = (a.open || []).filter(canStart)[0] || a.from;
    // Dates from the website's bar: chosen as if the guest had clicked them,
    // when the stay is free and long enough. Otherwise the calendar opens as usual.
    if (preset && open[preset.in] && freeBetween(preset.in, preset.out) && !(minStay[preset.in] > (Date.parse(preset.out) - Date.parse(preset.in)) / 864e5)) {
      start = preset.in; inDate = preset.in; outDate = preset.out;
      $('hint').textContent = nice(inDate) + ' to ' + nice(outDate); price();
    }
    view = new Date(Date.UTC(+start.slice(0, 4), +start.slice(5, 7) - 1, 1)); draw();
  }).catch(function () { $('hint').textContent = 'Could not load the calendar. Please refresh the page.'; });
})();
</script>`));
  } catch (err) {
    console.error('book page:', err.message);
    res.status(500).send(page('Something went wrong', '<div class="card"><h1>Something went wrong</h1><p class="muted">Please try again in a moment.</p></div>'));
  }
});

// The website's visitor counter. The website and the booking page send
// what a visitor does here (navigator.sendBeacon, so a text/plain body);
// see src/services/site-analytics.js. Always 204: a counter never breaks a page.
router.post('/visit', express.text({ type: '*/*', limit: '4kb' }), async (req, res) => {
  const origin = req.get('origin');
  if (origin && websiteOrigins().includes(origin)) { res.set('Access-Control-Allow-Origin', origin); res.set('Vary', 'Origin'); }
  let b = null;
  try { b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch { /* not ours */ }
  if (b && typeof b === 'object') {
    await analytics.record({
      kind: b.k, path: b.p, house: b.h, referrer: b.r,
      utm_source: b.us, utm_medium: b.um, utm_campaign: b.uc, gclid: b.g, fbclid: b.f,
      ip: req.ip, ua: req.get('user-agent'), lang: req.get('accept-language'),
    }).catch((err) => console.error('visit:', err.message));
  }
  res.status(204).end();
});

// The latest five-star reviews, for the website's pages to show. Public,
// readable from the website's own origin, cached for an hour.
router.get('/:slug/reviews', async (req, res) => {
  try {
    const p = await site.bySlug(req.params.slug);
    const origin = req.get('origin');
    if (origin && websiteOrigins().includes(origin)) { res.set('Access-Control-Allow-Origin', origin); res.set('Vary', 'Origin'); }
    if (!p) return res.status(404).json({ error: 'Not available' });
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(await reviews.forWebsite(p.id, { limit: Number(req.query.limit) || 6 }));
  } catch (err) { fail(res, err); }
});

// The page behind the thank-you message: write a review, recommend us.
// It needs a house on the website, but not a payment account.
const houseBySlug = (slug) => getOne('SELECT id, name, booking_slug FROM properties WHERE booking_slug = $1 AND public_booking', [slug]);

router.get('/:slug/thanks', async (req, res) => {
  try {
    const house = await houseBySlug(req.params.slug);
    res.set('Cache-Control', 'no-store');
    if (!house) return res.status(404).send(page('Not available', '<div class="card"><h1>Not available</h1><p class="muted">Check the link you were sent, or contact us.</p></div>'));
    const lang = ['en', 'de'].includes(req.query.lang) ? req.query.lang : req.acceptsLanguages('en', 'de') || 'en';
    res.set('Content-Security-Policy', "frame-ancestors 'self'");
    res.send(page(thanks.TEXT[lang].title, thanks.render(house, { lang, fonts: websiteFonts(websiteOrigins()[0]), bookingBase: baseUrl(req) }), lang));
  } catch (err) {
    console.error('thanks page:', err.message);
    res.status(500).send(page('Something went wrong', '<div class="card"><h1>Something went wrong</h1><p class="muted">Please try again in a moment.</p></div>'));
  }
});

router.post('/:slug/thanks', reviewLimiter, async (req, res) => {
  try {
    const house = await houseBySlug(req.params.slug);
    if (!house) return res.status(404).json({ error: 'later' });
    await guestReviews.submit(house, req.body || {});
    res.status(201).json({ ok: true });
  } catch (err) { fail(res, err); }
});

router.get('/:slug/availability', async (req, res) => {
  try {
    const p = await site.bySlug(req.params.slug);
    if (!p) return res.status(404).json({ error: 'Not available' });
    res.json(await site.availability(p));
  } catch (err) { fail(res, err); }
});

router.get('/:slug/price', async (req, res) => {
  try {
    const p = await site.bySlug(req.params.slug);
    if (!p) return res.status(404).json({ error: 'Not available' });
    const { check_in, check_out, adults, children, code } = req.query;
    res.json(site.publicPrice(await site.price(p, { checkIn: String(check_in || ''), checkOut: String(check_out || ''), adults: Number(adults || 2), children: Number(children || 0), code: code ? String(code) : null })));
  } catch (err) { fail(res, err); }
});

router.post('/:slug/reserve', reserveLimiter, async (req, res) => {
  try {
    const p = await site.bySlug(req.params.slug);
    if (!p) return res.status(404).json({ error: 'Not available' });
    const b = req.body || {};
    res.json(await site.reserve(p, {
      checkIn: String(b.check_in || ''), checkOut: String(b.check_out || ''), adults: b.adults, children: b.children,
      firstName: b.first_name, lastName: b.last_name, email: b.email, phone: b.phone, agreed: Boolean(b.agreed),
      plan: b.plan === 'deposit' ? 'deposit' : 'full', code: b.code ? String(b.code) : null,
      heardFrom: b.heard_from ? String(b.heard_from) : null,
      // Where this guest's visit to the website came from today, if we saw it.
      visitSource: await analytics.sourceOf(req.ip, req.get('user-agent')).catch(() => null),
    }, baseUrl(req)));
  } catch (err) { fail(res, err); }
});

return router;
}

module.exports = { bookRouter };

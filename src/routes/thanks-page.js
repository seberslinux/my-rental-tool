/**
 * The page a guest opens from the thank-you message: /book/<slug>/thanks.
 *
 * Two things, in English or German: write a review, and recommend the
 * house to a friend. The recommending link names itself (utm_source), so
 * the Website page shows how many visitors guests bring.
 */

const { esc } = require('./pay');
const { MAX_COMMENT, MAX_NAME } = require('../services/guest-reviews');

const TEXT = {
  en: {
    title: 'Thank you for staying with us',
    lead: (house) => `We hope you enjoyed ${house}.`,
    review: 'How was your stay?', stars: 'Your rating', star: (n) => `${n} out of 5`,
    words: 'Your review', name: 'Your first name',
    agree: 'You may show my review and first name on your website.',
    send: 'Send review', sending: 'Sending…', sent: 'Thank you! We read every review ourselves.',
    channel: 'Booked on Airbnb, Booking.com or Vrbo? Please leave your review there. It helps us most.',
    share: 'Recommend us', shareLead: 'Know somebody who would love it here? Send them our website.',
    message: 'We had a lovely stay here and can recommend it:',
    whatsapp: 'WhatsApp', facebook: 'Facebook', more: 'Share another way', copy: 'Copy link', copied: 'Copied', visit: 'Visit our website',
    errors: { stars: 'Please choose a rating.', comment: 'Please write a few words.', name: 'Please add your first name.', later: 'Could not send it. Please try again later.' },
    other: 'Deutsch',
  },
  de: {
    title: 'Danke für euren Aufenthalt',
    lead: (house) => `Wir hoffen, es hat euch in „${house}“ gefallen.`,
    review: 'Wie war euer Aufenthalt?', stars: 'Eure Bewertung', star: (n) => `${n} von 5`,
    words: 'Eure Rezension', name: 'Vorname',
    agree: 'Ihr dürft meine Rezension mit meinem Vornamen auf eurer Website zeigen.',
    send: 'Rezension senden', sending: 'Wird gesendet…', sent: 'Vielen Dank! Wir lesen jede Rezension selbst.',
    channel: 'Über Airbnb, Booking.com oder Vrbo gebucht? Dann schreibt eure Rezension bitte dort. Das hilft uns am meisten.',
    share: 'Empfehlt uns weiter', shareLead: 'Kennt ihr jemanden, dem es hier gefallen würde? Schickt einfach unsere Website.',
    message: 'Wir hatten hier einen wunderschönen Aufenthalt und können es sehr empfehlen:',
    whatsapp: 'WhatsApp', facebook: 'Facebook', more: 'Anders teilen', copy: 'Link kopieren', copied: 'Kopiert', visit: 'Zur Website',
    errors: { stars: 'Bitte wählt eine Bewertung.', comment: 'Bitte schreibt ein paar Worte.', name: 'Bitte gebt euren Vornamen an.', later: 'Das hat nicht geklappt. Bitte versucht es später noch einmal.' },
    other: 'English',
  },
};

/** The website, or the house's own booking page when there is none. */
function shareUrl(house, bookingBase) {
  const home = process.env.WEBSITE_URL ? `${process.env.WEBSITE_URL.replace(/\/$/, '')}/` : `${bookingBase}/book/${house.booking_slug}`;
  return `${home}?utm_source=recommended&utm_medium=guest&utm_campaign=${encodeURIComponent(house.booking_slug)}`;
}

function render(house, { lang, fonts, bookingBase }) {
  const t = TEXT[lang];
  const url = shareUrl(house, bookingBase);
  const text = `${t.message} ${url}`;
  // Inside a script a "<" could close it.
  const forScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
  return `
<style>${fonts}
  :root { --ink:#1f2427; --muted:#5c6568; --line:#dcd7cd; --bg:#efece6; --accent:#66797a; --accent-d:#4f6162 }
  body { font-family:"Figtree",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; font-weight:300 }
  .card { border-radius:4px; box-shadow:0 0 0 1px var(--line); margin-bottom:16px }
  h1, h2 { font-family:"Baskervville",Georgia,"Times New Roman",serif; font-weight:400; line-height:1.2 }
  h1 { font-size:28px; margin:0 0 8px; text-wrap:balance } h2 { font-size:21px; margin:0 0 6px } p { margin:0 }
  header { padding:0 0 24px; text-align:center } header a { display:inline-block; padding:10px; color:var(--muted); font-size:14px }
  fieldset { border:0; padding:0; margin:14px 0 0 } legend, .field { font-size:14px; color:var(--muted); padding:0 } .field { display:block; margin-top:14px }
  .stars { display:flex; flex-direction:row-reverse; justify-content:flex-end; margin-left:-6px }
  .stars input { position:absolute; opacity:0; width:1px; height:1px }
  .stars label { font-size:34px; line-height:48px; width:48px; text-align:center; color:#cfc9bd; cursor:pointer }
  .stars input:checked ~ label, .stars label:hover, .stars label:hover ~ label { color:#a8792b }
  .stars input:focus-visible + label { outline:2px solid var(--accent); border-radius:4px }
  textarea, input[type=text] { display:block; width:100%; margin-top:4px; padding:10px; border:1px solid var(--line); border-radius:3px; font:300 16px/1.45 inherit; font-family:inherit; font-size:16px; color:var(--ink); background:#fff }
  textarea { height:120px; resize:vertical }
  .check { display:flex; gap:10px; align-items:flex-start; margin-top:14px; font-size:15px } .check input { width:20px; height:20px; margin:1px 0 0; flex:none }
  button { font-family:inherit; border-radius:3px; font-size:15px; font-weight:500; background:var(--accent-d) } button:disabled { opacity:.5 }
  .ways { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:16px }
  .ways > * { display:flex; align-items:center; justify-content:center; width:auto; height:48px; margin:0; background:#fff; color:var(--ink); border:1px solid var(--line); border-radius:3px; font-size:15px; font-weight:500; text-decoration:none }
  .note { margin-top:14px; font-size:14px; color:var(--muted) } #error { margin-top:12px; color:#9b2c1d; font-size:15px } #error:empty { display:none } [hidden] { display:none !important }
</style>
<header>
  <h1>${esc(t.title)}</h1>
  <p class="muted">${esc(t.lead(String(house.name).trim()))}</p>
  <a href="?lang=${lang === 'de' ? 'en' : 'de'}" hreflang="${lang === 'de' ? 'en' : 'de'}">${esc(t.other)}</a>
</header>
<section class="card">
  <h2>${esc(t.review)}</h2>
  <form id="form" novalidate>
    <fieldset><legend>${esc(t.stars)}</legend><div class="stars">
      ${[5, 4, 3, 2, 1].map((n) => `<input type="radio" name="rating" id="s${n}" value="${n}"><label for="s${n}" aria-label="${esc(t.star(n))}">★</label>`).join('')}
    </div></fieldset>
    <label class="field">${esc(t.words)}<textarea id="comment" maxlength="${MAX_COMMENT}"></textarea></label>
    <label class="field">${esc(t.name)}<input type="text" id="name" maxlength="${MAX_NAME}" autocomplete="given-name"></label>
    <label class="check"><input type="checkbox" id="agree"><span>${esc(t.agree)}</span></label>
    <p id="error" role="alert"></p>
    <button type="submit" id="send">${esc(t.send)}</button>
  </form>
  <p id="sent" role="status" hidden>${esc(t.sent)}</p>
  <p class="note" id="channel">${esc(t.channel)}</p>
</section>
<section class="card">
  <h2>${esc(t.share)}</h2>
  <p class="muted">${esc(t.shareLead)}</p>
  <div class="ways">
    <a href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">${esc(t.whatsapp)}</a>
    <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}" target="_blank" rel="noopener">${esc(t.facebook)}</a>
    <button type="button" id="copy">${esc(t.copy)}</button>
    <button type="button" id="more" hidden>${esc(t.more)}</button>
    ${process.env.WEBSITE_URL ? `<a id="visit" href="${esc(process.env.WEBSITE_URL)}">${esc(t.visit)}</a>` : ''}
  </div>
</section>
<script>(function () {
  var t = ${forScript({ errors: t.errors, send: t.send, sending: t.sending, copy: t.copy, copied: t.copied, message: t.message })};
  var url = ${forScript(url)}, lang = ${forScript(lang)};
  var $ = function (id) { return document.getElementById(id); };
  $('form').onsubmit = function (e) {
    e.preventDefault();
    var star = document.querySelector('[name=rating]:checked');
    var missing = !star ? 'stars' : !$('comment').value.trim() ? 'comment' : !$('name').value.trim() ? 'name' : null;
    $('error').textContent = missing ? t.errors[missing] : '';
    if (missing) { (missing === 'stars' ? $('s5') : $(missing)).focus(); return; }
    var failed = function () { $('error').textContent = t.errors.later; $('send').disabled = false; $('send').textContent = t.send; };
    $('send').disabled = true; $('send').textContent = t.sending;
    fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      rating: Number(star.value), comment: $('comment').value, name: $('name').value, may_publish: $('agree').checked, language: lang,
    }) }).then(function (r) { if (!r.ok) return failed(); $('form').hidden = true; $('channel').hidden = true; $('sent').hidden = false; }).catch(failed);
  };
  $('copy').onclick = function () {
    if (!navigator.clipboard) { window.prompt(t.copy, url); return; }
    navigator.clipboard.writeText(url).then(function () { $('copy').textContent = t.copied; setTimeout(function () { $('copy').textContent = t.copy; }, 1500); }, function () { window.prompt(t.copy, url); });
  };
  if (navigator.share) { $('more').hidden = false; $('more').onclick = function () { navigator.share({ text: t.message, url: url }).catch(function () {}); }; }
})();</script>`;
}

module.exports = { render, TEXT, shareUrl };

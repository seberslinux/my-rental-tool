/**
 * Loaded before the server by `npm run local`, so the local copy has
 * guest messages to read and answer, and nothing in it leaves the machine.
 *
 * Every Smoobu call is replaced. The few the screens need answer from the
 * local database and from memory; the rest say they are not available.
 * Nothing runs on a schedule either: the morning jobs would otherwise read
 * Airbnb for listings that do not exist.
 */

const url = process.env.DATABASE_URL || '';
if (!/localhost|127\.0\.0\.1|host\.docker\.internal/.test(url)) {
  console.error('Sandbox: DATABASE_URL is not local. Not starting.');
  process.exit(1);
}

// Not a key: the routes only ask whether there is one before they call.
process.env.SMOOBU_API_KEY = 'local-sandbox';
require('node-cron').schedule = () => ({ start() {}, stop() {} });

const smoobu = require('../src/services/smoobu');
const { getAll } = require('../src/db/database');
for (const k of Object.keys(smoobu)) {
  if (typeof smoobu[k] === 'function') smoobu[k] = async () => { throw new Error(`the local copy has no Smoobu (${k})`); };
}

const at = (hoursAgo) => {
  const d = new Date(Date.now() - hoursAgo * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:00`;
};
let next = 1;
const guest = (h, message) => ({ id: next++, type: 1, subject: '', message, createdAt: at(h) });
const host = (h, message) => ({ id: next++, type: 2, subject: '', message, createdAt: at(h) });

/** By booking, from scripts/seed-local.js. */
const chats = {
  990005: [
    { ...host(400, 'Hi Gracey,\n\nThank you for booking The loft. The day before you arrive we send you everything you need.\n\nFrancesca & Stephan'), subject: 'Your stay at The loft is confirmed' },
    guest(50, 'Hi, we land at 14:00. Is an early check-in possible?'),
    host(49, 'Hi Gracey, the house will be ready from 14:00. See you then!'),
    guest(48, 'Perfect, thank you.'),
    { ...host(30, 'Hi Gracey,\n\nThe key box is next to the gate. Check-in is from 15:00.\n\nFrancesca & Stephan'), subject: 'Tomorrow at The loft: everything you need' },
    host(20, 'Welcome! I hope you found everything. Just write if you need something.'),
    guest(2, 'All lovely, thanks. Is there wood or charcoal for the braai?'),
  ],
  990006: [
    host(26, 'Hi Siba, looking forward to having you tomorrow. Check-in is from 15:00.'),
    guest(25, 'Thank you, see you soon!'),
  ],
  990008: [guest(5, 'Guten Tag, gibt es ein Kinderbett im Haus?')],
};

smoobu.getThreads = async ({ apartments = [] } = {}) => {
  const rows = await getAll(
    `SELECT b.smoobu_id, b.guest_name, p.smoobu_id AS apartment, p.name FROM bookings b JOIN properties p ON p.id = b.property_id
      WHERE b.smoobu_id = ANY($1)`, [Object.keys(chats).map(Number)]);
  const threads = rows.filter((r) => !apartments.length || apartments.map(String).includes(String(r.apartment))).map((r) => {
    const last = chats[r.smoobu_id][chats[r.smoobu_id].length - 1];
    return {
      apartment: { id: r.apartment, name: r.name }, booking: { id: Number(r.smoobu_id), guest_name: r.guest_name },
      latest_message: { id: last.id, type: last.type, text_content: last.message, created_at: last.createdAt },
    };
  });
  return { page_number: 1, page_count: 1, total_threads: threads.length, threads };
};
smoobu.getMessages = async (id) => ({ page: 1, page_count: 1, messages: chats[id] || [] });
smoobu.sendMessageToGuest = async (id, { messageBody }) => {
  (chats[id] || (chats[id] = [])).push(host(0, messageBody));
  console.log(`Sandbox: a reply to booking ${id} stayed here.`);
  return { status: 201 };
};
smoobu.getRates = async (apartment, from, to) => {
  const rows = await getAll(
    `SELECT r.date, r.price, r.min_stay, r.available FROM daily_rates r JOIN properties p ON p.id = r.property_id
      WHERE p.smoobu_id = $1 AND r.date >= $2 AND r.date <= $3`, [apartment, from, to]);
  return { data: { [apartment]: Object.fromEntries(rows.map((r) => [r.date, { price: r.price, min_length_of_stay: r.min_stay, available: r.available }])) } };
};
smoobu.setRatesForDates = async (apartment, dates, price, key, minStay) => {
  console.log(`Sandbox: Smoobu would set ${dates.join(', ')} to R${price}${minStay ? `, minimum stay ${minStay}` : ''}.`);
  return { ok: true };
};
let block = 1;
smoobu.blockDates = async (apartment, from, to) => {
  console.log(`Sandbox: Smoobu would close ${from} to ${to}.`);
  return { id: 900000 + block++ };
};
smoobu.unblockDates = async () => ({ ok: true });
console.log('Sandbox: no Smoobu, no schedules. Nothing leaves this machine.');

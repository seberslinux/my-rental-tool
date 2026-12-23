/**
 * Claude's tools for running the houses day to day: what is happening
 * today, maintenance, the shopping list, inventory and channel health.
 *
 * Each goes through the app's own route as the signed-in person. Guests
 * appear by first name only, and nobody's phone, email or PIN is passed
 * on.
 */

const { z } = require('zod');

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || null;
const PRIVATE = /phone|email|pin|password|token|secret|whatsapp/i;

/** A response with guests cut to first names and contact details left out. */
function scrub(value, key = '') {
  if (Array.isArray(value)) return value.map((v) => scrub(v, key));
  if (value && typeof value === 'object') {
    const guestish = key === 'guest' || key === 'next_arrival';
    return Object.fromEntries(Object.entries(value)
      .filter(([k]) => !PRIVATE.test(k))
      .map(([k, v]) => [k, guestish && k === 'name' ? firstName(v) : scrub(v, k)]));
  }
  if ((key === 'guest' || key === 'guest_name') && typeof value === 'string') return firstName(value);
  return value;
}

const ISSUE_FIELDS = ['id', 'property_id', 'property_name', 'title', 'description', 'category', 'status', 'priority', 'reported_date', 'resolved_date', 'cost', 'assigned_to', 'due_date', 'reported_by'];
const issueOf = (i) => Object.fromEntries(ISSUE_FIELDS.filter((k) => i[k] !== undefined).map((k) => [k, i[k]]));

function registerOperations({ tool, call, ok, qs, read }) {
  const record = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

  tool('get_today', {
    title: 'Today',
    description: 'The Home page: summary: how many things need doing this week and what is at risk (unsold nights, unpaid balances); what needs somebody (such as a departure with no cleaner going, open maintenance, supplies to buy; later: true means more than a week away) upcoming: arrivals and departures for the next seven days with times, guests (first name), nights and the cleaner going; each property\'s state now (who is staying, next arrival, cleaning status, blocks); the money for the coming month; and supplies still to buy. Use it for "what is happening today/this week".',
    inputSchema: { property_id: z.number().int().optional() },
    annotations: read,
  }, async ({ property_id }, extra) => {
    const data = await call(extra, { url: `/api/dashboard/today?${qs({ property_id })}` });
    // The summary's "today" and "next" lines are sentences with the
    // guest's full name in them, which a field-by-field scrub cannot
    // reach. `upcoming` carries the same facts with first names; the
    // to-do counts and the risks have no surname in them and stay.
    if (data && data.summary) data.summary = { todo: data.summary.todo, risks: data.summary.risks };
    return ok(scrub(data));
  });

  tool('list_maintenance', {
    title: 'Maintenance issues',
    description: 'Maintenance issues on your properties, most urgent first: title, description, category, status (open, in_progress, resolved), priority (urgent, high, medium, low), cost, who fixes it (assigned_to) and by when (due_date), who reported it, reported and resolved dates.',
    inputSchema: {
      property_id: z.number().int().optional(),
      status: z.enum(['open', 'in_progress', 'resolved']).optional(),
      priority: z.enum(['urgent', 'high', 'medium', 'low']).optional(),
    },
    annotations: read,
  }, async ({ property_id, status, priority }, extra) => {
    const issues = await call(extra, { url: `/api/maintenance?${qs({ property_id, status, priority })}` });
    return ok({ count: issues.length, issues: issues.map(issueOf) });
  });

  tool('log_maintenance', {
    title: 'Log a maintenance issue',
    description: 'Records a maintenance issue in the app (not sent to anyone): a broken geyser a guest reported, a loose tile a cleaner saw. Use when the user asks to log something; say what you logged.',
    inputSchema: {
      property_id: z.number().int(), title: z.string().trim().min(1).max(200),
      description: z.string().max(2000).optional(), category: z.string().max(60).optional().describe('Default General'),
      priority: z.enum(['urgent', 'high', 'medium', 'low']).optional().describe('Default medium'),
      cost: z.number().min(0).optional(), assigned_to: z.string().max(120).optional(), due_date: z.string().optional().describe('By when, YYYY-MM-DD'),
    },
    annotations: record,
  }, async (a, extra) => ok(issueOf(await call(extra, { method: 'POST', url: '/api/maintenance', body: a }))));

  tool('update_maintenance', {
    title: 'Update a maintenance issue',
    description: 'Changes a maintenance issue: its status (resolved records today as the resolved date), priority, title, description, cost, who fixes it or by when. Fields left out are unchanged.',
    inputSchema: {
      id: z.number().int(),
      status: z.enum(['open', 'in_progress', 'resolved']).optional(),
      priority: z.enum(['urgent', 'high', 'medium', 'low']).optional(),
      title: z.string().trim().min(1).max(200).optional(), description: z.string().max(2000).optional(),
      category: z.string().max(60).optional(), cost: z.number().min(0).optional(), assigned_to: z.string().max(120).optional(), due_date: z.string().optional().describe('By when, YYYY-MM-DD; empty clears it'),
    },
    annotations: { ...record, idempotentHint: true },
  }, async ({ id, status, ...fields }, extra) => {
    const changes = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    if (status && status !== 'resolved') changes.status = status;
    if (!status && Object.keys(changes).length === 0) throw new Error('Nothing to change');
    let issue;
    if (Object.keys(changes).length) issue = await call(extra, { method: 'PUT', url: `/api/maintenance/${id}`, body: changes });
    if (status === 'resolved') issue = await call(extra, { method: 'PATCH', url: `/api/maintenance/${id}/resolve` });
    return ok(issueOf(issue));
  });

  tool('list_supplies', {
    title: 'Shopping list',
    description: 'The supplies shopping list per property — what cleaners (or you) asked for: item, quantity, unit, notes, who added it, status (needed or purchased) and when.',
    inputSchema: {
      property_id: z.number().int().optional(),
      status: z.enum(['needed', 'purchased']).optional().describe('Default needed'),
    },
    annotations: read,
  }, async ({ property_id, status = 'needed' }, extra) => {
    const rows = (await call(extra, { url: '/api/supplies' }))
      .filter((r) => !property_id || r.property_id === property_id)
      .filter((r) => (status === 'purchased' ? r.status === 'purchased' : r.status !== 'purchased'));
    return ok({ count: rows.length, items: scrub(rows) });
  });

  tool('add_supplies', {
    title: 'Add to the shopping list',
    description: 'Puts items on a property\'s shopping list. One item per line in `items`; quantity and unit apply only when there is a single item.',
    inputSchema: {
      property_id: z.number().int(), items: z.string().trim().min(1).max(2000).describe('One item per line'),
      quantity: z.number().int().min(1).optional(), unit: z.string().max(30).optional(), notes: z.string().max(500).optional(),
    },
    annotations: record,
  }, async (a, extra) => ok(await call(extra, { method: 'POST', url: '/api/supplies', body: a })));

  tool('mark_supply_purchased', {
    title: 'Mark a supply bought',
    description: 'Ticks an item off the shopping list as bought. The id is from list_supplies.',
    inputSchema: { id: z.number().int() },
    annotations: { ...record, idempotentHint: true },
  }, async ({ id }, extra) => ok(await call(extra, { method: 'PATCH', url: `/api/supplies/${id}/purchased` })));

  tool('get_inventory', {
    title: 'Inventory',
    description: 'A property\'s inventory checklist — what should be there, by category, with the expected quantity — the list cleaners check at each clean.',
    inputSchema: { property_id: z.number().int() },
    annotations: read,
  }, async ({ property_id }, extra) => ok(scrub(await call(extra, { url: `/api/inventory/${property_id}` }))));

  tool('channel_health', {
    title: 'Channel health',
    description: 'The settings check, as last run: per property, whether rates sit between its floor and ceiling, how far ahead each channel is open, the channel markups and similar settings that have cost money when wrong, with what was found. refresh: true checks again now (reads Smoobu, changes nothing).',
    inputSchema: { refresh: z.boolean().optional() },
    annotations: { ...read, openWorldHint: true },
  }, async ({ refresh = false }, extra) => ok(scrub(await call(extra, refresh ? { method: 'POST', url: '/api/health/channels/run' } : { url: '/api/health/channels' }))));
}

module.exports = { registerOperations, scrub };

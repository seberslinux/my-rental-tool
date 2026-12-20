/**
 * Claude's pricing tools beyond set_rates: automatic (dynamic) pricing
 * and the rate plan with its strategies — the Rates page's two engines.
 *
 * Each goes through the page's own route as the signed-in person, so the
 * floors, ceilings and limits that page enforces apply here unchanged.
 */

const { z } = require('zod');

const { CATEGORIES } = require('../services/rate-plan');
const rule = z.object({
  price: z.number().positive().nullable().describe('Nightly Smoobu base rate; null removes the rule for these nights'),
  min_stay: z.number().int().min(1).max(30).nullable().optional(),
});

function registerPricing({ tool, call, ok, day, read }) {
  const write = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
  const settingsOf = async (extra, id) => (await call(extra, { url: `/api/properties/${id}/auto-pricing` })).settings;

  tool('get_auto_pricing', {
    title: 'Automatic pricing',
    description: 'Automatic (dynamic) pricing for one property: its settings (mode off/occupancy/balanced/revenue, floor, floors per month, ceiling, max_step % a day, horizon days), and for every open night ahead the market around it and the three recommendations (most nights sold, balanced, most money) with what each would earn, plus the last price changes it sent to Smoobu. Prices are Smoobu base rates (before channel markup) unless a field says otherwise.',
    inputSchema: {
      property_id: z.number().int(),
      nights: z.number().int().min(1).max(180).optional().describe('How many open nights to list, soonest first; default 60'),
    },
    annotations: read,
  }, async ({ property_id, nights = 60 }, extra) => {
    const d = await call(extra, { url: `/api/properties/${property_id}/auto-pricing` });
    return ok({ ...d, nights: (d.nights || []).slice(0, nights), changes: (d.changes || []).slice(0, 30) });
  });

  tool('set_auto_pricing', {
    title: 'Change automatic pricing',
    description: 'Changes the automatic pricing settings of one property; anything left out keeps its current value. Mode off stops it; occupancy, balanced or revenue switch it on, and from then on the morning run reprices open nights in Smoobu by itself, live on every channel, within the floor, ceiling and daily step. Switching on needs a floor. Show the user the settings you will save and get their yes before calling.',
    inputSchema: {
      property_id: z.number().int(),
      mode: z.enum(['off', 'occupancy', 'balanced', 'revenue']).optional(),
      floor: z.number().positive().nullable().optional().describe('Lowest nightly base rate it may set'),
      floors: z.record(z.string().regex(/^(1[0-2]|[1-9])$/), z.number().positive().nullable()).optional().describe('Floor per month, "1"–"12"; null clears a month (it then uses floor). Replaces all month floors when given'),
      ceiling: z.number().positive().nullable().optional().describe('Highest nightly base rate it may set; null for none'),
      max_step: z.number().min(1).max(50).optional().describe('Most a night may move in one day, in %'),
      horizon: z.number().int().min(14).max(180).optional().describe('How many days ahead it prices'),
    },
    annotations: write,
  }, async ({ property_id, ...changes }, extra) => {
    const current = await settingsOf(extra, property_id);
    const next = { ...current, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) };
    await call(extra, { method: 'PUT', url: `/api/properties/${property_id}/auto-pricing`, body: next });
    return ok({ saved: true, settings: await settingsOf(extra, property_id) });
  });

  tool('run_auto_pricing', {
    title: 'Run automatic pricing now',
    description: 'Runs automatic pricing for one property now, as the morning run would: it sends the new nightly rates to Smoobu, live on every channel, and returns what changed. Only when automatic pricing is on. Tell the user it will change live prices and get their yes before calling; get_auto_pricing shows the recommendations first.',
    inputSchema: { property_id: z.number().int() },
    annotations: { ...write, idempotentHint: false },
  }, async ({ property_id }, extra) => ok(await call(extra, { method: 'POST', url: `/api/properties/${property_id}/auto-pricing/run` })));

  tool('get_pricing_rules', {
    title: 'Rate plan and strategies',
    description: `The rate plan of one property (a nightly base rate and minimum stay per kind of night: ${CATEGORIES.join(', ')}) and the pricing strategies on offer with this property's settings (on/off and parameters, e.g. last-minute discounts, gap fill, the floor). preview_pricing_rules shows what they would do to each night.`,
    inputSchema: { property_id: z.number().int() },
    annotations: read,
  }, async ({ property_id }, extra) => {
    const [plan, strategies] = await Promise.all([
      call(extra, { url: `/api/properties/${property_id}/rate-plan` }),
      call(extra, { url: `/api/properties/${property_id}/rate-strategies` }),
    ]);
    return ok({ ...plan, strategies });
  });

  tool('preview_pricing_rules', {
    title: 'Preview the rate plan',
    description: 'What the rate plan and strategies would set for each night from `from` to `to`: the current rate, the plan rate, the new rate after strategies and whether it changes, with totals in money and occupancy. Nothing is saved or sent. Pass plan and/or strategies to try settings that are not saved; left out, the saved ones are used.',
    inputSchema: {
      property_id: z.number().int(), from: day, to: day,
      plan: z.partialRecord(z.enum(CATEGORIES), rule).optional().describe('A whole plan to try instead of the saved one'),
      strategies: z.record(z.string(), z.object({ enabled: z.boolean(), params: z.record(z.string(), z.any()).optional() })).optional().describe('Strategy settings to try instead of the saved ones, keyed as get_pricing_rules lists them'),
      changing_only: z.boolean().optional().describe('List only nights whose rate would change; default true'),
    },
    annotations: read,
  }, async ({ property_id, from, to, plan, strategies, changing_only = true }, extra) => {
    const d = await call(extra, { method: 'POST', url: `/api/properties/${property_id}/rate-plan/preview`, body: { from, to, plan, strategies } });
    const rows = (d.rows || []).filter((r) => !changing_only || r.changes).map(({ views, ...r }) => r);
    return ok({ ...d, rows });
  });

  tool('save_pricing_rules', {
    title: 'Save the rate plan or strategies',
    description: 'Saves rate plan rules and/or strategy settings for one property. Plan categories left out keep their current rule; a price of null removes that rule. Strategies left out are unchanged. This only saves the rules: nothing reaches Smoobu until apply_pricing_rules (or automatic pricing) runs. Confirm the changes with the user before calling.',
    inputSchema: {
      property_id: z.number().int(),
      plan: z.partialRecord(z.enum(CATEGORIES), rule).optional(),
      strategies: z.record(z.string(), z.object({ enabled: z.boolean(), params: z.record(z.string(), z.any()).optional() })).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ property_id, plan, strategies }, extra) => {
    if (!plan && !strategies) throw new Error('Give a plan, strategies, or both');
    if (plan) {
      const { plan: current } = await call(extra, { url: `/api/properties/${property_id}/rate-plan` });
      await call(extra, { method: 'PUT', url: `/api/properties/${property_id}/rate-plan`, body: { plan: { ...current, ...plan } } });
    }
    if (strategies) {
      await call(extra, { method: 'PUT', url: `/api/properties/${property_id}/rate-strategies`, body: { config: strategies } });
    }
    const [saved, savedStrategies] = await Promise.all([
      call(extra, { url: `/api/properties/${property_id}/rate-plan` }),
      call(extra, { url: `/api/properties/${property_id}/rate-strategies` }),
    ]);
    return ok({ saved: true, plan: saved.plan, strategies: savedStrategies.config });
  });

  tool('apply_pricing_rules', {
    title: 'Apply the rate plan in Smoobu',
    description: 'Sends the saved rate plan and strategies to Smoobu for every night from `from` to `to`: the nights preview_pricing_rules marks as changing get their new rate and minimum stay, live on every channel. Show the user the preview (how many nights change and the totals) and get their yes before calling.',
    inputSchema: { property_id: z.number().int(), from: day, to: day },
    annotations: write,
  }, async ({ property_id, from, to }, extra) => ok(await call(extra, {
    method: 'POST', url: `/api/properties/${property_id}/rate-plan/apply`, body: { from, to },
  })));
}

module.exports = { registerPricing };

/**
 * Phase 3 expansion offers: who gets an offer, which one, and that the money is only ever live.
 */
import { describe, expect, it } from 'vitest';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  annualSavingsCents, companyDomainOf, expansionDue, expansionOfferFor,
  EXPANSION_MIN_ACTIVE_DAYS, EXPANSION_MIN_TENURE_DAYS,
} from './core';
import { PRO_ANNUAL_AMOUNT_CENTS, proAnnualPriceCents, stillRelevant, type LiveState } from './live-state';
import { expansionCandidatesFromStripe, queueExpansionOffers, type ExpansionCandidate } from './ops';
import { CHECKOUT_PRODUCTS } from '@/lib/purchase-attribution';
import {
  MINDY_DAY_ANNUAL_PRICE_IDS,
  TEAM_SEAT_ANNUAL_PRICE_IDS,
  TEAM_SEAT_MONTHLY_PRICE_IDS,
} from '@/lib/billing/team-seat-plans';

const NOW = new Date('2026-12-17T12:00:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const MINDY = 'prod_UI5RXVGKsdywuf';
const TEAM_PRICE = 'price_1TZxaaK5zyiZ50PBzhQJ1Pk8';

describe('expansion rules (pure)', () => {
  it('company domains exclude personal mailboxes', () => {
    expect(companyDomainOf('Pat@Acme-Federal.example')).toBe('acme-federal.example');
    expect(companyDomainOf('pat@gmail.com')).toBeNull(); // secret-scan: allow (fake address, personal-mail test)
    expect(companyDomainOf('not an email')).toBeNull();
  });
  it('coworkers → team, none or unknown → annual', () => {
    expect(expansionOfferFor(2)).toBe('team_plan');
    expect(expansionOfferFor(0)).toBe('annual_offer');
    expect(expansionOfferFor(null)).toBe('annual_offer');
  });
  it('needs 45+ days and 3+ active days; unknown activity is never due', () => {
    expect(expansionDue(EXPANSION_MIN_TENURE_DAYS, EXPANSION_MIN_ACTIVE_DAYS)).toBe(true);
    expect(expansionDue(EXPANSION_MIN_TENURE_DAYS - 1, 7)).toBe(false);
    expect(expansionDue(100, EXPANSION_MIN_ACTIVE_DAYS - 1)).toBe(false);
    expect(expansionDue(100, null)).toBe(false);
  });
  it('savings are 12 monthly payments minus annual, and only when positive', () => {
    expect(annualSavingsCents(14900, 149000)).toBe(29800);
    expect(annualSavingsCents(4900, 149000)).toBeNull(); // grandfathered $49/mo would pay more
    expect(annualSavingsCents(null, 149000)).toBeNull();
  });
  it('the pinned Pro annual amount matches the Pro annual checkout', () => {
    expect(PRO_ANNUAL_AMOUNT_CENTS).toBe(CHECKOUT_PRODUCTS['mindy-pro-annual'].amountCents);
  });
});

const iter = <T,>(items: T[]) => ({ async *[Symbol.asyncIterator]() { for (const i of items) yield i; } });

describe('live Stripe lookups', () => {
  it('finds the live Pro annual price, skipping legacy/seat Team, monthly, non-1 interval_count and inactive amounts', async () => {
    const stripe = { prices: { list: () => iter([
      { id: 'price_mo', currency: 'usd', unit_amount: 14900, recurring: { interval: 'month', interval_count: 1 } },
      { id: TEAM_PRICE, currency: 'usd', unit_amount: 149000, recurring: { interval: 'year', interval_count: 1 } },
      { id: TEAM_SEAT_ANNUAL_PRICE_IDS[2], currency: 'usd', unit_amount: 149000, recurring: { interval: 'year', interval_count: 1 } },
      { id: MINDY_DAY_ANNUAL_PRICE_IDS[2], currency: 'usd', unit_amount: 149000, recurring: { interval: 'year', interval_count: 1 } },
      { id: 'price_biennial', currency: 'usd', unit_amount: 149000, recurring: { interval: 'year', interval_count: 2 } },
      { id: 'price_pro_yr', currency: 'usd', unit_amount: 149000, recurring: { interval: 'year', interval_count: 1 } },
    ]) } } as unknown as Stripe;
    expect(await proAnnualPriceCents(stripe)).toBe(149000);
    // Only a seat-based Team annual price or biennial price at $1,490 → never mistaken for Pro annual
    const teamOrBiennialOnly = { prices: { list: () => iter([
      { id: TEAM_SEAT_ANNUAL_PRICE_IDS[2], currency: 'usd', unit_amount: 149000, recurring: { interval: 'year', interval_count: 1 } },
      { id: MINDY_DAY_ANNUAL_PRICE_IDS[2], currency: 'usd', unit_amount: 149000, recurring: { interval: 'year', interval_count: 1 } },
      { id: 'price_biennial', currency: 'usd', unit_amount: 149000, recurring: { interval: 'year', interval_count: 2 } },
    ]) } } as unknown as Stripe;
    expect(await proAnnualPriceCents(teamOrBiennialOnly)).toBeNull();
    const none = { prices: { list: () => iter([{ id: 'price_old', currency: 'usd', unit_amount: 99000, recurring: { interval: 'year', interval_count: 1 } }]) } } as unknown as Stripe;
    expect(await proAnnualPriceCents(none)).toBeNull();
  });

  it('candidates are paying single-seat Pro Monthly subscribers only (skips legacy/seat Team, quarterly, multi-seat, and cancel_at_period_end)', async () => {
    const s = (
      id: string,
      price: string,
      interval: string,
      email: string,
      over: { product?: string; intervalCount?: number; quantity?: number; cancelAtPeriodEnd?: boolean; unitAmount?: number } = {},
    ) => ({
      id, status: 'active', cancel_at_period_end: !!over.cancelAtPeriodEnd,
      start_date: Math.floor((NOW.getTime() - 60 * DAY) / 1000), created: 0,
      items: {
        data: [{
          quantity: over.quantity ?? 1,
          price: {
            id: price,
            product: over.product ?? MINDY,
            unit_amount: over.unitAmount ?? 14900,
            recurring: { interval, interval_count: over.intervalCount ?? 1 },
          },
        }],
      },
      customer: { id: `cus_${id}`, email, name: 'Pat Example' },
    });
    const stripe = { subscriptions: { list: () => iter([
      s('a', 'price_pro_mo', 'month', 'pat@acme.example'),
      s('b', 'price_pro_yr', 'year', 'annual@acme.example'),
      s('c', TEAM_PRICE, 'month', 'team-legacy@acme.example'),
      s('c2', TEAM_SEAT_MONTHLY_PRICE_IDS[2], 'month', 'team-2seat@acme.example', { unitAmount: 24900 }),
      s('c5', TEAM_SEAT_MONTHLY_PRICE_IDS[5], 'month', 'team-5seat@acme.example', { unitAmount: 59900 }),
      s('d', 'price_x', 'month', 'other@acme.example', { product: 'prod_other' }),
      s('q', 'price_pro_qtr', 'month', 'quarterly@acme.example', { intervalCount: 3 }),
      s('m', 'price_pro_mo', 'month', 'two-seats@acme.example', { quantity: 2 }),
      s('x', 'price_pro_mo', 'month', 'canceling@acme.example', { cancelAtPeriodEnd: true }),
    ]) } } as unknown as Stripe;
    const out = await expansionCandidatesFromStripe(stripe, NOW);
    expect(out.map((c) => c.email)).toEqual(['pat@acme.example']);
    expect(out[0].monthlyCents).toBe(14900);
  });

  it('stillRelevant closes offers for seat-based Team plans, cancel_at_period_end, quarterly, and multi-seat subs', () => {
    const paying: LiveState = {
      customer: 'cus_1', email: 'pat@acme.example', name: 'Pat', pastDue: false,
      hasAppSubscription: true, interval: 'month', amountDueCents: null, currency: null,
      appStatus: 'active', appPriceId: 'price_pro_mo', appUnitAmountCents: 14900,
      appIntervalCount: 1, appQuantity: 1, appCancelAtPeriodEnd: false,
    };
    expect(stillRelevant('expansion', 'annual_offer', paying)).toBe(true);
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appPriceId: TEAM_SEAT_MONTHLY_PRICE_IDS[2] })).toBe(false);
    expect(stillRelevant('expansion', 'team_plan', { ...paying, appPriceId: TEAM_SEAT_MONTHLY_PRICE_IDS[3] })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appPriceId: TEAM_SEAT_ANNUAL_PRICE_IDS[2] })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appPriceId: MINDY_DAY_ANNUAL_PRICE_IDS[4] })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appCancelAtPeriodEnd: true })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appIntervalCount: 3 })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appQuantity: 2 })).toBe(false);
  });
});

// ── Minimal PostgREST stand-in for the calls queueExpansionOffers makes ──
type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>, opts: { failLikeOn?: string } = {}) {
  let nextId = 100;
  const likeRe = (p: string) => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`);
  return { from(table: string) {
    tables[table] ??= [];
    const preds: ((r: Row) => boolean)[] = [];
    let lim = Infinity; let insert: Row | null = null; let desc = false; let orderCol: string | null = null;
    let shouldFail = false;
    const run = () => {
      if (shouldFail) return { data: null, error: { message: 'simulated db read failure' } };
      if (insert) {
        const dup = tables[table].some((r) => r.source_event_id === insert!.source_event_id);
        if (dup) return { data: null, error: { code: '23505', message: 'dup' } };
        const row = { id: nextId++, status: 'new', attempts: 0, created_at: NOW.toISOString(), ...insert };
        tables[table].push(row);
        return { data: { id: row.id }, error: null };
      }
      let rows = tables[table].filter((r) => preds.every((p) => p(r)));
      if (orderCol) rows = [...rows].sort((a, z) => (String(a[orderCol!]) < String(z[orderCol!]) ? -1 : 1) * (desc ? -1 : 1));
      return { data: rows.slice(0, lim), error: null };
    };
    const b: Record<string, unknown> = {
      select() { return b; },
      insert(r: Row) { insert = r; return b; },
      eq(c: string, v: unknown) { preds.push((r) => r[c] === v); return b; },
      neq(c: string, v: unknown) { preds.push((r) => r[c] !== v); return b; },
      gte(c: string, v: string) { preds.push((r) => String(r[c]) >= v); return b; },
      gt(c: string, v: unknown) { preds.push((r) => (r[c] as number) > (v as number)); return b; },
      lt(c: string, v: string) { preds.push((r) => String(r[c]) < v); return b; },
      like(c: string, p: string) {
        if (opts.failLikeOn && table === opts.failLikeOn) shouldFail = true;
        preds.push((r) => likeRe(p).test(String(r[c])));
        return b;
      },
      not(c: string, op: string, p: string) { if (op === 'like') preds.push((r) => !likeRe(p).test(String(r[c]))); return b; },
      in(c: string, vs: unknown[]) { preds.push((r) => vs.includes(r[c])); return b; },
      order(c: string, o?: { ascending?: boolean }) { orderCol = c; desc = o?.ascending === false; return b; },
      limit(n: number) { lim = n; return b; },
      range(a: number, z: number) { lim = z - a + 1; return b; },
      maybeSingle() { return Promise.resolve(run()); },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej); },
    };
    return b;
  } } as unknown as SupabaseClient;
}

const ev = (email: string, daysAgo: number, type = 'tool_use') => ({ user_email: email, event_type: type, created_at: ago(daysAgo), metadata: {} });
const cand = (email: string, over: Partial<ExpansionCandidate> = {}): ExpansionCandidate => ({
  email, stripeCustomer: `cus_${email.split('@')[0]}`, name: 'Pat Example', startedAt: new Date(NOW.getTime() - 60 * DAY), monthlyCents: 14900, ...over,
});

describe('queueExpansionOffers', () => {
  it('queues an annual offer for a loyal solo customer, with facts and no hard-coded savings label or money on the row', async () => {
    const tables: Record<string, Row[]> = {
      user_engagement: [ev('pat@acme.example', 1, 'opportunity_search'), ev('pat@acme.example', 2), ev('pat@acme.example', 3), ev('pat@acme.example', 3, 'email_open')],
      growth_agent_queue: [],
    };
    const r = await queueExpansionOffers(fakeDb(tables), [cand('pat@acme.example')], { now: NOW, proAnnualCents: 149000 });
    expect(r.queued).toEqual(['annual_offer pat@acme.example']);
    const row = tables.growth_agent_queue[0];
    expect(row.workflow).toBe('expansion');
    const f = row.facts as Record<string, unknown>;
    expect(f).toMatchObject({ offer: 'annual_plan', first_name: 'Pat', months_active: 2, active_days_last_7d: 3, teammates_same_domain: 0, top_feature_used: 'opportunity search' });
    expect(f.offer).not.toBe('annual_2_months_free');
    expect(f).not.toHaveProperty('logins_last_7d');
    expect(f).not.toHaveProperty('savings');
  });

  it('keeps teammates_same_domain as null (never 0) when the coworker read fails', async () => {
    const tables: Record<string, Row[]> = {
      user_engagement: [ev('pat@acme.example', 1), ev('pat@acme.example', 2), ev('pat@acme.example', 3)],
      growth_agent_queue: [],
    };
    const r = await queueExpansionOffers(
      fakeDb(tables, { failLikeOn: 'user_engagement' }),
      [cand('pat@acme.example')],
      { now: NOW, proAnnualCents: 149000 },
    );
    expect(r.queued).toEqual(['annual_offer pat@acme.example']);
    const f = tables.growth_agent_queue[0].facts as Record<string, unknown>;
    expect(f.teammates_same_domain).toBeNull();
  });

  it('excludes email link_click events from active-day and coworker-activity counts', async () => {
    const tables: Record<string, Row[]> = {
      user_engagement: [
        // Clicker only clicked tracked email links on 4 different days: NOT product usage
        ev('clicker@one.example', 1, 'link_click'),
        ev('clicker@one.example', 2, 'link_click'),
        ev('clicker@one.example', 3, 'link_click'),
        ev('clicker@one.example', 4, 'link_click'),
        // Real user used Mindy on 3 days; coworker only clicked an email link (does NOT trigger team_plan)
        ev('pat@two.example', 1, 'tool_use'),
        ev('pat@two.example', 2, 'tool_use'),
        ev('pat@two.example', 3, 'tool_use'),
        ev('coworker@two.example', 2, 'link_click'),
      ],
      growth_agent_queue: [],
    };
    const r = await queueExpansionOffers(
      fakeDb(tables),
      [cand('clicker@one.example'), cand('pat@two.example')],
      { now: NOW, proAnnualCents: 149000 },
    );
    expect(r.queued).toEqual(['annual_offer pat@two.example']);
    expect((tables.growth_agent_queue[0].facts as Row).teammates_same_domain).toBe(0);
  });

  it('offers Team when coworkers on the same company domain use Mindy', async () => {
    const tables: Record<string, Row[]> = {
      user_engagement: [ev('pat@acme.example', 1), ev('pat@acme.example', 2), ev('pat@acme.example', 4), ev('lee@acme.example', 5)],
      growth_agent_queue: [],
    };
    const r = await queueExpansionOffers(fakeDb(tables), [cand('pat@acme.example')], { now: NOW, proAnnualCents: 149000 });
    expect(r.queued).toEqual(['team_plan pat@acme.example']);
    expect((tables.growth_agent_queue[0].facts as Row).teammates_same_domain).toBe(1);
  });

  it('skips new, quiet, grandfathered and recently offered customers', async () => {
    const busy = (e: string) => [ev(e, 1), ev(e, 2), ev(e, 3)];
    const tables: Record<string, Row[]> = {
      user_engagement: [...busy('new@one.example'), ev('quiet@two.example', 1), ev('quiet@two.example', 1), ...busy('old@three.example'), ...busy('again@four.example')],
      growth_agent_queue: [{ id: 1, workflow: 'expansion', stage: 'annual_offer', customer_email: 'again@four.example', status: 'rejected', created_at: ago(30), source_event_id: 'x' }],
    };
    const r = await queueExpansionOffers(fakeDb(tables), [
      cand('new@one.example', { startedAt: new Date(NOW.getTime() - 20 * DAY) }),
      cand('quiet@two.example'),
      cand('old@three.example', { monthlyCents: 4900 }),
      cand('again@four.example'),
    ], { now: NOW, proAnnualCents: 149000 });
    expect(r.queued).toEqual([]);
    expect(tables.growth_agent_queue).toHaveLength(1);
  });

  it('no live annual price → no annual offer is queued', async () => {
    const tables: Record<string, Row[]> = { user_engagement: [ev('pat@acme.com', 1), ev('pat@acme.com', 2), ev('pat@acme.com', 3)], growth_agent_queue: [] };
    const r = await queueExpansionOffers(fakeDb(tables), [cand('pat@acme.com')], { now: NOW, proAnnualCents: null });
    expect(r.queued).toEqual([]);
  });
});

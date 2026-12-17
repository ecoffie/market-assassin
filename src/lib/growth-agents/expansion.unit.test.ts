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
import { PRO_ANNUAL_AMOUNT_CENTS, proAnnualPriceCents } from './live-state';
import { expansionCandidatesFromStripe, queueExpansionOffers, type ExpansionCandidate } from './ops';
import { CHECKOUT_PRODUCTS } from '@/lib/purchase-attribution';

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
  it('finds the live Pro annual price, skipping Team, monthly and inactive amounts', async () => {
    const stripe = { prices: { list: () => iter([
      { id: 'price_mo', currency: 'usd', unit_amount: 14900, recurring: { interval: 'month' } },
      { id: TEAM_PRICE, currency: 'usd', unit_amount: 149000, recurring: { interval: 'year' } },
      { id: 'price_pro_yr', currency: 'usd', unit_amount: 149000, recurring: { interval: 'year' } },
    ]) } } as unknown as Stripe;
    expect(await proAnnualPriceCents(stripe)).toBe(149000);
    const none = { prices: { list: () => iter([{ id: 'price_old', currency: 'usd', unit_amount: 99000, recurring: { interval: 'year' } }]) } } as unknown as Stripe;
    expect(await proAnnualPriceCents(none)).toBeNull();
  });

  it('candidates are paying Pro Monthly subscribers only', async () => {
    const s = (id: string, price: string, interval: string, email: string, product = MINDY) => ({
      id, status: 'active', start_date: Math.floor((NOW.getTime() - 60 * DAY) / 1000), created: 0,
      items: { data: [{ price: { id: price, product, unit_amount: 14900, recurring: { interval } } }] },
      customer: { id: `cus_${id}`, email, name: 'Pat Example' },
    });
    const stripe = { subscriptions: { list: () => iter([
      s('a', 'price_pro_mo', 'month', 'pat@acme.com'),
      s('b', 'price_pro_yr', 'year', 'annual@acme.com'),
      s('c', TEAM_PRICE, 'month', 'team@acme.com'),
      s('d', 'price_x', 'month', 'other@acme.com', 'prod_other'),
    ]) } } as unknown as Stripe;
    const out = await expansionCandidatesFromStripe(stripe, NOW);
    expect(out.map((c) => c.email)).toEqual(['pat@acme.com']);
    expect(out[0].monthlyCents).toBe(14900);
  });
});

// ── Minimal PostgREST stand-in for the calls queueExpansionOffers makes ──
type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 100;
  const likeRe = (p: string) => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`);
  return { from(table: string) {
    tables[table] ??= [];
    const preds: ((r: Row) => boolean)[] = [];
    let lim = Infinity; let insert: Row | null = null; let desc = false; let orderCol: string | null = null;
    const run = () => {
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
      gte(c: string, v: string) { preds.push((r) => String(r[c]) >= v); return b; },
      gt(c: string, v: unknown) { preds.push((r) => (r[c] as number) > (v as number)); return b; },
      lt(c: string, v: string) { preds.push((r) => String(r[c]) < v); return b; },
      like(c: string, p: string) { preds.push((r) => likeRe(p).test(String(r[c]))); return b; },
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
  it('queues an annual offer for a loyal solo customer, with facts and no money on the row', async () => {
    const tables: Record<string, Row[]> = {
      user_engagement: [ev('pat@acme.com', 1, 'opportunity_search'), ev('pat@acme.com', 2), ev('pat@acme.com', 3), ev('pat@acme.com', 3, 'email_open')],
      growth_agent_queue: [],
    };
    const r = await queueExpansionOffers(fakeDb(tables), [cand('pat@acme.com')], { now: NOW, proAnnualCents: 149000 });
    expect(r.queued).toEqual(['annual_offer pat@acme.com']);
    const row = tables.growth_agent_queue[0];
    expect(row.workflow).toBe('expansion');
    const f = row.facts as Record<string, unknown>;
    expect(f).toMatchObject({ offer: 'annual_2_months_free', first_name: 'Pat', months_active: 2, logins_last_7d: 3, teammates_same_domain: 0, top_feature_used: 'opportunity search' });
    expect(f).not.toHaveProperty('savings');
  });

  it('offers Team when coworkers on the same company domain use Mindy', async () => {
    const tables: Record<string, Row[]> = {
      user_engagement: [ev('pat@acme.com', 1), ev('pat@acme.com', 2), ev('pat@acme.com', 4), ev('lee@acme.com', 5)],
      growth_agent_queue: [],
    };
    const r = await queueExpansionOffers(fakeDb(tables), [cand('pat@acme.com')], { now: NOW, proAnnualCents: 149000 });
    expect(r.queued).toEqual(['team_plan pat@acme.com']);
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

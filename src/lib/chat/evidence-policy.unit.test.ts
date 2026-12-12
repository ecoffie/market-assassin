import { describe, it, expect, vi, beforeEach } from 'vitest';

const payer = vi.hoisted(() => ({ kind: 'personal' as string, throws: false }));
vi.mock('@/lib/mcp/payer', () => ({ resolvePayer: async () => { if (payer.throws) throw new Error('db down'); return { kind: payer.kind }; } }));
const access = vi.hoisted(() => ({ tri: { level: 'free', source: 'free', trialEndsAt: null } as Record<string, unknown>, plan: 'free' as string, throws: false }));
vi.mock('@/lib/access/resolve-access', () => ({ resolveAccessTriState: async () => { if (access.throws) throw new Error('kv down'); return access.tri; } }));
vi.mock('@/lib/access/current-plan', () => ({ resolvePlan: async () => access.plan }));

import { CHAT_PRIVATE_READ_TOOLS } from './chat-tool-policy';
import {
  appPlanResolver, BUSINESS_INFO_SOURCES, BUSINESS_INFO_TOOLS, buildEvidence, businessInfoTouched, evidenceEligibility, evidenceForTurn,
  EVIDENCE_MAX_CHARS, EVIDENCE_MAX_RESULTS, type PlanResolver,
} from './evidence-policy';

/** Synthetic addresses only. */
const free: PlanResolver = async () => 'free';
const paid: PlanResolver = async () => 'paid';
const unknown: PlanResolver = async () => 'unknown';
const RESULTS = [{ tool: 'find_opportunities', content: '{"items":[{"title":"Navy IT"}]}' }];

beforeEach(() => { access.tri = { level: 'free', source: 'free', trialEndsAt: null }; access.plan = 'free'; access.throws = false; payer.kind = 'personal'; payer.throws = false; });

describe('evidenceEligibility: internal, listed test, or free plan resolved now; nothing inferred', () => {
  it('internal domain (exact) and listed test accounts never need a plan read', async () => {
    const never: PlanResolver = async () => { throw new Error('plan read'); };
    expect(await evidenceEligibility('Analyst@GovConGiants.com', { plan: never })).toEqual({ eligible: true, basis: 'internal' });
    expect(await evidenceEligibility('support-test@getmindy.invalid', { plan: never, env: { QUALITY_SAMPLE_TEST_ACCOUNTS: 'support-test@getmindy.invalid' } })).toEqual({ eligible: true, basis: 'test' });
  });
  it('a free-plan customer is eligible; paid (incl. trial, team) and unknown are not', async () => {
    expect(await evidenceEligibility('buyer@customer.invalid', { plan: free })).toEqual({ eligible: true, basis: 'free_plan' });
    expect(await evidenceEligibility('buyer@customer.invalid', { plan: paid })).toEqual({ eligible: false, reason: 'paid_plan' });
    expect(await evidenceEligibility('buyer@customer.invalid', { plan: unknown })).toEqual({ eligible: false, reason: 'plan_unknown' });
  });
  it('look-alike internal addresses go through the plan check like any customer', async () => {
    for (const e of ['a@govcongiants.com.customer.invalid', 'a@sub.govcongiants.com', 'govcongiants.com@customer.invalid']) {
      expect(await evidenceEligibility(e, { plan: paid })).toEqual({ eligible: false, reason: 'paid_plan' });
    }
    expect(await evidenceEligibility('', { plan: free })).toEqual({ eligible: false, reason: 'malformed' });
    expect(await evidenceEligibility(null, { plan: free })).toEqual({ eligible: false, reason: 'malformed' });
  });
});

describe('appPlanResolver: the app\'s own access resolvers', () => {
  it('free only when the tri-state check confirms free AND the plan reads free', async () => {
    expect(await appPlanResolver('x@customer.invalid')).toBe('free');
  });
  it('a trial or paid subscription is paid', async () => {
    access.tri = { level: 'pro', source: 'trial', trialEndsAt: 'x' };
    expect(await appPlanResolver('x@customer.invalid')).toBe('paid');
    access.tri = { level: 'pro', source: 'stripe', trialEndsAt: null };
    expect(await appPlanResolver('x@customer.invalid')).toBe('paid');
  });
  it('a Team or Enterprise seat on a free access read is paid', async () => {
    access.plan = 'team';
    expect(await appPlanResolver('x@customer.invalid')).toBe('paid');
    access.plan = 'enterprise';
    expect(await appPlanResolver('x@customer.invalid')).toBe('paid');
  });
  it('a Team pool seat is paid, whichever pool state the payer reports (resolvePlan alone fails open to free)', async () => {
    for (const kind of ['pool', 'selection_required', 'pool_unavailable']) {
      payer.kind = kind;
      expect(await appPlanResolver('x@customer.invalid')).toBe('paid');
    }
  });
  it('an unavailable or throwing payer read is unknown, never free', async () => {
    payer.kind = 'unavailable';
    expect(await appPlanResolver('x@customer.invalid')).toBe('unknown');
    payer.kind = 'personal'; payer.throws = true;
    expect(await appPlanResolver('x@customer.invalid')).toBe('unknown');
  });
  it('a personal payer on a free read stays free', async () => {
    payer.kind = 'personal';
    expect(await appPlanResolver('x@customer.invalid')).toBe('free');
  });
  it('a failed or unknown read is unknown (never free)', async () => {
    access.tri = { level: 'unknown', source: 'unknown', trialEndsAt: null };
    expect(await appPlanResolver('x@customer.invalid')).toBe('unknown');
    access.throws = true;
    expect(await appPlanResolver('x@customer.invalid')).toBe('unknown');
  });
});

describe('business information: a turn that touched it keeps no evidence', () => {
  it.each(Object.entries(BUSINESS_INFO_TOOLS).flatMap(([cat, tools]) => tools.map((t) => [cat, t])))('%s: %s', async (cat, tool) => {
    expect(businessInfoTouched({ tools: ['find_opportunities', tool] })).toBe(`tool:${cat}:${tool}`);
    expect(await evidenceForTurn({ email: 'a@govcongiants.com', tools: [tool], actingScopeKind: 'own', sources: [], results: RESULTS })).toEqual({ evidence_skipped: `business_info:tool:${cat}:${tool}` });
  });
  it.each(BUSINESS_INFO_SOURCES.map((s) => [s]))('source: %s', async (src) => {
    expect(await evidenceForTurn({ email: 'a@govcongiants.com', tools: ['find_opportunities'], actingScopeKind: 'own', sources: [src], results: RESULTS })).toEqual({ evidence_skipped: `business_info:source:${src}` });
  });
  it('every chat-private read tool is a business-information tool (a new private read tool cannot be missed)', () => {
    const covered = new Set<string>(Object.values(BUSINESS_INFO_TOOLS).flat());
    expect([...CHAT_PRIVATE_READ_TOOLS].filter((t) => !covered.has(t))).toEqual([]);
  });
  it.each([
    ['vault', 'find_my_documents'],
    ['market_watches', 'list_market_schedules'], ['market_watches', 'schedule_market_search'],
    ['market_watches', 'update_market_schedule'], ['market_watches', 'delete_market_schedule'],
    ['email_drafts', 'create_email_draft'],
  ])('%s: %s is named and blocks storage even for an internal owner', async (cat, tool) => {
    expect((BUSINESS_INFO_TOOLS as Record<string, readonly string[]>)[cat]).toContain(tool);
    expect(await evidenceForTurn({ email: 'a@govcongiants.com', tools: [tool], actingScopeKind: 'own', sources: [], results: RESULTS })).toEqual({ evidence_skipped: `business_info:tool:${cat}:${tool}` });
  });
  it('the categories Eric named are all present', () => {
    expect(Object.keys(BUSINESS_INFO_TOOLS)).toEqual(expect.arrayContaining(['vault', 'company_profile', 'past_performance', 'capability_statements_and_documents', 'proposal_drafting', 'referee']));
    expect(BUSINESS_INFO_SOURCES).toEqual(expect.arrayContaining(['uploaded_documents']));
  });
});

describe('evidenceForTurn: the write-time decision', () => {
  it.each(['client', 'unavailable'] as const)('acting scope %s: no evidence, whatever the owner plan, and no plan read', async (kind) => {
    const never: PlanResolver = async () => { throw new Error('plan read'); };
    for (const email of ['a@govcongiants.com', 'buyer@customer.invalid']) {
      expect(await evidenceForTurn({ email, tools: ['find_opportunities'], actingScopeKind: kind, sources: [], results: RESULTS }, { plan: never })).toEqual({ evidence_skipped: `acting_scope:${kind}` });
    }
  });
  it('eligible owner + market-data turn: evidence stored with its basis', async () => {
    expect(await evidenceForTurn({ email: 'buyer@customer.invalid', tools: ['find_opportunities'], actingScopeKind: 'own', sources: [], results: RESULTS }, { plan: free }))
      .toEqual({ evidence: ['find_opportunities: {"items":[{"title":"Navy IT"}]}'], evidence_basis: 'free_plan' });
  });
  it('a paid customer\'s turn stores nothing', async () => {
    expect(await evidenceForTurn({ email: 'buyer@customer.invalid', tools: ['find_opportunities'], actingScopeKind: 'own', sources: [], results: RESULTS }, { plan: paid })).toEqual({ evidence_skipped: 'paid_plan' });
  });
  it('plan change: free → paid stops new storage on the next turn', async () => {
    let plan: 'free' | 'paid' = 'free';
    const live: PlanResolver = async () => plan;
    const turn = { email: 'buyer@customer.invalid', tools: ['find_opportunities'], actingScopeKind: 'own' as const, sources: [], results: RESULTS };
    expect(await evidenceForTurn(turn, { plan: live })).toHaveProperty('evidence');
    plan = 'paid';
    expect(await evidenceForTurn(turn, { plan: live })).toEqual({ evidence_skipped: 'paid_plan' });
  });
  it('no tool results: nothing to store, and no plan read', async () => {
    const never: PlanResolver = async () => { throw new Error('plan read'); };
    expect(await evidenceForTurn({ email: 'buyer@customer.invalid', tools: [], actingScopeKind: 'own', sources: [], results: [] }, { plan: never })).toEqual({ evidence_skipped: 'no_tool_results' });
  });
  it('evidence is capped by count and length', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ tool: `t${i}`, content: 'x'.repeat(EVIDENCE_MAX_CHARS + 50) }));
    const ev = buildEvidence(many);
    expect(ev).toHaveLength(EVIDENCE_MAX_RESULTS);
    expect(ev[0].endsWith('… [cut]')).toBe(true);
    expect(ev[0].length).toBeLessThan(EVIDENCE_MAX_CHARS + 30);
  });
});

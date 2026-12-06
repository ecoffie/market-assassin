/**
 * Competition Health grounding contract (buyer-side mirror).
 *
 * The lib must be HONEST: a failed primary read surfaces the error (never a fake empty market);
 * set-aside % is computed from EXACT head-counts over the WHOLE set (never a sampled ratio — the
 * 1000-row-cap trap); supplier-base breadth comes from the population RPC, never a capped pull;
 * the awarded mix matches the CANONICAL agency name exactly; and the page never writes business data.
 *
 * Regression fixtures are RECORDED from production on 2026-10-06 (read-only), see
 * __fixtures__/competition-health-2026-10-06.json. The 2026-10-06 defect: the DoD card showed 712
 * distinct winners (a 1,000-row slice) against a real 4,763 across 17,742 notices, and an empty
 * awarded mix because ILIKE '%DEPT OF DEFENSE%' matched 0 of 24,617 "Department of Defense" rows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fixture from './__fixtures__/competition-health-2026-10-06.json';

/**
 * FLAKE FIX (2026-08-16): computeCompetitionHealth → computeCompetitionDepth issues live fetches to
 * api.usaspending.gov. Stub fetch to a deterministic empty result; depth has its own suite.
 */
import {
  computeCompetitionHealth, buildCompetitionPriorities, AWARDED_SETASIDE_LABELS, MIN_FIRST_TIME_LOOKBACK_DAYS,
} from './competition-health';

const realFetch = globalThis.fetch;
const realUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const realKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
beforeEach(() => {
  globalThis.fetch = vi.fn(async () =>
    new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  ) as unknown as typeof fetch;
  // No Supabase in unit → the external cache degrades to a straight fetcher call (no cache write).
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realUrl) process.env.NEXT_PUBLIC_SUPABASE_URL = realUrl;
  if (realKey) process.env.SUPABASE_SERVICE_ROLE_KEY = realKey;
});

const NOW = Date.parse(fixture.until);
type Res = { count?: number | null; data?: unknown; error?: { message: string } | null };
type Call = { table: string; ops: { op: string; args: unknown[] }[] };

/**
 * Filter-aware Supabase stub. Every builder call is RECORDED (so tests can assert what was queried
 * and that nothing was written); `resolve(call)` decides each query's result from its filters.
 */
function makeClient(opts: {
  resolve: (call: Call) => Res;
  rpc?: (fn: string, args: Record<string, unknown>) => Res;
}) {
  const calls: Call[] = [];
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const from = (table: string) => {
    const call: Call = { table, ops: [] };
    calls.push(call);
    const chain: Record<string, unknown> = {};
    const handler = {
      get(_t: unknown, prop: string) {
        if (prop === 'then') {
          return (resolve: (v: unknown) => void) => {
            const r = opts.resolve(call);
            resolve({ count: r.count ?? null, data: r.data ?? null, error: r.error ?? null });
          };
        }
        return (...args: unknown[]) => { call.ops.push({ op: prop, args }); return proxy; };
      },
    };
    const proxy: unknown = new Proxy(chain, handler as ProxyHandler<Record<string, unknown>>);
    return proxy;
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push({ fn, args });
    const r = opts.rpc ? opts.rpc(fn, args) : { error: { message: `function ${fn} does not exist` } };
    return { data: r.data ?? null, error: r.error ?? null };
  };
  return { client: { from, rpc } as unknown as Parameters<typeof computeCompetitionHealth>[0], calls, rpcCalls };
}

const eqOf = (call: Call, col: string) => call.ops.find((o) => o.op === 'eq' && o.args[0] === col)?.args[1];
const rowPulls = (calls: Call[]) => calls.filter((c) => !c.ops.some((o) => o.op === 'select' && (o.args[1] as { head?: boolean } | undefined)?.head));

/** Resolver backed by the recorded fixture. */
function fixtureResolver(agency: string, active = 1000, withSA = 400, opts: { deptExists?: boolean; notices?: number } = {}) {
  const deptExists = opts.deptExists ?? true;
  const recorded = (fixture.winners as Record<string, { awards: number }>)[agency];
  const notices = opts.notices ?? (recorded ? recorded.awards : 10);
  return (call: Call): Res => {
    if (call.table === 'sam_opportunities') {
      const isHead = call.ops.some((o) => o.op === 'select' && (o.args[1] as { head?: boolean } | undefined)?.head);
      const isScopeCheck = !isHead && call.ops.some((o) => o.op === 'select' && o.args[0] === 'department');
      if (isScopeCheck) return { data: deptExists ? [{ department: agency }] : [] };
      if (isHead && eqOf(call, 'notice_type') === 'Award Notice') return { count: notices };
      if (isHead) return { count: call.ops.some((o) => o.op === 'neq' && o.args[1] === 'NONE') ? withSA : active };
      return { data: [{ set_aside_code: 'SBA', naics_code: '236220' }] };
    }
    if (call.table === 'recompete_opportunities') {
      const ag = eqOf(call, 'awarding_agency') ?? eqOf(call, 'awarding_sub_agency');
      const col = eqOf(call, 'awarding_agency') != null ? 'awarding_agency' : 'awarding_sub_agency';
      const mix = (fixture.awardedMix as Record<string, Record<string, number>>)[`${col}=${ag}`] ?? {};
      const label = eqOf(call, 'set_aside_enriched') as string | undefined;
      if (label) return { count: mix[label] ?? 0 };
      return { count: Object.values(mix).reduce((a, b) => a + b, 0) };
    }
    return { error: { message: `unexpected table ${call.table} for ${agency}` } };
  };
}
const fixtureRpc = (fn: string, args: Record<string, unknown>): Res => {
  if (fn !== 'competition_health_winners') return { error: { message: 'unknown fn' } };
  const row = (fixture.winners as Record<string, unknown>)[args.p_department as string];
  return row ? { data: [row] } : { data: [{ awards: 0, distinct_winners: 0, awards_with_amount: 0, total_dollars: 0, top3_dollars: 0, first_time_winners: 0, lookback_start: null, top_winners: [] }] };
};

describe('competition-health grounding contract', () => {
  it('surfaces a primary-read failure as an error (never a fake empty market)', async () => {
    const { client } = makeClient({ resolve: () => ({ count: null, error: { message: 'db down' } }) });
    const h = await computeCompetitionHealth(client, 'TEST AGENCY', 90, NOW);
    expect(h.error).toContain('db down');
    expect(h.grounded).toBe(false);
  });

  it('computes set-aside % from EXACT head-counts (DoD screenshot: 8,667 of 22,906 = 37.8%)', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE', 22906, 8667), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(h.smallBizParticipation).toEqual({ activeOpps: 22906, withSetAside: 8667, pct: 37.8, status: 'measured', reason: null });
  });

  it('a failed set-aside count is UNKNOWN (pct null), never 0%', async () => {
    const { client } = makeClient({
      resolve: (c) => (c.ops.some((o) => o.op === 'neq' && o.args[1] === 'NONE') ? { count: null, error: { message: 'timeout' } } : { count: 500, data: [] }),
      rpc: fixtureRpc,
    });
    const h = await computeCompetitionHealth(client, 'X', 90, NOW);
    expect(h.smallBizParticipation.pct).toBeNull();
  });

  it('discloses that the open-notice mix is a sample when the active set exceeds the pull', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE', 22906, 8667), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(h.openNoticeSample).toEqual({ rows: 1, of: 22906, complete: false });
  });

  it('never fabricates the deferred metrics — they stay null + disclosed', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('X'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'X', 90, NOW);
    expect(h.supplierReach).toBeNull();
    expect(h.competitionDepth.avgBidders).toBeNull();
    expect(h.competitionDepth.grounded).toBe(false);
    expect(h.notYetMeasurable.length).toBe(1);
  });
});

describe('supplier-base breadth — population RPC, not a capped pull (2026-10-06 regression)', () => {
  it('DEFENSE reproduces 4,763 distinct winners across 17,742 notices (was 712 from a 1,000-row slice)', async () => {
    const { client, rpcCalls, calls } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(h.winners.complete).toBe(true);
    expect(h.winners.distinctWinners).toBe(4763);
    expect(h.winners.awardsWithAwardee).toBe(17742);
    expect(h.winners.distinctWinners).not.toBe(712);
    // concentration over the WHOLE population: 85.81B / 250.32B
    expect(h.winners.concentrationPct).toBe(34.3);
    expect(h.winners.topWinners[0].name).toBe('RAYTHEON COMPANY');
    // the window passed to the RPC is exactly the stated window
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].args).toMatchObject({ p_department: 'DEPT OF DEFENSE', p_until: new Date(NOW).toISOString() });
    expect(Date.parse(rpcCalls[0].args.p_until as string) - Date.parse(rpcCalls[0].args.p_since as string)).toBe(90 * 86400_000);
    // no award-notice ROW pull at all — the capped path is gone (only an exact head-count remains)
    expect(rowPulls(calls).some((c) => eqOf(c, 'notice_type') != null)).toBe(false);
  });

  it('first-time winners are population-level but flagged insufficient history (record starts 2026-03-16)', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(h.winners.firstTimeVendors).toBe(2764); // not the old "10 of the top 15"
    expect(h.winners.firstTime.lookbackStart).toBe('2026-03-16T00:00:00+00:00');
    expect(h.winners.firstTime.lookbackDays).toBeLessThan(MIN_FIRST_TIME_LOOKBACK_DAYS);
    expect(h.winners.firstTime.historySufficient).toBe(false);
    // ...so no "supplier base is broadening" claim may fire on it
    expect(buildCompetitionPriorities(h).some((p) => /broadening/i.test(p.title))).toBe(false);
  });

  it.each([
    ['INTERIOR, DEPARTMENT OF THE', 1526, 2299, 13.5],   // medium buyer, also over the 1,000 cap
    ['ENVIRONMENTAL PROTECTION AGENCY', 55, 68, 78.1],   // small buyer
  ])('%s: population figures from the recorded aggregate', async (agency, distinct, awards, conc) => {
    const { client } = makeClient({ resolve: fixtureResolver(agency), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, agency, 90, NOW);
    expect(h.winners.distinctWinners).toBe(distinct);
    expect(h.winners.awardsWithAwardee).toBe(awards);
    expect(h.winners.concentrationPct).toBe(conc);
  });

  it('RPC unavailable (migration not applied) → unknown, never zero, and no fallback row pull', async () => {
    const { client, calls } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE') }); // no rpc → "does not exist"
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(h.winners.complete).toBe(false);
    expect(h.winners.distinctWinners).toBeNull();
    expect(h.winners.firstTimeVendors).toBeNull();
    expect(h.winners.concentrationPct).toBeNull();
    expect(h.winners.error).toContain('does not exist');
    expect(rowPulls(calls).some((c) => eqOf(c, 'notice_type') != null)).toBe(false);
    expect(buildCompetitionPriorities(h).some((p) => /supplier/i.test(p.title))).toBe(false);
  });

  it('concentration watch still fires on a complete population (threshold rules preserved)', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('ENVIRONMENTAL PROTECTION AGENCY'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'ENVIRONMENTAL PROTECTION AGENCY', 90, NOW);
    const pr = buildCompetitionPriorities(h);
    expect(pr.some((p) => p.title === 'Awards are concentrated in a few suppliers' && p.body.includes('78.1%'))).toBe(true);
  });
});

describe('awarded set-aside mix — canonical identity, exact head-counts', () => {
  it('DEPT OF DEFENSE (the "DEPT OF X" form) finds all 24,617 enriched rows (keyword match found 0)', async () => {
    const { client, calls } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(fixture.keywordMatchBefore["awarding_agency ILIKE '%DEPT OF DEFENSE%'"]).toBe(0);
    expect(h.awardedSetAside.identity).toEqual({ name: 'Department of Defense', tier: 'toptier' });
    expect(h.awardedSetAside.total).toBe(24617);
    expect(h.awardedSetAsideMix.reduce((a, m) => a + m.count, 0)).toBe(24617);
    expect(h.awardedSetAsideMix[0]).toEqual({ label: 'Full & Open', count: 14645 });
    const rec = calls.filter((c) => c.table === 'recompete_opportunities');
    expect(rec.length).toBe(1 + AWARDED_SETASIDE_LABELS.length);
    expect(rec.every((c) => !c.ops.some((o) => o.op === 'ilike'))).toBe(true);
  });

  it.each([
    ['INTERIOR, DEPARTMENT OF THE', 'Department of the Interior', 2189],
    ['ENVIRONMENTAL PROTECTION AGENCY', 'Environmental Protection Agency', 221],
  ])('%s → %s (%i rows, exact)', async (agency, canonical, total) => {
    const { client } = makeClient({ resolve: fixtureResolver(agency), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, agency, 90, NOW);
    expect(h.awardedSetAside.identity?.name).toBe(canonical);
    expect(h.awardedSetAside.total).toBe(total);
  });

  it('a service branch matches on awarding_sub_agency (Navy: 5,299 rows)', async () => {
    const { client, calls } = makeClient({ resolve: fixtureResolver('DEPT OF THE NAVY'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF THE NAVY', 90, NOW);
    expect(h.awardedSetAside.identity).toEqual({ name: 'Department of the Navy', tier: 'subtier' });
    expect(h.awardedSetAside.total).toBe(5299);
    expect(calls.filter((c) => c.table === 'recompete_opportunities').every((c) => eqOf(c, 'awarding_sub_agency') === 'Department of the Navy')).toBe(true);
  });

  it('an unresolvable agency is refused, not guessed — no recompete query at all', async () => {
    const { client, calls } = makeClient({ resolve: fixtureResolver('SOME MADE-UP OFFICE'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'SOME MADE-UP OFFICE', 90, NOW);
    expect(h.awardedSetAside.identity).toBeNull();
    expect(h.awardedSetAsideMix).toEqual([]);
    expect(h.awardedSetAside.note).toContain("Can't confidently map");
    expect(calls.some((c) => c.table === 'recompete_opportunities')).toBe(false);
  });
});

describe('page load performs no business-data writes', () => {
  it('only reads tables and calls the read-only aggregate', async () => {
    const { client, calls, rpcCalls } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE'), rpc: fixtureRpc });
    await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    const WRITES = ['insert', 'update', 'upsert', 'delete'];
    expect(calls.flatMap((c) => c.ops.map((o) => o.op)).filter((op) => WRITES.includes(op))).toEqual([]);
    expect(new Set(calls.map((c) => c.table))).toEqual(new Set(['sam_opportunities', 'recompete_opportunities']));
    expect(rpcCalls.map((r) => r.fn)).toEqual(['competition_health_winners']);
  });

  it('the aggregate function is declared read-only (STABLE, no DML in its body)', async () => {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync('supabase/migrations/20261006_competition_health_winners.sql', 'utf8');
    const body = sql.split('AS $function$')[1].split('$function$')[0];
    expect(sql).toMatch(/\bSTABLE\b/);
    expect(body).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE)\b/i);
  });
});

describe('the depth interval is never presented as an agency-wide estimate (review 2026-10-06)', () => {
  it('the card renders the interval only together with its recency/non-random scope statement', async () => {
    const { readFileSync } = await import('node:fs');
    const page = readFileSync('src/app/admin/competition-health/page.tsx', 'utf8');
    const rendered = page.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(rendered).toContain('singleBidSampleInterval');
    expect(rendered).toContain('intervalScope');
    // no confidence-interval language in anything the card renders
    expect(rendered).not.toMatch(/95% CI|confidence interval/i);
    const block = rendered.slice(rendered.indexOf('singleBidSampleInterval &&'));
    expect(block.slice(0, 900)).toContain('intervalScope');
  });
});

describe('winner counts: measured vs genuine zero vs unavailable/unsupported (never a false zero)', () => {
  const ZERO_ROW = { awards: 0, distinct_winners: 0, awards_with_amount: 0, total_dollars: 0, top3_dollars: 0, first_time_winners: 0, lookback_start: '2026-03-16T00:00:00+00:00', top_winners: [] };

  it('MEASURED: a department with winners in the window', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(h.scope.status).toBe('department');
    expect(h.winners.status).toBe('measured');
    expect(h.winners.distinctWinners).toBe(4763);
    expect(h.winners.awardNoticesInWindow).toBe(17742);
    expect(h.smallBizParticipation.status).toBe('measured');
  });

  it('GENUINE ZERO: a department WITH award notices in the window but none naming an awardee', async () => {
    const { client } = makeClient({
      resolve: fixtureResolver('LIBRARY OF CONGRESS', 14, 3, { notices: 5 }),
      rpc: () => ({ data: [ZERO_ROW] }),
    });
    const h = await computeCompetitionHealth(client, 'LIBRARY OF CONGRESS', 90, NOW);
    expect(h.winners.status).toBe('zero');
    expect(h.winners.distinctWinners).toBe(0);
    expect(h.winners.awardNoticesInWindow).toBe(5);
    expect(h.winners.reason).toContain('5 award notices');
  });

  it('UNAVAILABLE: a valid department with NO award notices in the window is not a zero', async () => {
    const { client } = makeClient({
      resolve: fixtureResolver('FEDERAL DEPOSIT INSURANCE CORPORATION', 20, 5, { notices: 0 }),
      rpc: () => ({ data: [ZERO_ROW] }),
    });
    const h = await computeCompetitionHealth(client, 'FEDERAL DEPOSIT INSURANCE CORPORATION', 90, NOW);
    expect(h.winners.status).toBe('unavailable');
    expect(h.winners.distinctWinners).toBeNull();
    expect(h.winners.awardNoticesInWindow).toBe(0);
    expect(h.winners.reason).toMatch(/No award notices/);
  });

  it('UNAVAILABLE: a sub-agency (Navy) — no department-keyed count is run, nothing reads as 0', async () => {
    const { client, rpcCalls, calls } = makeClient({ resolve: fixtureResolver('DEPT OF THE NAVY', 0, 0, { deptExists: false }), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF THE NAVY', 90, NOW);
    expect(h.scope.status).toBe('subagency');
    expect(h.winners.status).toBe('unavailable');
    expect(h.winners.reason).toMatch(/sub-agency/);
    expect(h.winners.distinctWinners).toBeNull();
    expect(h.winners.awardsWithAwardee).toBeNull();
    expect(h.smallBizParticipation.status).toBe('unavailable');
    expect(h.smallBizParticipation.pct).toBeNull();
    expect(rpcCalls).toHaveLength(0);
    // only the existence check touched sam_opportunities
    expect(calls.filter((c) => c.table === 'sam_opportunities')).toHaveLength(1);
    // the awarded mix is still measured at sub-agency level (5,299 rows) — unchanged
    expect(h.awardedSetAside.total).toBe(5299);
  });

  it('UNSUPPORTED: an unknown agency returns unsupported, not zero', async () => {
    const { client, rpcCalls } = makeClient({ resolve: fixtureResolver('SOME MADE-UP OFFICE', 0, 0, { deptExists: false }), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'SOME MADE-UP OFFICE', 90, NOW);
    expect(h.scope.status).toBe('unsupported');
    expect(h.winners.status).toBe('unsupported');
    expect(h.winners.distinctWinners).toBeNull();
    expect(h.winners.firstTimeVendors).toBeNull();
    expect(h.smallBizParticipation.status).toBe('unsupported');
    expect(rpcCalls).toHaveLength(0);
  });

  it('UNAVAILABLE: the aggregate failing is unknown, never zero', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE') });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(h.winners.status).toBe('unavailable');
    expect(h.winners.distinctWinners).toBeNull();
  });

  it('the page renders a number only for measured/zero; unavailable/unsupported get a reason, never "0"', async () => {
    const { readFileSync } = await import('node:fs');
    const page = readFileSync('src/app/admin/competition-health/page.tsx', 'utf8');
    expect(page).toContain("h.winners.status === 'unavailable' || h.winners.status === 'unsupported'");
    expect(page).toContain("sb.status !== 'measured'");
    const note = page.slice(page.indexOf('function StatusNote'), page.indexOf('function Kpi'));
    expect(note).toContain('never as zero');
    expect(note).not.toMatch(/toLocaleString|\{0\}/);
  });
});


describe('correctness fixes (2026-11-30 audit)', () => {
  /** A department of `active` notices whose sample (≤1,000 rows) spans 3+ NAICS, with exact per-code counts. */
  function naicsResolver(active: number, perCode: Record<string, number | null>, sampleRows: Array<{ naics_code: string }>) {
    return (call: Call): Res => {
      if (call.table !== 'sam_opportunities') return { count: 0 };
      const isHead = call.ops.some((o) => o.op === 'select' && (o.args[1] as { head?: boolean } | undefined)?.head);
      if (!isHead && call.ops.some((o) => o.op === 'select' && o.args[0] === 'department')) return { data: [{ department: 'TEST DEPT' }] };
      if (isHead && eqOf(call, 'notice_type') === 'Award Notice') return { count: 0 };
      const code = eqOf(call, 'naics_code') as string | undefined;
      if (isHead && code) { const n = perCode[code]; return n == null ? { count: null, error: { message: 'timeout' } } : { count: n }; }
      if (isHead) return { count: call.ops.some((o) => o.op === 'neq' && o.args[1] === 'NONE') ? 0 : active };
      return { data: sampleRows.map((r) => ({ set_aside_code: null, ...r })) };
    };
  }
  // The sample is 1,000 of 5,000 active notices; 700 of the sampled rows sit in 3 codes.
  const sample = [
    ...Array(300).fill({ naics_code: '111111' }), ...Array(250).fill({ naics_code: '222222' }), ...Array(150).fill({ naics_code: '333333' }),
    ...Array.from({ length: 300 }, (_, i) => ({ naics_code: String(400000 + i) })),
  ];

  it('NAICS top-3 share is population over population (the old code divided a 1,000-row sample by the full count)', async () => {
    const { client } = makeClient({ resolve: naicsResolver(5000, { '111111': 1500, '222222': 1250, '333333': 750 }, sample), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'TEST DEPT', 90, NOW);
    // Old: 700 / 5,000 = 14% → the priority could never fire. Exact: 3,500 / 5,000 = 70%.
    expect(h.marketCoverage.top3).toEqual({ codes: ['111111', '222222', '333333'], count: 3500, of: 5000, pct: 70 });
    expect(h.marketCoverage.distinctNaicsComplete).toBe(false);
    const p = buildCompetitionPriorities(h).find((x) => x.title === 'Your market is concentrated in a few codes');
    expect(p?.body).toMatch(/^70% of your active solicitations sit in just 3 NAICS\./);
    expect(p?.body).not.toContain('you buy across'); // the sample's distinct count is a lower bound: not quoted
  });

  it('a failed per-code count leaves top3 unknown and fires no concentration call', async () => {
    const { client } = makeClient({ resolve: naicsResolver(5000, { '111111': 1500, '222222': null, '333333': 750 }, sample), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'TEST DEPT', 90, NOW);
    expect(h.marketCoverage.top3).toBeNull();
    expect(buildCompetitionPriorities(h).some((x) => x.title === 'Your market is concentrated in a few codes')).toBe(false);
  });

  it('a null aggregate field stays unknown, never 0 (num() used to coerce null to 0)', async () => {
    const rpc = (): Res => ({ data: [{ awards: 40, distinct_winners: 12, awards_with_amount: null, total_dollars: null, top3_dollars: null, first_time_winners: null, lookback_start: null, top_winners: [{ name: 'A', total: null, awards: 3 }, { name: 'B', total: 10, awards: 1 }] }] });
    const { client } = makeClient({ resolve: fixtureResolver('X', 1000, 400, { notices: 40 }), rpc });
    const h = await computeCompetitionHealth(client, 'X', 90, NOW);
    expect(h.winners.status).toBe('measured');
    expect(h.winners.awardsWithAmount).toBeNull();
    expect(h.winners.firstTimeVendors).toBeNull();
    expect(h.winners.concentrationPct).toBeNull();
    expect(h.winners.topWinners).toEqual([{ name: 'B', total: 10, awards: 1 }]);
    expect(h.winners.amountBasis).toBe('award_notice_reported_amount');
  });

  it('a null winner count is unavailable, not a genuine zero', async () => {
    const rpc = (): Res => ({ data: [{ awards: 40, distinct_winners: null, awards_with_amount: 0, total_dollars: 0, top3_dollars: 0, first_time_winners: 0, lookback_start: null, top_winners: [] }] });
    const { client } = makeClient({ resolve: fixtureResolver('X', 1000, 400, { notices: 40 }), rpc });
    const h = await computeCompetitionHealth(client, 'X', 90, NOW);
    expect(h.winners.status).toBe('unavailable');
    expect(h.winners.distinctWinners).toBeNull();
  });

  it('the award-record card counts SERVED rows only and states its scope', async () => {
    const { client, calls } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    const rec = calls.filter((c) => c.table === 'recompete_opportunities');
    expect(rec.length).toBeGreaterThan(0);
    expect(rec.every((c) => c.ops.some((o) => o.op === 'is' && o.args[0] === 'quality_flag' && o.args[1] === null))).toBe(true);
    expect(h.awardedSetAside.basis).toEqual({ corpus: 'recompete_opportunities', servedOnly: true, window: 'all_records_on_file', keyedBy: 'usaspending_awarding_agency' });
  });

  it('the depth card names its real source (USASpending), not FPDS', async () => {
    const { readFileSync } = await import('node:fs');
    const page = readFileSync('src/app/admin/competition-health/page.tsx', 'utf8');
    expect(page).not.toMatch(/FPDS offers-received/);
  });
});

describe('audit R5/R8/R12 (2026-11-30)', () => {
  it('R5: a failed set-aside count leaves withSetAside null (unknown), never 0', async () => {
    const { client } = makeClient({
      resolve: (c) => (c.ops.some((o) => o.op === 'neq' && o.args[1] === 'NONE') ? { count: null, error: { message: 'timeout' } } : { count: 500, data: [{ department: 'X' }] }),
      rpc: fixtureRpc,
    });
    const h = await computeCompetitionHealth(client, 'X', 90, NOW);
    expect(h.smallBizParticipation.withSetAside).toBeNull();
    expect(h.smallBizParticipation.pct).toBeNull();
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('src/app/admin/competition-health/page.tsx', 'utf8')).toContain("sb?.withSetAside == null ? 'unknown'");
  });
  it('R8: the three agency identities are returned side by side', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('DEPT OF DEFENSE'), rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'DEPT OF DEFENSE', 90, NOW);
    expect(h.identities.samDepartment).toBe('DEPT OF DEFENSE');
    expect(h.identities.awardRecord).toEqual({ name: 'Department of Defense', tier: 'toptier' });
    expect('depthAgency' in h.identities).toBe(true);
  });
  it('R12: the first-time KPI label states the lookback start', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('src/app/admin/competition-health/page.tsx', 'utf8')).toMatch(/record since \$\{h\.winners\.firstTime\.lookbackStart/);
  });
});

describe('JOB 48 follow-ups', () => {
  it('the depth cache key is the resolved identity: three spellings of the Navy share one entry', async () => {
    const { depthCacheParams } = await import('./competition-depth');
    const { resolveAgencyIdentity } = await import('./competition-depth');
    const keys = ['DEPT OF THE NAVY', 'Department of the Navy', 'DEPARTMENT OF THE NAVY'].map((a) => {
      const id = resolveAgencyIdentity(a);
      return JSON.stringify(depthCacheParams({ identity: `${id.tier}:${id.name}`, sampleSize: 100 }));
    });
    expect(new Set(keys).size).toBe(1);
    const src = (await import('node:fs')).readFileSync('src/lib/analytics/competition-depth.ts', 'utf8');
    expect(src).not.toMatch(/\{ agency: AG, sampleSize/); // the old per-spelling key
    expect(src).toContain('return { ...value, agency: AG };');
  });
  it('top3 is unknown when separate counts overshoot the active total (never > 100%)', async () => {
    const sample = [...Array(400).fill({ naics_code: '111111' }), ...Array(300).fill({ naics_code: '222222' }), ...Array(300).fill({ naics_code: '333333' })];
    const resolve = (call: Call): Res => {
      const isHead = call.ops.some((o) => o.op === 'select' && (o.args[1] as { head?: boolean } | undefined)?.head);
      if (!isHead && call.ops.some((o) => o.op === 'select' && o.args[0] === 'department')) return { data: [{ department: 'T' }] };
      if (isHead && eqOf(call, 'notice_type') === 'Award Notice') return { count: 0 };
      if (isHead && eqOf(call, 'naics_code')) return { count: 400 };
      if (isHead) return { count: call.ops.some((o) => o.op === 'neq' && o.args[1] === 'NONE') ? 0 : 1000 };
      return { data: sample.map((r) => ({ set_aside_code: null, ...r })) };
    };
    const { client } = makeClient({ resolve, rpc: fixtureRpc });
    const h = await computeCompetitionHealth(client, 'T', 90, NOW);
    expect(h.marketCoverage.top3).toBeNull(); // 1,200 > 1,000
  });
  it('the "healthy" priority only fires on a KNOWN set-aside count', () => {
    const h = { smallBizParticipation: { activeOpps: 100, withSetAside: null, pct: 40, status: 'measured', reason: null } } as unknown as Parameters<typeof buildCompetitionPriorities>[0];
    const pr = buildCompetitionPriorities({ ...h, marketCoverage: { distinctNaics: 0, distinctNaicsComplete: false, topNaics: [], top3: null }, competitionDepth: { grounded: false }, winners: { complete: false } } as never);
    expect(pr.some((p) => p.title.startsWith('Small-business participation'))).toBe(false);
  });
  it('placeholder awardees are not winners, and the TS and SQL lists match', async () => {
    const { isPlaceholderAwardee, PLACEHOLDER_AWARDEE_RE } = await import('./competition-health');
    for (const n of ['See List', 'SEE LIST.', 'Various', 'Multiple Awardees', 'TBD', 'N/A', 'see attached:']) expect(isPlaceholderAwardee(n)).toBe(true);
    for (const n of ['Seelist Corp', 'Various Systems LLC', 'Multiple Choice Inc', 'Acme']) expect(isPlaceholderAwardee(n)).toBe(false);
    const sql = (await import('node:fs')).readFileSync('supabase/migrations/20261130_competition_health_winners_placeholders.sql', 'utf8');
    const sqlRe = sql.match(/!~ '(\^[^']+\$)'/)![1];
    expect(sqlRe).toBe(PLACEHOLDER_AWARDEE_RE.source.replace(/\\\//g, '/'));
    expect(sql.match(/!~ '/g)).toHaveLength(2); // window AND prior history
    expect(sql).toMatch(/NOT APPLIED/);
    const rpc = (): Res => ({ data: [{ awards: 10, distinct_winners: 3, awards_with_amount: 3, total_dollars: 100, top3_dollars: 90, first_time_winners: 0, lookback_start: '2026-03-16', top_winners: [{ name: 'See List', total: 9e9, awards: 1 }, { name: 'Acme', total: 50, awards: 2 }] }] });
    const { client } = makeClient({ resolve: fixtureResolver('X', 1000, 400, { notices: 10 }), rpc });
    const h = await computeCompetitionHealth(client, 'X', 90, NOW);
    expect(h.winners.topWinners.map((w) => w.name)).toEqual(['Acme']);
  });
});

describe('placeholder in the RPC totals withholds the concentration share (Reviewer B on #2831)', () => {
  const rpcWith = (tw: Array<{ name: string; total: number; awards: number }>) => (): Res => ({ data: [{ awards: 10, distinct_winners: 12, awards_with_amount: 10, total_dollars: 1000, top3_dollars: 900, first_time_winners: 0, lookback_start: '2026-03-16', top_winners: tw }] });
  it('a placeholder ranked in the top 3 → concentrationPct null with a reason; the list hides it', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('X', 1000, 400, { notices: 10 }), rpc: rpcWith([{ name: 'Acme', total: 500, awards: 2 }, { name: 'See List', total: 300, awards: 1 }, { name: 'Beta', total: 100, awards: 1 }]) });
    const h = await computeCompetitionHealth(client, 'X', 90, NOW);
    expect(h.winners.concentrationPct).toBeNull();
    expect(h.winners.concentrationNote).toMatch(/placeholder/);
    expect(h.winners.topWinners.map((w) => w.name)).toEqual(['Acme', 'Beta']);
  });
  it('a placeholder outside the top 3 with zero dollars does not withhold the share', async () => {
    const { client } = makeClient({ resolve: fixtureResolver('X', 1000, 400, { notices: 10 }), rpc: rpcWith([{ name: 'A', total: 500, awards: 1 }, { name: 'B', total: 300, awards: 1 }, { name: 'C', total: 100, awards: 1 }, { name: 'See List', total: 0, awards: 1 }]) });
    const h = await computeCompetitionHealth(client, 'X', 90, NOW);
    expect(h.winners.concentrationPct).toBe(90);
    expect(h.winners.concentrationNote).toBeNull();
  });
});

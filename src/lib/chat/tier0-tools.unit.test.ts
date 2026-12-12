/**
 * Tier-0 chat tools — isolation + behavior tests.
 *
 * The isolation tests here are the MERGE-BLOCKING gate from
 * tasks/PRD-mindy-chat-data-core.md §7. If any of them fail, a user's chat could
 * reach another user's crown-jewel data — do not ship.
 */
import { describe, it, expect, vi } from 'vitest';
import { makeTier0Tools, TIER0_TOOL_DEFS, TIER0_TOOL_NAMES, PIPELINE_SCAN_CAP, type Tier0Db } from './tier0-tools';

// Mock the Vault loader so searchMyVault tests don't hit the real DB. We capture
// the email it was called with to prove the bound email flows through.
const vaultCalls: string[] = [];
const vaultOpts: unknown[] = [];
const matchCalls: Array<{ email: string; requirement: string }> = [];
vi.mock('@/lib/proposal/evidence-match', () => ({
  matchRequirementsToEvidence: vi.fn(async (email: string, reqs: Array<{ requirement: string }>) => {
    matchCalls.push({ email, requirement: reqs[0]?.requirement });
    return [{ requirementId: 'q', requirement: reqs[0]?.requirement, evidence: [{ kind: 'past_performance', id: 'pp-1', label: 'DLA Tubing', detail: '', score: 1 }], gap: false }];
  }),
}));
vi.mock('@/lib/proposal/loaders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/proposal/loaders')>()),
  loadVaultContext: vi.fn(async (email: string, _section: string, opts?: unknown) => {
    vaultOpts.push(opts);
    vaultCalls.push(email);
    if (email === 'empty@x.com') return { has_any: false };
    return {
      has_any: true,
      identity: { company_name: 'Acme Fed' },
      past_performance: [{ id: 'pp-1', contract_title: 'DLA Tubing', agency: 'DLA' }],
      capabilities: [{ id: 'c-1', capability_name: 'Machining', description: 'CNC machining' }],
    };
  }),
}));

/**
 * A stub Supabase that RECORDS the filters applied, so a test can assert the
 * query was scoped to the bound email. Returns `rows` as the final result.
 */
function stubDb(rows: unknown[], captured: { table?: string; cols?: string; filters: Array<[string, string]> }): Tier0Db {
  const makeChain = () => {
    const chain: Record<string, unknown> = {};
    chain.eq = (col: string, val: string) => {
      captured.filters.push([col, val]);
      return chain;
    };
    chain.order = () => chain;
    chain.limit = async () => ({ data: rows, error: null });
    chain.range = async (from: number, to: number) => ({ data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null, count: rows.length });
    return chain;
  };
  return {
    from(table: string) {
      captured.table = table;
      return { select: (cols: string) => { captured.cols = cols; return makeChain(); } };
    },
  } as unknown as Tier0Db;
}

describe('Tier-0 tool definitions — isolation by schema', () => {
  it('exposes NO email/user/workspace argument on any tool (model cannot request another user)', () => {
    for (const def of TIER0_TOOL_DEFS) {
      const props = Object.keys(def.function.parameters.properties || {});
      expect(props).not.toContain('email');
      expect(props).not.toContain('user_email');
      expect(props).not.toContain('user');
      expect(props).not.toContain('workspace_id');
    }
  });

  it('forbids extra properties (additionalProperties:false) so a coerced field is schema-rejected', () => {
    for (const def of TIER0_TOOL_DEFS) {
      expect(def.function.parameters.additionalProperties).toBe(false);
    }
  });

  it('registers exactly the two Phase-1 tools', () => {
    expect([...TIER0_TOOL_NAMES].sort()).toEqual(['get_my_pipeline', 'search_my_pursuit_documents', 'search_my_vault']);
  });
});

describe('get_my_pipeline — scoped to the bound email', () => {
  it('filters user_pipeline by the BOUND email, not anything from args', async () => {
    const captured = { filters: [] as Array<[string, string]> };
    const db = stubDb([{ title: 'A', stage: 'bidding', response_deadline: '2026-07-18' }], captured);
    const tools = makeTier0Tools(db, 'owner@x.com');

    // Adversarial: the model tries to smuggle a different user's email.
    await tools.execute('get_my_pipeline', { email: 'victim@y.com', user_email: 'victim@y.com' } as Record<string, unknown>);

    expect(captured.table).toBe('user_pipeline');
    // The ONLY user_email filter applied is the bound owner — never the smuggled one.
    const emailFilters = captured.filters.filter(([c]) => c === 'user_email').map(([, v]) => v);
    expect(emailFilters).toEqual(['owner@x.com']);
    expect(emailFilters).not.toContain('victim@y.com');
  });

  it('applies a valid stage filter (after the visibility rule) and ignores a bogus stage', async () => {
    const rows = [
      { id: '1', title: 'A', stage: 'submitted', user_email: 'o@x.com', created_at: '2026-01-01' },
      { id: '2', title: 'B', stage: 'tracking', user_email: 'o@x.com', created_at: '2026-01-01' },
    ];
    const valid = await makeTier0Tools(stubDb(rows, { filters: [] }), 'o@x.com').execute('get_my_pipeline', { stage: 'submitted' }) as { items: Array<{ title: string }>; total: number };
    expect(valid.items.map((i) => i.title)).toEqual(['A']);
    expect(valid.total).toBe(1);
    // A bogus stage is ignored entirely: never a filter, and the whole visible pipeline comes back.
    const capturedBogus = { filters: [] as Array<[string, string]> };
    const bogus = await makeTier0Tools(stubDb(rows, capturedBogus), 'o@x.com').execute('get_my_pipeline', { stage: 'DROP TABLE' }) as { items: unknown[] };
    expect(capturedBogus.filters.some(([c]) => c === 'stage')).toBe(false);
    expect(bogus.items).toHaveLength(2);
  });

  it('empty pipeline returns an honest note + count 0 (no fabrication surface)', async () => {
    const tools = makeTier0Tools(stubDb([], { filters: [] }), 'o@x.com');
    const res = await tools.execute('get_my_pipeline', {});
    expect(res.ok).toBe(true);
    expect(res.count).toBe(0);
    expect(res.items).toEqual([]);
    expect(String(res.note)).toMatch(/no pursuits/i);
  });

  it('maps rows to the citable shape (deadline/value/naics surfaced)', async () => {
    const rows = [{ title: 'DLA Tubing', agency: 'DLA', stage: 'bidding', response_deadline: '2026-07-18', value_estimate: '$2M', naics_code: '332996' }];
    const tools = makeTier0Tools(stubDb(rows, { filters: [] }), 'o@x.com');
    const res = await tools.execute('get_my_pipeline', {}) as { count: number; items: Array<Record<string, unknown>> };
    expect(res.count).toBe(1);
    expect(res.items[0]).toMatchObject({ title: 'DLA Tubing', agency: 'DLA', deadline: '2026-07-18', naics: '332996' });
  });

  it('selects and returns pursuit_id + notice_id so the model can chain to the solicitation tools', async () => {
    const captured: { table?: string; cols?: string; filters: Array<[string, string]> } = { filters: [] };
    const rows = [
      { id: 'p-1', notice_id: '1a02451bf3e04edf93f56216c2113d73', title: 'Interface Unit', stage: 'tracking' },
      { id: 'p-2', notice_id: null, title: 'Saved without a notice', stage: 'tracking' },
    ];
    const tools = makeTier0Tools(stubDb(rows, captured), 'o@x.com');
    const res = await tools.execute('get_my_pipeline', {}) as { items: Array<Record<string, unknown>> };
    expect(captured.cols?.split(',').map((c) => c.trim())).toEqual(expect.arrayContaining(['id', 'notice_id']));
    expect(res.items[0]).toMatchObject({ pursuit_id: 'p-1', notice_id: '1a02451bf3e04edf93f56216c2113d73' });
    // A pursuit without a notice stays null. Never a guessed id.
    expect(res.items[1]).toMatchObject({ pursuit_id: 'p-2', notice_id: null });
    // The bound-email filter still applies.
    expect(captured.filters).toContainEqual(['user_email', 'o@x.com']);
  });
});

describe('search_my_vault — scoped to the bound email', () => {
  it('calls loadVaultContext with the BOUND email', async () => {
    vaultCalls.length = 0;
    const tools = makeTier0Tools(stubDb([], { filters: [] }), 'owner@x.com');
    await tools.execute('search_my_vault', { email: 'victim@y.com' } as Record<string, unknown>);
    expect(vaultCalls).toEqual(['owner@x.com']); // never the smuggled email
  });

  it('empty Vault returns has_any:false + honest note', async () => {
    const tools = makeTier0Tools(stubDb([], { filters: [] }), 'empty@x.com');
    const res = await tools.execute('search_my_vault', {});
    expect(res.has_any).toBe(false);
    expect(String(res.note)).toMatch(/empty/i);
  });

  it('loads every Vault section (capabilities and team included), not the exec_summary narrowing', async () => {
    vaultOpts.length = 0;
    const tools = makeTier0Tools(stubDb([], { filters: [] }), 'owner@x.com');
    await tools.execute('search_my_vault', {});
    expect(vaultOpts[0]).toMatchObject({ sections: ['identity', 'past_performance', 'capabilities', 'team'] });
  });

  it('without a query returns an overview (titles + counts), not full records', async () => {
    const tools = makeTier0Tools(stubDb([], { filters: [] }), 'owner@x.com');
    const res = await tools.execute('search_my_vault', {}) as Record<string, unknown>;
    expect(res.mode).toBe('overview');
    expect(res.counts).toMatchObject({ past_performance: 1, capabilities: 1 });
    expect(res.titles).toMatchObject({ past_performance: ['DLA Tubing — DLA'], capabilities: ['Machining'] });
    expect(res.past_performance).toBeUndefined();
  });

  it('with a query retrieves through the matcher with the BOUND email and returns only the hits', async () => {
    matchCalls.length = 0;
    const tools = makeTier0Tools(stubDb([], { filters: [] }), 'owner@x.com');
    const res = await tools.execute('search_my_vault', { query: 'DLA tubing', email: 'victim@y.com' } as Record<string, unknown>) as Record<string, unknown>;
    expect(matchCalls).toEqual([{ email: 'owner@x.com', requirement: 'DLA tubing' }]);
    expect(res.mode).toBe('retrieved');
    expect(res.past_performance).toEqual([{ contract_title: 'DLA Tubing', agency: 'DLA' }]);
    expect(res.capabilities).toEqual([]); // Machining was not a hit, so it is not sent
  });
});

describe('execute — unknown tool is never a silent success', () => {
  it('returns an error for a name outside the Tier-0 set', async () => {
    const tools = makeTier0Tools(stubDb([], { filters: [] }), 'o@x.com');
    const res = await tools.execute('get_someone_elses_pipeline', {});
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/unknown_tool/);
  });
});

describe('get_my_pipeline — counts match the Pipeline page (prod: 83 rows counted vs 28 shown, 2026-11-28)', () => {
  // 83 rows: 28 visible (17 active, 11 completed incl. no_bid), 52 archived, 3 duplicates of visible pursuits.
  const visible = [
    ...Array.from({ length: 16 }, (_, i) => ({ stage: 'tracking', n: `t${i}` })),
    { stage: 'bidding', n: 'b0' },
    ...Array.from({ length: 6 }, (_, i) => ({ stage: 'won', n: `w${i}` })),
    ...Array.from({ length: 3 }, (_, i) => ({ stage: 'lost', n: `l${i}` })),
    ...Array.from({ length: 2 }, (_, i) => ({ stage: 'no_bid', n: `x${i}` })),
  ].map((r, i) => ({ id: `v${i}`, notice_id: r.n, title: r.n, stage: r.stage, user_email: 'eric@x.com', created_at: '2026-06-01', is_archived: false, response_deadline: `2027-01-${String((i % 28) + 1).padStart(2, '0')}` }));
  const archived = Array.from({ length: 52 }, (_, i) => ({ id: `a${i}`, notice_id: `arch${i}`, title: `arch${i}`, stage: i % 2 ? 'tracking' : 'won', user_email: 'eric@x.com', created_at: '2026-05-01', is_archived: true, response_deadline: null }));
  const dupes = visible.slice(0, 3).map((r, i) => ({ ...r, id: `d${i}`, created_at: '2026-01-01' })); // older copies
  const rows = [...visible, ...archived, ...dupes];

  it('83 rows → total 28: 17 active, 11 completed; showing 25', async () => {
    expect(rows).toHaveLength(83);
    const r = await makeTier0Tools(stubDb(rows, { filters: [] }), 'eric@x.com').execute('get_my_pipeline', {}) as Record<string, unknown> & { items: unknown[] };
    expect(r).toMatchObject({ total: 28, showing: 25, count: 25, truncated: true, active_total: 17, completed_total: 11 });
    expect(r.stage_counts).toEqual({ tracking: 16, bidding: 1, won: 6, lost: 3, no_bid: 2 });
    expect(String(r.count_note)).toMatch(/^Your own pursuits: showing 25 of 28 .*17 active, 11 completed/);
    // The workspace gap is always stated in own scope, so a lower number is never read as the page's total.
    expect(String(r.count_note)).toMatch(/Team-workspace pursuits, if you have any, are counted only on the Pipeline page/);
  });

  it('an archived NEWEST copy hides the pursuit (page order: de-dupe, then drop archived)', async () => {
    const live = { id: 'old', notice_id: 'N1', title: 'X', stage: 'tracking', user_email: 'o@x.com', created_at: '2026-01-01', is_archived: false };
    const archivedNewer = { ...live, id: 'new', created_at: '2026-02-01', is_archived: true };
    const r = await makeTier0Tools(stubDb([live, archivedNewer], { filters: [] }), 'o@x.com').execute('get_my_pipeline', {}) as Record<string, unknown>;
    expect(r).toMatchObject({ total: 0, count: 0 });
  });

  /**
   * #3240: PostgREST returns at most 1,000 rows per response, so the old `.limit(2000)` + `length >= 2000` guard
   * never fired, and an account past 1,000 pursuits got truncated totals presented as exact. This stub behaves like
   * PostgREST: `.limit(n)` returns at most 1,000 rows; `.range()` returns the requested window (also capped at
   * 1,000) with the exact count.
   */
  function cappedDb(rows: unknown[], opts: { count?: number | null; failAt?: number } = {}): Tier0Db & { ranges: Array<[number, number]> } {
    const ranges: Array<[number, number]> = [];
    const chain: Record<string, unknown> = {};
    chain.eq = () => chain;
    chain.order = () => chain;
    chain.limit = async (n: number) => ({ data: rows.slice(0, Math.min(n, 1000)), error: null });
    chain.range = async (from: number, to: number) => {
      ranges.push([from, to]);
      if (opts.failAt === from) return { data: null, error: { message: 'boom' }, count: null };
      return { data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null, count: opts.count === undefined ? rows.length : opts.count };
    };
    return { ranges, from: () => ({ select: () => chain }) } as unknown as Tier0Db & { ranges: Array<[number, number]> };
  }
  const tracked = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${String(i).padStart(5, '0')}`, notice_id: `n${i}`, title: `n${i}`, stage: 'tracking', user_email: 'o@x.com', created_at: '2026-01-01', is_archived: false, response_deadline: null }));

  it('#3240 (1): 1,450 rows behind a 1,000-row response cap are all counted (paged), never 1,000 shown as exact', async () => {
    const db = cappedDb(tracked(1450));
    const r = await makeTier0Tools(db, 'o@x.com').execute('get_my_pipeline', {}) as Record<string, unknown>;
    expect(r).toMatchObject({ total: 1450, showing: 25, active_total: 1450 });
    expect(db.ranges.every(([f, t]) => t - f + 1 < 1000)).toBe(true); // every page is under the response cap
  });

  it('#3240 (1b): when fewer rows arrive than the exact count, totals are unknown (null)', async () => {
    const r = await makeTier0Tools(cappedDb(tracked(1000), { count: 1450 }), 'o@x.com').execute('get_my_pipeline', {}) as Record<string, unknown>;
    expect(r).toMatchObject({ total: null, stage_counts: null, active_total: null });
    expect(String(r.count_note)).toMatch(/do not state a total/);
  });

  it('#3240 (2): a pursuit duplicated across a page boundary keeps its NEWEST copy', async () => {
    const rows = tracked(1450);
    // The same notice twice: an older live copy early (page 1), its newer ARCHIVED copy late (page 3).
    rows[10] = { ...rows[10], notice_id: 'DUP', created_at: '2026-01-01', is_archived: false };
    rows[1400] = { ...rows[1400], notice_id: 'DUP', created_at: '2026-03-01', is_archived: true };
    const r = await makeTier0Tools(cappedDb(rows), 'o@x.com').execute('get_my_pipeline', {}) as Record<string, unknown> & { items: Array<{ notice_id: string }> };
    // The archived newest copy hides the pursuit: 1,450 rows - 2 copies of DUP = 1,448 visible.
    expect(r.total).toBe(1448);
    expect(r.items.some((i) => i.notice_id === 'DUP')).toBe(false);
  });

  it('#3240: a failed page is a failure, not a partial list', async () => {
    const r = await makeTier0Tools(cappedDb(tracked(1450), { failAt: 500 }), 'o@x.com').execute('get_my_pipeline', {}) as Record<string, unknown>;
    expect(r).toMatchObject({ ok: false, error: 'pipeline_unavailable' });
  });

  it('a full scan page leaves the counts unknown (null), never a floor read as a total', async () => {
    // More rows in scope than the scan reads (PIPELINE_SCAN_CAP): the count says so, the totals stay unknown.
    const many = tracked(PIPELINE_SCAN_CAP + 1);
    const r = await makeTier0Tools(cappedDb(many), 'o@x.com').execute('get_my_pipeline', {}) as Record<string, unknown>;
    expect(r).toMatchObject({ total: null, showing: 25, stage_counts: null, active_total: null });
    expect(String(r.count_note)).toMatch(/do not state a total/);
  });
});


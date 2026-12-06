/**
 * Release train: preflight refusals, skip-on-conflict, stamp-containment wait, a firewall answer is UNVERIFIED
 * (never pass), and a failure prepares draft reverts but never merges or reverts anything.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkApproval, highRiskHits, newestVerify, preflight, revertCandidates, runTrain, summary, type ApprovalRecord, type PrInfo, type TrainDeps, type TrainItem } from './train';
import type { ObservedResponse } from './prod-check';
import type { MainMerge, SelfMergeSwitch } from './risk-tier';

const ON: SelfMergeSwitch = { enabled: true, enabled_at: new Date(0).toISOString(), enabled_by: 'Eric' };

const SHA = (n: number) => `${String(n).padStart(4, '0')}`.repeat(10); // 40 hex-ish chars
const MAIN0 = 'aaaa'.repeat(10);

function pr(n: number, over: Partial<PrInfo> = {}): PrInfo {
  return { number: n, headSha: SHA(n), headRef: `branch-${n}`, baseRef: 'main', mergeable: true, merged: false, body: null, ...over };
}

/** A small fake world: GitHub, the production stamp, HTTP. Ancestry is a set of [ancestor, descendant] pairs. */
function world(opts: {
  prs: PrInfo[];
  verify?: Record<string, 'success' | 'failure' | 'pending' | 'missing'>;
  files?: Record<number, string[]>;
  http?: (method: string, url: string) => ObservedResponse;
  stampAfterMerges?: (merges: string[]) => string;
  refuse?: number[];
  mainMerges?: MainMerge[] | 'error';
  selfMerge?: SelfMergeSwitch | null | ((ref: string) => SelfMergeSwitch | null);
  mainFiles?: Record<string, string[] | 'error'>;
  readBackFails?: number[];
  approvals?: Record<number, ApprovalRecord | null> | 'auto';
}) {
  const prs = new Map(opts.prs.map((p) => [p.number, { ...p }]));
  const merges: string[] = [];
  let stamp = MAIN0;
  let t = 0;
  const ancestry = new Set<string>();
  const calls = { merge: [] as number[], prepareRevert: [] as number[], retarget: [] as number[] };
  const parentsOf = new Map<string, string[]>();
  const selfMerge = opts.selfMerge === undefined ? ON : opts.selfMerge;
  const switchReads: string[] = [];
  const ok = (url: string, status = 200, extra: Partial<ObservedResponse> = {}): ObservedResponse => ({ url, status, location: null, body: '<html>ok</html>', mitigated: null, ...extra });
  const defaultHttp = (method: string, url: string): ObservedResponse => {
    if (url.endsWith('/agencies/va')) return ok(url, 308, { location: '/agencies/department-of-veterans-affairs' });
    if (method === 'POST') return ok(url, 401);
    return ok(url);
  };
  const deps: TrainDeps = {
    getPr: async (n) => ({ ...prs.get(n)! }),
    verifyState: async (sha) => opts.verify?.[sha] ?? 'success',
    changedFiles: async (n) => opts.files?.[n] ?? ['src/lib/ops/something.ts'],
    recentMainMerges: async () => { if (opts.mainMerges === 'error') throw new Error('gh down'); return opts.mainMerges ?? []; },
    mainFilesSince: async (head) => { const v = opts.mainFiles?.[head]; if (v === 'error') throw new Error('spawnSync gh ENOBUFS'); return v ?? []; },
    approvalRecord: async (n) => {
      const a = opts.approvals ?? 'auto';
      if (a === 'auto') { const p0 = prs.get(n); return p0 ? { pr: n, head_sha: p0.headSha, verdict: 'APPROVED', tier: 'MEDIUM', reviewer_session: 'session_reviewerB', author_session: 'session_design', recorded_at: '2026-11-29T00:00:00Z' } : null; }
      return a[n] ?? null;
    },
    selfMergeSwitch: async (ref) => { switchReads.push(ref); return typeof selfMerge === 'function' ? selfMerge(ref) : selfMerge; },
    isAncestor: async (a, d) => a === d || ancestry.has(`${a}>${d}`),
    mainTip: async () => merges[merges.length - 1] ?? MAIN0,
    servingSha: async () => stamp,
    merge: async (n, sha) => {
      calls.merge.push(n);
      if (opts.refuse?.includes(n)) return { ok: false, reason: 'Merge conflict' };
      const m = `m${n}`.padEnd(40, 'f');
      parentsOf.set(m, [merges[merges.length - 1] ?? MAIN0, sha]);
      merges.push(m);
      for (const prev of merges) ancestry.add(`${prev}>${m}`);
      if (!opts.readBackFails?.includes(n)) { prs.get(n)!.merged = true; prs.get(n)!.mergeCommitSha = m; }
      return { ok: true, mergeSha: m };
    },
    commitParents: async (sha) => parentsOf.get(sha) ?? [],
    retargetToMain: async (n) => { calls.retarget.push(n); prs.get(n)!.baseRef = 'main'; },
    http: async (method, url) => (opts.http ?? defaultHttp)(method, url),
    prepareRevert: async (n) => { calls.prepareRevert.push(n); return 9000 + n; },
    sleep: async (ms) => {
      t += ms;
      // production catches up after a while: the build contains every merge so far
      if (merges.length && opts.stampAfterMerges) stamp = opts.stampAfterMerges(merges);
      else if (merges.length && t >= 60_000) {
        stamp = merges[merges.length - 1]!;
        for (const m of merges) ancestry.add(`${m}>${stamp}`);
      }
    },
    now: () => t,
    log: () => {},
  };
  return { deps, calls, ancestry, merges, switchReads, setStamp: (s: string) => { stamp = s; } };
}

describe('high-risk paths (one test per class)', () => {
  const high = (f: string) => highRiskHits([f]).length > 0;
  it('payments, pricing authority, credits and entitlements', () => {
    for (const f of ['src/app/api/stripe/webhook/route.ts', 'src/lib/billing/charge.ts', 'src/lib/mcp/packages.ts', 'src/lib/mcp/credits.ts', 'src/lib/entitlements.ts', 'src/app/pricing/page.tsx']) expect(high(f), f).toBe(true);
  });
  it('auth and access control, including cron auth, admin routes, login and member grants', () => {
    for (const f of ['src/lib/api-auth.ts', 'src/lib/cron/cron-request-auth.ts', 'src/proxy.ts', 'src/middleware.ts', 'src/app/api/admin/grant-ma-access/route.ts', 'src/app/admin/orbital/page.tsx', 'src/app/admin/data-inventory/page.tsx', 'src/app/api/mi-login/route.ts', 'src/lib/admin/member-grants.ts', 'src/lib/mcp/oauth/tokens.ts', 'src/lib/session/cookie.ts']) expect(high(f), f).toBe(true);
  });
  it('database migrations, including the migrate script', () => {
    for (const f of ['supabase/migrations/20261129_x.sql', 'scripts/migrate.ts']) expect(high(f), f).toBe(true);
  });
  it('env and flags', () => {
    for (const f of ['.env.example', 'vercel.json', 'src/lib/mcp/flags.ts']) expect(high(f), f).toBe(true);
  });
  it('release tooling and release authority: the train cannot merge changes to itself', () => {
    for (const f of ['scripts/release/train.ts', 'src/lib/release/train.ts', '.github/workflows/decision-chain.yml', '.github/CODEOWNERS', '.githooks/pre-push', 'CLAUDE.md', 'docs/agents/self-merge.json', 'docs/agents/release-and-worktrees.md']) expect(high(f), f).toBe(true);
  });
  it('ordinary product files, docs and tests are not high-risk', () => {
    expect(highRiskHits(['src/lib/ops/published-urls.ts', 'docs/ops/published-urls.txt', 'src/components/app/Toast.tsx', 'src/lib/ops/published-urls.unit.test.ts', '.github/pull_request_template.md'])).toEqual([]);
  });
});

describe('declared tier at the exact head', () => {
  it('a missing or HIGH declared tier is refused; LOW/MEDIUM pass when the paths agree', async () => {
    const w = world({ prs: [pr(1), pr(2), pr(3)] });
    const items: TrainItem[] = [{ pr: 1, sha: SHA(1) }, { pr: 2, sha: SHA(2), tier: 'HIGH' }, { pr: 3, sha: SHA(3), tier: 'LOW' }];
    const p = await preflight(items, w.deps);
    expect(p.map((x) => x.ok)).toEqual([false, false, true]);
    expect(p[0]!.reasons.join()).toMatch(/no reviewer-declared tier/);
    expect(p[1]!.reasons.join()).toMatch(/reviewer declared HIGH/);
  });
  it('a declared LOW does not override high-risk paths', async () => {
    const w = world({ prs: [pr(1)], files: { 1: ['src/lib/release/train.ts'] } });
    expect((await preflight([{ pr: 1, sha: SHA(1), tier: 'LOW' }], w.deps))[0]!.reasons.join()).toMatch(/release tooling/);
  });
});

describe('newestVerify', () => {
  it('the newest run decides: an older success does not make a later failure green', () => {
    const run = (id: number, at: string, status: string, conclusion: string | null, appId = 15368) => ({ id, name: 'verify', status, conclusion, started_at: at, app: { id: appId } });
    expect(newestVerify([run(1, '2026-11-29T10:00:00Z', 'completed', 'success'), run(2, '2026-11-29T11:00:00Z', 'completed', 'failure')])).toBe('failure');
    expect(newestVerify([run(1, '2026-11-29T10:00:00Z', 'completed', 'failure'), run(2, '2026-11-29T11:00:00Z', 'in_progress', null)])).toBe('pending');
    expect(newestVerify([run(1, '2026-11-29T10:00:00Z', 'completed', 'success')])).toBe('success');
    expect(newestVerify([])).toBe('missing');
    // a newer SKIPPED run (duplicate trigger) does not override the real verdict
    expect(newestVerify([run(1, '2026-11-29T10:00:00Z', 'completed', 'success'), run(2, '2026-11-29T11:00:00Z', 'completed', 'skipped')])).toBe('success');
    expect(newestVerify([run(2, '2026-11-29T11:00:00Z', 'completed', 'skipped')])).toBe('missing');
    // a newer NEUTRAL run is not a verdict either
    expect(newestVerify([run(1, '2026-11-29T10:00:00Z', 'completed', 'success'), run(2, '2026-11-29T11:00:00Z', 'completed', 'neutral')])).toBe('success');
  });
  it('only the GitHub Actions verify (app 15368) counts: a same-named check from another app never decides', () => {
    const run = (id: number, at: string, conclusion: string, appId?: number) => ({ id, name: 'verify', status: 'completed', conclusion, started_at: at, ...(appId === undefined ? {} : { app: { id: appId } }) });
    expect(newestVerify([run(1, '2026-11-29T10:00:00Z', 'failure', 15368), run(2, '2026-11-29T11:00:00Z', 'success', 999)])).toBe('failure');
    expect(newestVerify([run(1, '2026-11-29T10:00:00Z', 'success', 999)])).toBe('missing');
    expect(newestVerify([run(1, '2026-11-29T10:00:00Z', 'success')])).toBe('missing'); // no app = not provably ours
  });
});

describe('preflight', () => {
  it('refuses a moved head, red verify, a conflict, high-risk files, and a stacked PR whose base is not in the train', async () => {
    const w = world({
      prs: [pr(1, { headSha: 'ffff'.repeat(10) }), pr(2), pr(3, { mergeable: false }), pr(4), pr(5, { baseRef: 'other-branch' })],
      verify: { [SHA(2)]: 'failure' },
      files: { 4: ['supabase/migrations/x.sql'] },
    });
    const p = await preflight([1, 2, 3, 4, 5].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps);
    expect(p.map((x) => x.ok)).toEqual([false, false, false, false, false]);
    expect(p[0]!.reasons.join()).toMatch(/head moved/);
    expect(p[1]!.reasons.join()).toMatch(/verify is failure/);
    expect(p[2]!.reasons.join()).toMatch(/not mergeable/);
    expect(p[3]!.reasons.join()).toMatch(/HIGH risk/);
    expect(p[4]!.reasons.join()).toMatch(/not main/);
  });

  it('accepts a stacked PR whose head contains its (earlier, in-train) base', async () => {
    const w = world({ prs: [pr(1), pr(2, { baseRef: 'branch-1' })] });
    w.ancestry.add(`${SHA(1)}>${SHA(2)}`);
    const p = await preflight([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }, { pr: 2, sha: SHA(2), tier: 'MEDIUM' as const }], w.deps);
    expect(p.map((x) => x.ok)).toEqual([true, true]);
    expect(p[1]!.stackedOn).toBe(1);
    const w2 = world({ prs: [pr(1), pr(2, { baseRef: 'branch-1' })] }); // head does NOT contain base
    expect((await preflight([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }, { pr: 2, sha: SHA(2), tier: 'MEDIUM' as const }], w2.deps))[1]!.reasons.join()).toMatch(/does not contain/);
  });
});

describe('runTrain', () => {
  it('does not start unless production serves main and is healthy', async () => {
    const w = world({ prs: [pr(1)] });
    w.setStamp('bbbb'.repeat(10));
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], w.deps, { dry: false });
    expect(r).toMatchObject({ started: false, outcome: 'aborted' });
    expect(r.aborted_reason).toMatch(/not settled on main/);
    expect(w.calls.merge).toEqual([]);
  });

  it('dry run merges nothing', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }, { pr: 2, sha: SHA(2), tier: 'MEDIUM' as const }], w.deps, { dry: true });
    expect(r.outcome).toBe('dry_run');
    expect(w.calls.merge).toEqual([]);
  });

  it('merges in order, skips a conflicting PR and continues, waits for a build CONTAINING the last merge, verifies once', async () => {
    const body = '```prod-check\nGET /trust -> 200\n```';
    const w = world({ prs: [pr(1, { body }), pr(2), pr(3)], refuse: [2] });
    const r = await runTrain([1, 2, 3].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false });
    expect(w.calls.merge).toEqual([1, 2, 3]);
    expect(r.merged.map((m) => m.pr)).toEqual([1, 3]);
    expect(r.skipped).toEqual([{ pr: 2, reason: 'merge refused: Merge conflict' }]);
    expect(r.live_stamp).toBe(w.merges[w.merges.length - 1]);
    expect(r.outcome).toBe('verified');
    expect(r.checks.some((c) => c.pr === 1 && c.name === 'GET /trust -> 200' && c.state === 'pass')).toBe(true);
  });

  it('a Vercel firewall answer is UNVERIFIED, never a pass', async () => {
    const w = world({
      prs: [pr(1)],
      http: (method, url) => {
        if (url.endsWith('/pricing') && w.merges.length) return { url, status: 403, location: null, body: '', mitigated: 'challenge' };
        if (url.endsWith('/agencies/va')) return { url, status: 308, location: '/agencies/department-of-veterans-affairs', body: '', mitigated: null };
        return { url, status: method === 'POST' ? 401 : 200, location: null, body: '', mitigated: null };
      },
    });
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], w.deps, { dry: false });
    expect(r.outcome).toBe('unverified');
    expect(r.checks.find((c) => c.name === 'pricing')).toMatchObject({ state: 'unverified' });
    expect(summary(r)).toMatch(/Not a pass/);
  });

  it('a failure stops, ranks reverts (failing PR first), PREPARES draft reverts, and never merges a revert', async () => {
    const w = world({
      prs: [pr(1), pr(2, { body: '```prod-check\nGET /new-page -> 200\n```' }), pr(3)],
      http: (method, url) => {
        if (url.endsWith('/new-page')) return { url, status: 404, location: null, body: '', mitigated: null };
        if (url.endsWith('/agencies/va')) return { url, status: 308, location: '/agencies/department-of-veterans-affairs', body: '', mitigated: null };
        return { url, status: method === 'POST' ? 401 : 200, location: null, body: '', mitigated: null };
      },
    });
    const r = await runTrain([1, 2, 3].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false });
    expect(r.outcome).toBe('failed');
    expect(r.revert_candidates[0]).toEqual([2]);
    expect(w.calls.prepareRevert).toEqual([2]);
    expect(r.revert_prs).toEqual([{ pr: 2, revert_pr: 9002 }]);
    expect(w.calls.merge).toEqual([1, 2, 3]); // no revert was merged
    expect(summary(r)).toMatch(/NOT merged/);
  });

  it('no build containing the last merge within the timeout → unverified, no verification claimed', async () => {
    const w = world({ prs: [pr(1)], stampAfterMerges: () => MAIN0 });
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], w.deps, { dry: false });
    expect(r.outcome).toBe('unverified');
    expect(r.aborted_reason).toMatch(/did not serve a build containing/);
  });

  it('a stacked PR is retargeted to main only after its base merged', async () => {
    const w = world({ prs: [pr(1), pr(2, { baseRef: 'branch-1' })] });
    w.ancestry.add(`${SHA(1)}>${SHA(2)}`);
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }, { pr: 2, sha: SHA(2), tier: 'MEDIUM' as const }], w.deps, { dry: false });
    expect(w.calls.retarget).toEqual([2]);
    expect(r.merged.map((m) => m.pr)).toEqual([1, 2]);
  });
});

describe('approval and the revert-rate guard', () => {
  const DOCS = ['docs/a.md', 'src/lib/a.unit.test.ts'];
  const revertMerges = (k: number): MainMerge[] => Array.from({ length: k }, (_, i) => ({ sha: `r${i}`, message: `Merge pull request #${i} from ecoffie/revert-${i}-x\n\nRevert "x"`, date: new Date(0).toISOString() }));

  it('self-merge (reviewer approval, switch on) lets LOW and MEDIUM ride; HIGH never rides; Eric\'s batch the same', async () => {
    const files = { 1: DOCS, 2: ['src/components/app/Toast.tsx'], 3: ['src/lib/api-auth.ts'] };
    const items = [1, 2, 3].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const }));
    const rev = await runTrain(items, world({ prs: [pr(1), pr(2), pr(3)], files }).deps, { dry: true, approvedBy: 'reviewer' });
    expect(rev.preflight.map((p) => [p.tier, p.ok])).toEqual([['LOW', true], ['MEDIUM', true], ['HIGH', false]]);
    expect(rev.preflight[2]!.reasons.join()).toMatch(/HIGH risk/);
    const eric = await runTrain(items, world({ prs: [pr(1), pr(2), pr(3)], files }).deps, { dry: true, approvedBy: 'eric' });
    expect(eric.preflight.map((p) => p.ok)).toEqual([true, true, false]);
    expect(summary(eric)).toMatch(/Tiers: #1 LOW, #2 MEDIUM, #3 HIGH/);
  });

  it('a tripped guard (2 reverts in 7 days) refuses LOW on a reviewer approval, and the rate is in the report', async () => {
    const w = world({ prs: [pr(1)], files: { 1: DOCS }, mainMerges: revertMerges(2) });
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], w.deps, { dry: true, approvedBy: 'reviewer' });
    expect(r.revert_guard).toMatchObject({ reverts: 2, tripped: true });
    expect(r.preflight[0]).toMatchObject({ ok: false, tier: 'LOW' });
    expect(r.preflight[0]!.reasons.join()).toMatch(/self-merge is off \(revert guard tripped/);
    expect(summary(r)).toMatch(/Revert rate \(7 days\): 2 reverts \/ 2 merged PRs = 100\.0% — GUARD TRIPPED/);
    // Eric's own approval is not blocked by the guard
    const e = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], world({ prs: [pr(1)], files: { 1: DOCS }, mainMerges: revertMerges(2) }).deps, { dry: true, approvedBy: 'eric' });
    expect(e.preflight[0]!.ok).toBe(true);
  });

  it('self-merge needs docs/agents/self-merge.json enabled: missing or disabled refuses a reviewer train; Eric\'s batch is unaffected', async () => {
    for (const [sw, why] of [[null, /missing or unreadable/], [{ enabled: false, enabled_at: null }, /not enabled/]] as const) {
      const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], world({ prs: [pr(1)], files: { 1: DOCS }, selfMerge: sw }).deps, { dry: true, approvedBy: 'reviewer' });
      expect(r.preflight[0]!.reasons.join()).toMatch(why);
    }
    const e = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], world({ prs: [pr(1)], files: { 1: DOCS }, selfMerge: null }).deps, { dry: true, approvedBy: 'eric' });
    expect(e.preflight[0]!.ok).toBe(true);
  });

  it('the switch is re-read at the exact main SHA before every self-merge; switched off mid-train stops the rest', async () => {
    // on at the starting tip, off once main has moved past the first merge
    const w = world({ prs: [pr(1), pr(2), pr(3)], files: { 1: DOCS, 2: DOCS, 3: DOCS }, selfMerge: (ref) => (ref === MAIN0 ? ON : { enabled: false, enabled_at: null }) });
    const r = await runTrain([1, 2, 3].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'reviewer' });
    expect(w.calls.merge).toEqual([1]);
    expect(w.switchReads).toEqual([MAIN0, MAIN0, w.merges[0]]); // start, before #1 (at MAIN0), before #2 (at #1's merge)
    expect(r.skipped.map((s) => s.pr)).toEqual([2, 3]);
    expect(r.skipped[0]!.reason).toMatch(new RegExp(`self-merge switched off before merge: not enabled.*read at main ${w.merges[0]!.slice(0, 9)}`));
  });

  it('a PR that changes the switch file is HIGH and never self-merges', async () => {
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], world({ prs: [pr(1)], files: { 1: ['docs/agents/self-merge.json'] } }).deps, { dry: true, approvedBy: 'reviewer' });
    expect(r.preflight[0]).toMatchObject({ ok: false, tier: 'HIGH' });
    expect(r.preflight[0]!.reasons.join()).toMatch(/release tooling\/authority: docs\/agents\/self-merge\.json/);
  });

  it('the train can only READ the switch: no writer in TrainDeps, and the CLI never writes the switch file', () => {
    const lib = readFileSync(join(__dirname, 'train.ts'), 'utf8');
    const cli = readFileSync(join(__dirname, '../../../scripts/release/train.ts'), 'utf8');
    const depsBlock = lib.slice(lib.indexOf('export interface TrainDeps'), lib.indexOf('}', lib.indexOf('selfMergeSwitch(')));
    expect(depsBlock).not.toMatch(/(set|turn|write|enable|disable)\w*(SelfMerge|Switch)/i);
    expect(cli).not.toMatch(/contents\/[^`'"]*self-merge\.json[^\n]*(-X|PUT|PATCH|POST)/);
    expect(cli).not.toMatch(/ghWrite\([^)]*contents\//);
    expect(cli).not.toMatch(/actions\/variables/); // no repo-variable switch either
    expect(cli).not.toMatch(/writeFileSync\([^)]*self-merge/);
  });

  it('a no-auto-merge label keeps a PR off a self-merge train', async () => {
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], world({ prs: [pr(1, { labels: ['no-auto-merge'] })], files: { 1: DOCS } }).deps, { dry: true, approvedBy: 'reviewer' });
    expect(r.preflight[0]!.reasons.join()).toMatch(/no-auto-merge/);
  });

  it('when main cannot be read, the guard is unknown and self-merge is off (never assumed open)', async () => {
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], world({ prs: [pr(1)], files: { 1: DOCS }, mainMerges: 'error' }).deps, { dry: true, approvedBy: 'reviewer' });
    expect(r.revert_guard).toBeNull();
    expect(r.preflight[0]!.ok).toBe(false);
    expect(summary(r)).toMatch(/Revert rate: unavailable/);
    expect(summary(r).match(/Revert rate/g)).toHaveLength(1);
  });
});

describe('approval records (self-merge)', () => {
  const DOCS = ['docs/a.md', 'src/lib/a.unit.test.ts'];
  const rec = (over: Partial<ApprovalRecord> = {}): ApprovalRecord => ({ pr: 1, head_sha: SHA(1), verdict: 'APPROVED', tier: 'MEDIUM', reviewer_session: 'session_B', author_session: 'session_D', recorded_at: '2026-11-29T00:00:00Z', ...over });
  const item: TrainItem = { pr: 1, sha: SHA(1), tier: 'MEDIUM' };

  it('checkApproval refuses missing, not-APPROVED, wrong head, reviewer == author, HIGH, and a mismatched tier', () => {
    expect(checkApproval(rec(), item, SHA(1))).toEqual([]);
    expect(checkApproval(null, item, SHA(1)).join()).toMatch(/no approval record/);
    expect(checkApproval(rec({ verdict: 'CHANGES_REQUESTED' }), item, SHA(1)).join()).toMatch(/verdict is CHANGES_REQUESTED/);
    expect(checkApproval(rec({ head_sha: SHA(9) }), item, SHA(1)).join()).toMatch(/for head/);
    expect(checkApproval(rec({ reviewer_session: 'session_D' }), item, SHA(1)).join()).toMatch(/reviewer is the author/);
    expect(checkApproval(rec({ reviewer_session: '' }), item, SHA(1)).join()).toMatch(/lacks reviewer/);
    expect(checkApproval(rec({ tier: 'HIGH' }), item, SHA(1)).join()).toMatch(/tier is HIGH/);
    expect(checkApproval(rec({ tier: 'LOW' }), item, SHA(1)).join()).toMatch(/differs from the recorded LOW/);
  });

  it('a bare --approved-by reviewer is not enough: no record, no self-merge', async () => {
    const r = await runTrain([item], world({ prs: [pr(1)], files: { 1: DOCS }, approvals: {} }).deps, { dry: true, approvedBy: 'reviewer' });
    expect(r.preflight[0]).toMatchObject({ ok: false });
    expect(r.preflight[0]!.reasons.join()).toMatch(/no approval record/);
    // Eric's batch does not need a record
    expect((await runTrain([item], world({ prs: [pr(1)], files: { 1: DOCS }, approvals: {} }).deps, { dry: true, approvedBy: 'eric' })).preflight[0]!.ok).toBe(true);
  });

  it('a revert that lands mid-train is counted before the next self-merge (history re-read with the switch)', async () => {
    let calls = 0;
    const w = world({ prs: [pr(1), pr(2)], files: { 1: DOCS, 2: DOCS } });
    const twoReverts: MainMerge[] = [0, 1].map((i) => ({ sha: `r${i}`, message: `Merge pull request #${50 + i} from ecoffie/revert-${i}-x\n\nRevert "x"`, date: new Date(0).toISOString() }));
    w.deps.recentMainMerges = async () => (++calls <= 2 ? [] : twoReverts); // clean at start and before #1; reverts appear before #2
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'reviewer' });
    expect(w.calls.merge).toEqual([1]);
    expect(r.skipped[0]!.reason).toMatch(/self-merge switched off before merge: revert guard tripped/);
  });
});

describe('trunk drift and merge read-back', () => {
  it('skips a PR when main changed one of its files since its head: the merge result was never tested', async () => {
    const w = world({ prs: [pr(1), pr(2)], files: { 1: ['src/a.ts'], 2: ['src/b.ts'] }, mainFiles: { [SHA(2)]: ['src/b.ts', 'src/z.ts'] } });
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    expect(w.calls.merge).toEqual([1]);
    expect(r.skipped).toEqual([{ pr: 2, reason: 'main changed src/b.ts since this head: merge main in and re-verify' }]);
  });

  it('a trunk-drift read that FAILS is unknown: that PR is skipped (never treated as "no drift"); the train goes on', async () => {
    const w = world({ prs: [pr(1), pr(2)], files: { 1: ['src/a.ts'], 2: ['src/b.ts'] }, mainFiles: { [SHA(1)]: 'error' } });
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    expect(w.calls.merge).toEqual([2]);
    expect(r.skipped).toEqual([{ pr: 1, reason: 'trunk drift could not be read (unknown): spawnSync gh ENOBUFS' }]);
  });

  it('a PR not based on main is never merged (an async merge would also merge its downstack PRs)', async () => {
    const w = world({ prs: [{ ...pr(1), baseRef: 'feature/parent' }, pr(2)] });
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    expect(w.calls.merge).not.toContain(1);
    expect(r.skipped.find((s) => s.pr === 1)?.reason).toMatch(/not main/); // preflight refuses first; the merge-time guard is the backstop
  });

  it('a merge whose outcome is UNKNOWN (accepted, poll failed) STOPS the train and is recorded unconfirmed', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    w.deps.merge = async () => ({ ok: false, reason: 'still pending (unknown)', unknown: true });
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    expect(r.merged_unconfirmed).toHaveLength(1);
    expect(r.skipped.map((s) => s.reason)).toContain('merge outcome unknown; it may still land; STOPPED');
    expect(r.skipped.some((s) => s.pr === 2)).toBe(false);
  });

  it('summary after an UNKNOWN outcome says "N merged + 1 UNKNOWN (stopped)", never "Merged 0"', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const realMerge = w.deps.merge;
    w.deps.merge = async (n, sha) => (n === 2 ? { ok: false, reason: 'still pending (unknown)', unknown: true } : realMerge(n, sha));
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    const text = summary(r);
    expect(text).toMatch(/1 merged \(#1\) \+ 1 UNKNOWN \(stopped\): #2 may be on main/);
    expect(text).not.toMatch(/Merged 0/);
    const w0 = world({ prs: [pr(1)] });
    w0.deps.merge = async () => ({ ok: false, reason: 'x', unknown: true });
    const r0 = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], w0.deps, { dry: false, approvedBy: 'eric' });
    expect(summary(r0)).toMatch(/^0 merged \+ 1 UNKNOWN \(stopped\)/);
  });

  it('drift counts a rename under BOTH paths: main editing the OLD path skips the PR', async () => {
    const w = world({ prs: [pr(1)], mainFiles: { [SHA(1)]: ['src/old-name.ts'] } });
    w.deps.changedFiles = async () => [{ filename: 'src/new-name.ts', status: 'renamed', previous_filename: 'src/old-name.ts' }];
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], w.deps, { dry: false, approvedBy: 'eric' });
    expect(w.calls.merge).toEqual([]);
    expect(r.skipped[0]!.reason).toMatch(/main changed src\/old-name\.ts/);
  });

  it('read-back must show the PINNED head: a "merged" PR whose head moved (someone else merged newer work) STOPS', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const realGet = w.deps.getPr;
    let merged = false;
    const realMerge = w.deps.merge;
    w.deps.merge = async (n, sha) => { const r = await realMerge(n, sha); merged = true; return r; };
    w.deps.getPr = async (n) => { const p = await realGet(n); return merged && n === 1 ? { ...p, headSha: 'f'.repeat(40) } : p; };
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    expect(r.merged).toEqual([]);
    expect(r.merged_unconfirmed).toHaveLength(1);
    expect(r.skipped[0]!.reason).toMatch(/not confirmed on read-back.*STOPPED/);
  });

  it('the merge commit must have EXACT parents [main before, pinned head]: extra or concurrent merges STOP the train', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    w.deps.commitParents = async () => ['x'.repeat(40), SHA(1)]; // first parent is not the main tip read before the merge
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    expect(r.merged).toEqual([]);
    // two separate facts in the STOP report: it IS contained in main, but the parents do NOT match
    expect(r.merged_unconfirmed[0]!.reason).toMatch(/contained in main: yes; parents match: no \(got xxxxxxxxx, /);
    expect(r.skipped[0]!.reason).toMatch(/STOPPED/);
  });

  it('STOP report: an unreadable ancestry read and unreadable parents are reported as unknown/unreadable, never "no"', async () => {
    const w = world({ prs: [pr(1)] });
    w.deps.commitParents = async () => { throw new Error('gh ENOBUFS'); };
    w.deps.isAncestor = async () => { throw new Error('gh down'); };
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], w.deps, { dry: false, approvedBy: 'eric' });
    expect(r.merged_unconfirmed[0]!.reason).toMatch(/contained in main: unknown \(read failed\); parents match: unreadable/);
  });

  it('main moving between the checks and the merge skips the PR (drift and the switch were checked on an older tip)', async () => {
    const w = world({ prs: [pr(1)] });
    // main advances after the checks capture its tip (the drift read runs only in the merge loop, after that read)
    let moved = false;
    const realTip = w.deps.mainTip; const realDrift = w.deps.mainFilesSince;
    w.deps.mainFilesSince = async (h) => { moved = true; return realDrift(h); };
    w.deps.mainTip = async () => (moved ? 'e'.repeat(40) : realTip());
    const r = await runTrain([{ pr: 1, sha: SHA(1), tier: 'MEDIUM' as const }], w.deps, { dry: false, approvedBy: 'eric' });
    expect(w.calls.merge).toEqual([]);
    expect(r.skipped[0]!.reason).toMatch(/main moved during this PR's checks/);
  });

  it('a read-back that THROWS after a merge is recorded unconfirmed and stops (the report is kept)', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    w.deps.isAncestor = async () => { throw new Error('gh down'); };
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    expect(r.merged_unconfirmed).toHaveLength(1);
    expect(w.calls.merge).toEqual([1]);
  });

  it('a merge that does not read back as merged into main STOPS the train', async () => {
    const w = world({ prs: [pr(1), pr(2)], readBackFails: [1] });
    const r = await runTrain([1, 2].map((n) => ({ pr: n, sha: SHA(n), tier: 'MEDIUM' as const })), w.deps, { dry: false, approvedBy: 'eric' });
    expect(w.calls.merge).toEqual([1]);
    expect(r.merged_unconfirmed).toHaveLength(1);
    expect(r.skipped[0]!.reason).toMatch(/not confirmed on read-back.*may be on main.*STOPPED/);
    expect(r.outcome).toBe('unverified'); // never 'nothing_merged': it may be on main
    expect(summary(r)).toMatch(/UNCONFIRMED \(may be on main/);
  });
});

describe('revertCandidates', () => {
  it('owners of failed checks first, then the later half, then the earlier half', () => {
    expect(revertCandidates([1, 2, 3, 4], [{ name: 'x', pr: 3, state: 'fail', detail: '' }])).toEqual([[3], [3, 4], [1, 2]]);
    expect(revertCandidates([1, 2, 3], [{ name: 'home', pr: null, state: 'fail', detail: '' }])).toEqual([[3], [1, 2]]);
  });
});


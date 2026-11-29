/**
 * Release train: preflight refusals, skip-on-conflict, stamp-containment wait, a firewall answer is UNVERIFIED
 * (never pass), and a failure prepares draft reverts but never merges or reverts anything.
 */
import { describe, expect, it } from 'vitest';
import { highRiskHits, preflight, revertCandidates, runTrain, summary, type PrInfo, type TrainDeps } from './train';
import type { ObservedResponse } from './prod-check';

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
}) {
  const prs = new Map(opts.prs.map((p) => [p.number, { ...p }]));
  const merges: string[] = [];
  let stamp = MAIN0;
  let t = 0;
  const ancestry = new Set<string>();
  const calls = { merge: [] as number[], prepareRevert: [] as number[], retarget: [] as number[] };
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
    isAncestor: async (a, d) => a === d || ancestry.has(`${a}>${d}`),
    mainTip: async () => MAIN0,
    servingSha: async () => stamp,
    merge: async (n, sha) => {
      calls.merge.push(n);
      if (opts.refuse?.includes(n)) return { ok: false, reason: 'Merge conflict' };
      const m = `m${n}`.padEnd(40, 'f');
      merges.push(m);
      for (const prev of merges) ancestry.add(`${prev}>${m}`);
      prs.get(n)!.merged = true;
      void sha;
      return { ok: true, mergeSha: m };
    },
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
  return { deps, calls, ancestry, merges, setStamp: (s: string) => { stamp = s; } };
}

describe('high-risk paths', () => {
  it('payments, auth, migrations and env/flags never ride a train', () => {
    expect(highRiskHits(['src/app/api/stripe/webhook/route.ts'])[0]).toMatch(/payments/);
    expect(highRiskHits(['src/lib/api-auth.ts', 'src/proxy.ts'])).toHaveLength(2);
    expect(highRiskHits(['supabase/migrations/20261129_x.sql'])[0]).toMatch(/migrations/);
    expect(highRiskHits(['src/lib/mcp/flags.ts', '.env.example'])).toHaveLength(2);
    expect(highRiskHits(['src/lib/ops/published-urls.ts', 'docs/ops/published-urls.txt', 'src/components/app/Toast.tsx'])).toEqual([]);
  });
});

describe('preflight', () => {
  it('refuses a moved head, red verify, a conflict, high-risk files, and a stacked PR whose base is not in the train', async () => {
    const w = world({
      prs: [pr(1, { headSha: 'ffff'.repeat(10) }), pr(2), pr(3, { mergeable: false }), pr(4), pr(5, { baseRef: 'other-branch' })],
      verify: { [SHA(2)]: 'failure' },
      files: { 4: ['supabase/migrations/x.sql'] },
    });
    const p = await preflight([1, 2, 3, 4, 5].map((n) => ({ pr: n, sha: SHA(n) })), w.deps);
    expect(p.map((x) => x.ok)).toEqual([false, false, false, false, false]);
    expect(p[0]!.reasons.join()).toMatch(/head moved/);
    expect(p[1]!.reasons.join()).toMatch(/verify is failure/);
    expect(p[2]!.reasons.join()).toMatch(/not mergeable/);
    expect(p[3]!.reasons.join()).toMatch(/high-risk/);
    expect(p[4]!.reasons.join()).toMatch(/not main/);
  });

  it('accepts a stacked PR whose head contains its (earlier, in-train) base', async () => {
    const w = world({ prs: [pr(1), pr(2, { baseRef: 'branch-1' })] });
    w.ancestry.add(`${SHA(1)}>${SHA(2)}`);
    const p = await preflight([{ pr: 1, sha: SHA(1) }, { pr: 2, sha: SHA(2) }], w.deps);
    expect(p.map((x) => x.ok)).toEqual([true, true]);
    expect(p[1]!.stackedOn).toBe(1);
    const w2 = world({ prs: [pr(1), pr(2, { baseRef: 'branch-1' })] }); // head does NOT contain base
    expect((await preflight([{ pr: 1, sha: SHA(1) }, { pr: 2, sha: SHA(2) }], w2.deps))[1]!.reasons.join()).toMatch(/does not contain/);
  });
});

describe('runTrain', () => {
  it('does not start unless production serves main and is healthy', async () => {
    const w = world({ prs: [pr(1)] });
    w.setStamp('bbbb'.repeat(10));
    const r = await runTrain([{ pr: 1, sha: SHA(1) }], w.deps, { dry: false });
    expect(r).toMatchObject({ started: false, outcome: 'aborted' });
    expect(r.aborted_reason).toMatch(/not settled on main/);
    expect(w.calls.merge).toEqual([]);
  });

  it('dry run merges nothing', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const r = await runTrain([{ pr: 1, sha: SHA(1) }, { pr: 2, sha: SHA(2) }], w.deps, { dry: true });
    expect(r.outcome).toBe('dry_run');
    expect(w.calls.merge).toEqual([]);
  });

  it('merges in order, skips a conflicting PR and continues, waits for a build CONTAINING the last merge, verifies once', async () => {
    const body = '```prod-check\nGET /trust -> 200\n```';
    const w = world({ prs: [pr(1, { body }), pr(2), pr(3)], refuse: [2] });
    const r = await runTrain([1, 2, 3].map((n) => ({ pr: n, sha: SHA(n) })), w.deps, { dry: false });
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
    const r = await runTrain([{ pr: 1, sha: SHA(1) }], w.deps, { dry: false });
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
    const r = await runTrain([1, 2, 3].map((n) => ({ pr: n, sha: SHA(n) })), w.deps, { dry: false });
    expect(r.outcome).toBe('failed');
    expect(r.revert_candidates[0]).toEqual([2]);
    expect(w.calls.prepareRevert).toEqual([2]);
    expect(r.revert_prs).toEqual([{ pr: 2, revert_pr: 9002 }]);
    expect(w.calls.merge).toEqual([1, 2, 3]); // no revert was merged
    expect(summary(r)).toMatch(/NOT merged/);
  });

  it('no build containing the last merge within the timeout → unverified, no verification claimed', async () => {
    const w = world({ prs: [pr(1)], stampAfterMerges: () => MAIN0 });
    const r = await runTrain([{ pr: 1, sha: SHA(1) }], w.deps, { dry: false });
    expect(r.outcome).toBe('unverified');
    expect(r.aborted_reason).toMatch(/did not serve a build containing/);
  });

  it('a stacked PR is retargeted to main only after its base merged', async () => {
    const w = world({ prs: [pr(1), pr(2, { baseRef: 'branch-1' })] });
    w.ancestry.add(`${SHA(1)}>${SHA(2)}`);
    const r = await runTrain([{ pr: 1, sha: SHA(1) }, { pr: 2, sha: SHA(2) }], w.deps, { dry: false });
    expect(w.calls.retarget).toEqual([2]);
    expect(r.merged.map((m) => m.pr)).toEqual([1, 2]);
  });
});

describe('revertCandidates', () => {
  it('owners of failed checks first, then the later half, then the earlier half', () => {
    expect(revertCandidates([1, 2, 3, 4], [{ name: 'x', pr: 3, state: 'fail', detail: '' }])).toEqual([[3], [3, 4], [1, 2]]);
    expect(revertCandidates([1, 2, 3], [{ name: 'home', pr: null, state: 'fail', detail: '' }])).toEqual([[3], [1, 2]]);
  });
});


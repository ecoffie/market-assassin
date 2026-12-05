/**
 * merge-batch: the per-PR gate at a pinned head, sequencing one production build apart, dry run by default,
 * skip-and-continue on a failed gate, "merge in the GitHub UI" on the stacked-PR 403, stop on any other merge error,
 * and the final deploy + site check.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exitCode, gatePr, parsePairs, runMergeBatch, type MergeBatchDeps, type MergeResult, type PrState, type VerifyState } from './merge-batch';

const SHA = (n: number) => n.toString(16).padStart(4, '0').repeat(10);
const pr = (n: number, over: Partial<PrState> = {}): PrState =>
  ({ number: n, state: 'open', merged: false, draft: false, headSha: SHA(n), mergeableState: 'clean', autoMergeArmed: false, ...over });

describe('parsePairs', () => {
  it('reads N:SHA pairs (a leading # is fine) and lowercases the SHA', () => {
    expect(parsePairs([`#12:${SHA(12).toUpperCase()}`, `13:${SHA(13)}`])).toEqual([{ number: 12, sha: SHA(12) }, { number: 13, sha: SHA(13) }]);
  });
  it('refuses a short SHA, a malformed pair, a duplicate, and an empty list', () => {
    expect(() => parsePairs(['12:abc1234'])).toThrow(/full 40/);
    expect(() => parsePairs(['twelve'])).toThrow(/not a PR:SHA/);
    expect(() => parsePairs([`12:${SHA(12)}`, `12:${SHA(12)}`])).toThrow(/twice/);
    expect(() => parsePairs([])).toThrow(/no PR:SHA/);
  });
});

describe('gatePr: every condition, at the pinned head', () => {
  const pair = { number: 7, sha: SHA(7) };
  it('passes a clean, green, non-draft PR at the approved head', () => {
    expect(gatePr(pair, pr(7), 'success')).toEqual({ ok: true });
  });
  it.each<[string, Partial<PrState>, VerifyState, RegExp]>([
    ['merged', { merged: true }, 'success', /already merged/],
    ['closed', { state: 'closed' }, 'success', /closed/],
    ['draft', { draft: true }, 'success', /draft/],
    ['auto-merge armed', { autoMergeArmed: true }, 'success', /auto-merge/],
    ['head moved', { headSha: SHA(99) }, 'success', /head moved/],
    ['dirty', { mergeableState: 'dirty' }, 'success', /conflict/],
    ['blocked', { mergeableState: 'blocked' }, 'success', /blocked, not clean/],
    ['unknown', { mergeableState: 'unknown' }, 'success', /unknown, not clean/],
    ['verify failed', {}, 'failure', /verify run failed/],
    ['verify pending', {}, 'pending', /not finished/],
    ['verify missing', {}, 'missing', /no verify run/],
  ])('refuses: %s', (_name, over, verify, reason) => {
    const g = gatePr(pair, pr(7, over), verify);
    expect(g.ok).toBe(false);
    expect(g.ok ? '' : g.reason).toMatch(reason);
  });
});

/** A fake world: PRs, verify results, main's head + its Vercel status, and the merge endpoint. */
function world(opts: {
  prs: PrState[];
  verify?: Record<string, VerifyState>;
  mergeResult?: Record<number, MergeResult>;
  /** Vercel state for main's head, by poll index after each merge (default: success at once). */
  deployStates?: Array<'success' | 'pending' | 'failure' | 'missing'>;
  site?: number | 'error';
  /** Main's head keeps reporting the OLD commit this many polls after a merge (GitHub lag). */
  lagPolls?: number;
}) {
  const prs = new Map(opts.prs.map((p) => [p.number, { ...p }]));
  let mainSha = 'f'.repeat(40);
  let lag = 0;
  let pendingSha: string | null = null;
  let deployIdx = 0;
  const merges: Array<{ n: number; sha: string }> = [];
  const log: string[] = [];
  let sleeps = 0;
  const deps: MergeBatchDeps = {
    getPr: async (n) => ({ ...prs.get(n)! }),
    verify: async (sha) => opts.verify?.[sha] ?? 'success',
    mainDeploy: async () => {
      if (pendingSha && lag-- <= 0) { mainSha = pendingSha; pendingSha = null; }
      const state = opts.deployStates?.[deployIdx++] ?? 'success';
      return { sha: mainSha, state };
    },
    merge: async (n, sha) => {
      merges.push({ n, sha });
      const r = opts.mergeResult?.[n] ?? { kind: 'merged', mergeSha: `m${n}`.padEnd(40, '0') };
      if (r.kind === 'merged') { prs.get(n)!.merged = true; pendingSha = r.mergeSha; lag = opts.lagPolls ?? 0; }
      return r;
    },
    siteStatus: async () => opts.site ?? 200,
    sleep: async () => { sleeps++; },
    log: (l) => { log.push(l); },
  };
  return { deps, merges, log, get sleeps() { return sleeps; } };
}
const pairs = (...ns: number[]) => ns.map((n) => ({ number: n, sha: SHA(n) }));

describe('runMergeBatch', () => {
  it('is a DRY RUN by default: gates every PR, merges nothing, no final check', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const r = await runMergeBatch(pairs(1, 2), w.deps, { go: false });
    expect(w.merges).toEqual([]);
    expect(r.items.map((i) => i.outcome)).toEqual(['would-merge', 'would-merge']);
    expect(r.final).toBeNull();
    expect(exitCode(r)).toBe(0);
  });

  it('with go: merges in order, each pinned to its SHA with the given SHA', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const r = await runMergeBatch(pairs(1, 2), w.deps, { go: true });
    expect(w.merges).toEqual([{ n: 1, sha: SHA(1) }, { n: 2, sha: SHA(2) }]);
    expect(r.items.map((i) => i.outcome)).toEqual(['merged', 'merged']);
    expect(r.final).toEqual({ deploy: 'success', site: 200 });
    expect(exitCode(r)).toBe(0);
  });

  it('skips a gated PR and continues with the next', async () => {
    const w = world({ prs: [pr(1, { mergeableState: 'dirty' }), pr(2), pr(3)], verify: { [SHA(3)]: 'failure' } });
    const r = await runMergeBatch(pairs(1, 2, 3), w.deps, { go: true });
    expect(w.merges.map((m) => m.n)).toEqual([2]);
    expect(r.items.map((i) => i.outcome)).toEqual(['skipped', 'merged', 'skipped']);
    expect(exitCode(r)).toBe(1);
  });

  it('re-reads a PR whose mergeable_state is still unknown, then gates on the settled value', async () => {
    const w = world({ prs: [pr(1, { mergeableState: 'unknown' })] });
    let reads = 0;
    const getPr = w.deps.getPr;
    w.deps.getPr = async (n) => { reads++; const p = await getPr(n); return reads >= 2 ? { ...p, mergeableState: 'clean' } : p; };
    const r = await runMergeBatch(pairs(1), w.deps, { go: true });
    expect(reads).toBe(2);
    expect(r.items[0]!.outcome).toBe('merged');
  });

  it('waits for main\'s Vercel build before EACH merge (one production build apart)', async () => {
    const w = world({ prs: [pr(1), pr(2)], deployStates: ['pending', 'success', 'missing', 'pending', 'success', 'success'] });
    const r = await runMergeBatch(pairs(1, 2), w.deps, { go: true, pollMs: 1 });
    expect(r.items.map((i) => i.outcome)).toEqual(['merged', 'merged']);
    expect(w.sleeps).toBeGreaterThanOrEqual(3);
  });

  it('after a merge, a green status on the OLD head does not count (main must move to the merge commit)', async () => {
    const w = world({ prs: [pr(1), pr(2)], lagPolls: 2 });
    await runMergeBatch(pairs(1, 2), w.deps, { go: true, pollMs: 1 });
    // two lagging polls (old head, green) were waited out before #2 merged
    expect(w.sleeps).toBeGreaterThanOrEqual(2);
    expect(w.merges.map((m) => m.n)).toEqual([1, 2]);
  });

  it('stops before a merge when main\'s build fails, and marks the rest not reached', async () => {
    const w = world({ prs: [pr(1), pr(2)], deployStates: ['success', 'failure'] });
    const r = await runMergeBatch(pairs(1, 2), w.deps, { go: true });
    expect(w.merges.map((m) => m.n)).toEqual([1]);
    expect(r.items.map((i) => i.outcome)).toEqual(['merged', 'not-reached']);
    expect(r.stopped).toMatch(/failing/);
    expect(exitCode(r)).toBe(1);
  });

  it('times out waiting for a build that never finishes', async () => {
    const w = world({ prs: [pr(1)], deployStates: Array(100).fill('pending') });
    const r = await runMergeBatch(pairs(1), w.deps, { go: true, pollMs: 10, deployTimeoutMs: 50 });
    expect(w.merges).toEqual([]);
    expect(r.stopped).toMatch(/still not ready/);
  });

  it('the stacked-PR 403: says merge in the GitHub UI and continues', async () => {
    const w = world({ prs: [pr(1), pr(2)], mergeResult: { 1: { kind: 'stacked' } } });
    const r = await runMergeBatch(pairs(1, 2), w.deps, { go: true });
    expect(r.items.map((i) => i.outcome)).toEqual(['merge-in-ui', 'merged']);
    expect(w.log.join('\n')).toMatch(/merge in the GitHub UI/);
    expect(exitCode(r)).toBe(1);
  });

  it('any other merge error STOPS the batch: nothing after it merges', async () => {
    const w = world({ prs: [pr(1), pr(2)], mergeResult: { 1: { kind: 'error', message: 'Head branch was modified' } } });
    const r = await runMergeBatch(pairs(1, 2), w.deps, { go: true });
    expect(w.merges.map((m) => m.n)).toEqual([1]);
    expect(r.items.map((i) => i.outcome)).toEqual(['skipped', 'not-reached']);
    expect(r.stopped).toMatch(/Head branch was modified/);
    expect(r.final).toBeNull();
  });

  it('a site that does not answer 200 after the final build fails the run', async () => {
    const w = world({ prs: [pr(1)], site: 502 });
    const r = await runMergeBatch(pairs(1), w.deps, { go: true });
    expect(r.final).toEqual({ deploy: 'success', site: 502 });
    expect(exitCode(r)).toBe(1);
  });
});

describe('the CLI never touches production controls', () => {
  it('has no vercel, env, flag or migrate calls, and merges only with --go', () => {
    const cli = readFileSync(join(process.cwd(), 'scripts/release/merge-batch.ts'), 'utf8');
    const code = cli.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/['"`]vercel['"`]|vercel (--prod|promote|rollback|redeploy)|migrate|flag-set|\.env/);
    expect(code).toMatch(/go: args\.includes\('--go'\)/);
    expect(code).toMatch(/merge_method=merge/);
    expect(code).toMatch(/sha=\$\{sha\}/);
  });
});

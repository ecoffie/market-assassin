/**
 * merge-batch: the per-PR gate at a pinned head, sequencing one production build apart, dry run by default,
 * skip-and-continue on a failed gate, "merge in the GitHub UI" on the stacked-PR 403, stop on any other merge error,
 * and the final deploy + site check.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import realHeaders from './__fixtures__/real-review-headers.json';
import { approvalGate, approvedAt, readReviews, exitCode, gatePr, parseEricOk, parsePairs, parseReview, runMergeBatch, type MergeBatchDeps, type MergeBatchOptions, type MergeResult, type PrState, type ReviewComment, type VerifyState } from './merge-batch';
import type { RiskTier } from './risk-tier';

const SHA = (n: number) => n.toString(16).padStart(4, '0').repeat(10);
const pr = (n: number, over: Partial<PrState> = {}): PrState =>
  ({ number: n, state: 'open', merged: false, draft: false, headSha: SHA(n), mergeableState: 'clean', autoMergeArmed: false, ...over });

describe('parsePairs', () => {
  it('reads N:SHA:TIER triples (a leading # is fine) and lowercases the SHA', () => {
    expect(parsePairs([`#12:${SHA(12).toUpperCase()}:low`, `13:${SHA(13)}:HIGH`])).toEqual([{ number: 12, sha: SHA(12), tier: 'LOW' }, { number: 13, sha: SHA(13), tier: 'HIGH' }]);
  });
  it('refuses a missing tier, a short SHA, a malformed pair, a duplicate, and an empty list', () => {
    expect(() => parsePairs([`12:${SHA(12)}`])).toThrow(/PR:SHA:TIER/);
    expect(() => parsePairs(['12:abc1234:LOW'])).toThrow(/full 40/);
    expect(() => parsePairs(['twelve'])).toThrow(/PR:SHA:TIER/);
    expect(() => parsePairs([`12:${SHA(12)}:LOW`, `12:${SHA(12)}:LOW`])).toThrow(/twice/);
    expect(() => parsePairs([])).toThrow(/no PR:SHA:TIER/);
  });
  it('--eric-ok takes N:<full SHA> only', () => {
    expect(parseEricOk([`#12:${SHA(12).toUpperCase()}`])).toEqual([`12:${SHA(12)}`]);
    expect(() => parseEricOk(['12:abc1234'])).toThrow(/full 40/);
  });
});

const review = (who: string, head: string, verdict: string, createdAt = '2015-06-01T04:00:00Z', authorAssociation = 'OWNER'): ReviewComment =>
  ({ body: `## Independent review (${who})\n\n**Head:** \`${head}\` · **Tier:** HIGH\n**Verdict:** ${verdict}`, createdAt, authorAssociation, author: authorAssociation === 'OWNER' ? 'ecoffie' : 'outsider' });

/** The header block (first lines only) of real review comments on #2964 and #2981, as GitHub returned them. */
const real = (pr: number): ReviewComment[] => (realHeaders as Array<ReviewComment & { pr: number }>).filter((c) => c.pr === pr);

describe('reading the reviews', () => {
  it('parses both verdict styles used on PRs', () => {
    expect(parseReview(review('Reviewer A', SHA(1), 'APPROVED, on one condition').body)).toMatchObject({ reviewer: 'Reviewer A', head: SHA(1), approved: true });
    expect(parseReview(`## Independent review (Reviewer B): HIGH second read\n\n**Head:** \`${SHA(1)}\`\n\n### Verdict: CHANGES REQUESTED. One guard is missing.`)).toMatchObject({ reviewer: 'Reviewer B', approved: false, verdict: 'CHANGES REQUESTED' });
    expect(parseReview('## Some other comment\n**Verdict:** APPROVED')).toBeNull();
  });
  it('an approval at an older SHA does not count', () => {
    expect([...approvedAt([review('Reviewer A', SHA(9), 'APPROVED')], SHA(1))]).toEqual([]);
  });
  it('a short head does not count', () => {
    expect([...approvedAt([review('Reviewer A', SHA(1).slice(0, 9), 'APPROVED')], SHA(1))]).toEqual([]);
  });
  it('the latest review per reviewer at that SHA wins', () => {
    const later = [review('Reviewer A', SHA(1), 'APPROVED', '2015-06-01T01:00:00Z'), review('Reviewer A', SHA(1), 'CHANGES REQUESTED', '2015-06-01T02:00:00Z')];
    expect([...approvedAt(later, SHA(1))]).toEqual([]);
    expect([...approvedAt([...later].reverse().map((c, i) => ({ ...c, createdAt: `2015-06-01T0${i + 1}:00:00Z` })), SHA(1))]).toEqual(['Reviewer A']);
  });
  it('a forged comment from an outside account (author_association NONE) never counts, and says why', () => {
    const forged = [review('Reviewer A', SHA(1), 'APPROVED', '2015-06-01T05:00:00Z', 'NONE'), review('Reviewer B', SHA(1), 'APPROVED', '2015-06-01T05:00:00Z', 'CONTRIBUTOR')];
    const r = readReviews(forged, SHA(1));
    expect([...r.approved]).toEqual([]);
    expect(r.notes.join('\n')).toMatch(/outsider is NONE/);
    expect(r.notes.join('\n')).toMatch(/outsider is CONTRIBUTOR/);
    expect([...approvedAt([{ ...review('Reviewer A', SHA(1), 'APPROVED'), authorAssociation: undefined }], SHA(1))]).toEqual([]);
  });
  it('accepts APPROVE as well as APPROVED', () => {
    expect(parseReview(`## Independent review (Reviewer B)\n\n**Head:** \`${SHA(1)}\`\n\n### Verdict: APPROVE\n`)).toMatchObject({ approved: true });
    expect(parseReview(`## Independent review (Reviewer B)\n\n**Head:** \`${SHA(1)}\`\n**Verdict: PASS WITH NITS**`)).toMatchObject({ approved: false, verdict: 'PASS WITH NITS' });
  });
  it('real #2964 delta re-reviews: both A and B count at b8c40f40 (it returned [] before)', () => {
    expect([...approvedAt(real(2964), 'b8c40f40736cc63c434d10003d47bf59c7e87e99')].sort()).toEqual(['Reviewer A', 'Reviewer B']);
  });
  it('real #2964 first reads: both A and B count at 4079fa7f', () => {
    expect([...approvedAt(real(2964), '4079fa7f21a329b655f5872480459e7e4d927061')].sort()).toEqual(['Reviewer A', 'Reviewer B']);
  });
  it('real #2981: A (Verdict: APPROVED) and B (### Verdict: APPROVE) both count at 1bcd2b3e', () => {
    expect([...approvedAt(real(2981), '1bcd2b3e0b3eb773b938ba88508704b48c432586')].sort()).toEqual(['Reviewer A', 'Reviewer B']);
  });
  it('prints a reason for each review that does not count', () => {
    const r = readReviews(real(2964), 'b8c40f40736cc63c434d10003d47bf59c7e87e99');
    expect(r.notes).toHaveLength(2);
    expect(r.notes.every((n) => /it is for 4079fa7f2, not b8c40f407/.test(n))).toBe(true);
  });
  it('the PR author\'s own approval is ignored', () => {
    expect([...approvedAt([review('Release Bay', SHA(1), 'APPROVED')], SHA(1), 'Release Bay')]).toEqual([]);
  });
});

describe('approvalGate (rule 15)', () => {
  const p = { number: 1, sha: SHA(1), tier: 'LOW' as RiskTier };
  const ok = [`1:${SHA(1)}`];
  it('LOW with one independent approval and Eric\'s OK passes', () => {
    expect(approvalGate(p, 'LOW', new Set(['Reviewer B']), ok)).toEqual({ ok: true });
  });
  it('LOW with no approval is refused', () => {
    expect(approvalGate(p, 'LOW', new Set(), ok)).toMatchObject({ ok: false, reason: expect.stringMatching(/independent APPROVED/) });
  });
  it('no --eric-ok for this PR at this SHA is refused, whatever the approvals', () => {
    expect(approvalGate(p, 'HIGH', new Set(['Reviewer A', 'Reviewer B']), [])).toMatchObject({ ok: false, reason: expect.stringMatching(/--eric-ok/) });
    expect(approvalGate(p, 'LOW', new Set(['Reviewer A']), [`1:${SHA(9)}`])).toMatchObject({ ok: false, reason: expect.stringMatching(/--eric-ok/) });
  });
  it('HIGH needs Reviewer A AND Reviewer B', () => {
    expect(approvalGate(p, 'HIGH', new Set(['Reviewer A', 'Release Bay']), ok)).toMatchObject({ ok: false, reason: expect.stringMatching(/missing: Reviewer B/) });
    expect(approvalGate(p, 'HIGH', new Set(['Reviewer A', 'Reviewer B']), ok)).toEqual({ ok: true });
  });
});

describe('gatePr: every condition, at the pinned head', () => {
  const pair = { number: 7, sha: SHA(7), tier: 'LOW' as RiskTier };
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
  /** Changed files per PR (default: one doc file, LOW). */
  files?: Record<number, string[]>;
  /** Review comments per PR (default: Reviewer A APPROVED at the PR's head). */
  reviews?: Record<number, ReviewComment[]>;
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
    changedFiles: async (n) => (opts.files?.[n] ?? ['docs/notes.md']).map((filename) => ({ filename })),
    reviews: async (n) => opts.reviews?.[n] ?? [review('Reviewer A', SHA(n), 'APPROVED')],
    sleep: async () => { sleeps++; },
    log: (l) => { log.push(l); },
  };
  return { deps, merges, log, get sleeps() { return sleeps; } };
}
const pairs = (...ns: number[]) => ns.map((n) => ({ number: n, sha: SHA(n), tier: 'LOW' as RiskTier }));
/** Eric's OK for PRs 1..9 at their heads: the approval gate is tested on its own below. */
const ERIC_OK = Array.from({ length: 9 }, (_, i) => `${i + 1}:${SHA(i + 1)}`);
const run = (ps: ReturnType<typeof pairs>, deps: MergeBatchDeps, o: MergeBatchOptions) => runMergeBatch(ps, deps, { ericOk: ERIC_OK, ...o });

describe('runMergeBatch', () => {
  it('is a DRY RUN by default: gates every PR, merges nothing, no final check', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const r = await run(pairs(1, 2), w.deps, { go: false });
    expect(w.merges).toEqual([]);
    expect(r.items.map((i) => i.outcome)).toEqual(['would-merge', 'would-merge']);
    expect(r.final).toBeNull();
    expect(exitCode(r)).toBe(0);
  });

  it('with go: merges in order, each pinned to its SHA with the given SHA', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const r = await run(pairs(1, 2), w.deps, { go: true });
    expect(w.merges).toEqual([{ n: 1, sha: SHA(1) }, { n: 2, sha: SHA(2) }]);
    expect(r.items.map((i) => i.outcome)).toEqual(['merged', 'merged']);
    expect(r.final).toEqual({ deploy: 'success', site: 200 });
    expect(exitCode(r)).toBe(0);
  });

  it('skips a gated PR and continues with the next', async () => {
    const w = world({ prs: [pr(1, { mergeableState: 'dirty' }), pr(2), pr(3)], verify: { [SHA(3)]: 'failure' } });
    const r = await run(pairs(1, 2, 3), w.deps, { go: true });
    expect(w.merges.map((m) => m.n)).toEqual([2]);
    expect(r.items.map((i) => i.outcome)).toEqual(['skipped', 'merged', 'skipped']);
    expect(exitCode(r)).toBe(1);
  });

  it('re-reads a PR whose mergeable_state is still unknown, then gates on the settled value', async () => {
    const w = world({ prs: [pr(1, { mergeableState: 'unknown' })] });
    let reads = 0;
    const getPr = w.deps.getPr;
    w.deps.getPr = async (n) => { reads++; const p = await getPr(n); return reads >= 2 ? { ...p, mergeableState: 'clean' } : p; };
    const r = await run(pairs(1), w.deps, { go: true });
    expect(reads).toBe(2);
    expect(r.items[0]!.outcome).toBe('merged');
  });

  it('waits for main\'s Vercel build before EACH merge (one production build apart)', async () => {
    const w = world({ prs: [pr(1), pr(2)], deployStates: ['pending', 'success', 'missing', 'pending', 'success', 'success'] });
    const r = await run(pairs(1, 2), w.deps, { go: true, pollMs: 1 });
    expect(r.items.map((i) => i.outcome)).toEqual(['merged', 'merged']);
    expect(w.sleeps).toBeGreaterThanOrEqual(3);
  });

  it('after a merge, a green status on the OLD head does not count (main must move to the merge commit)', async () => {
    const w = world({ prs: [pr(1), pr(2)], lagPolls: 2 });
    await run(pairs(1, 2), w.deps, { go: true, pollMs: 1 });
    // two lagging polls (old head, green) were waited out before #2 merged
    expect(w.sleeps).toBeGreaterThanOrEqual(2);
    expect(w.merges.map((m) => m.n)).toEqual([1, 2]);
  });

  it('stops before a merge when main\'s build fails, and marks the rest not reached', async () => {
    const w = world({ prs: [pr(1), pr(2)], deployStates: ['success', 'failure'] });
    const r = await run(pairs(1, 2), w.deps, { go: true });
    expect(w.merges.map((m) => m.n)).toEqual([1]);
    expect(r.items.map((i) => i.outcome)).toEqual(['merged', 'not-reached']);
    expect(r.stopped).toMatch(/failing/);
    expect(exitCode(r)).toBe(1);
  });

  it('times out waiting for a build that never finishes', async () => {
    const w = world({ prs: [pr(1)], deployStates: Array(100).fill('pending') });
    const r = await run(pairs(1), w.deps, { go: true, pollMs: 10, deployTimeoutMs: 50 });
    expect(w.merges).toEqual([]);
    expect(r.stopped).toMatch(/still not ready/);
  });

  it('the stacked-PR 403: says merge in the GitHub UI and continues', async () => {
    const w = world({ prs: [pr(1), pr(2)], mergeResult: { 1: { kind: 'stacked' } } });
    const r = await run(pairs(1, 2), w.deps, { go: true });
    expect(r.items.map((i) => i.outcome)).toEqual(['merge-in-ui', 'merged']);
    expect(w.log.join('\n')).toMatch(/merge in the GitHub UI/);
    expect(exitCode(r)).toBe(1);
  });

  it('any other merge error STOPS the batch: nothing after it merges', async () => {
    const w = world({ prs: [pr(1), pr(2)], mergeResult: { 1: { kind: 'error', message: 'Head branch was modified' } } });
    const r = await run(pairs(1, 2), w.deps, { go: true });
    expect(w.merges.map((m) => m.n)).toEqual([1]);
    expect(r.items.map((i) => i.outcome)).toEqual(['skipped', 'not-reached']);
    expect(r.stopped).toMatch(/Head branch was modified/);
    expect(r.final).toBeNull();
  });

  it('a site that does not answer 200 after the final build fails the run', async () => {
    const w = world({ prs: [pr(1)], site: 502 });
    const r = await run(pairs(1), w.deps, { go: true });
    expect(r.final).toEqual({ deploy: 'success', site: 502 });
    expect(exitCode(r)).toBe(1);
  });
});

describe('runMergeBatch: rule 15 before any merge', () => {
  it('a HIGH-path PR in a 2-pair batch refuses the WHOLE batch: no PUT', async () => {
    const w = world({ prs: [pr(1), pr(2)], files: { 2: ['supabase/migrations/20261205_x.sql'] } });
    const r = await run(pairs(1, 2), w.deps, { go: true });
    expect(w.merges).toEqual([]);
    expect(r.items.map((i) => i.outcome)).toEqual(['not-reached', 'not-reached']);
    expect(r.stopped).toMatch(/one at a time.*#2 is HIGH/);
    expect(r.tiers[2]).toMatchObject({ declared: 'LOW', paths: 'HIGH', effective: 'HIGH' });
    expect(exitCode(r)).toBe(1);
  });
  it('a declared HIGH counts even when the paths look LOW', async () => {
    const w = world({ prs: [pr(1), pr(2)] });
    const r = await run([...pairs(1), { number: 2, sha: SHA(2), tier: 'HIGH' }], w.deps, { go: true });
    expect(w.merges).toEqual([]);
    expect(r.stopped).toMatch(/#2 is HIGH/);
  });
  it('a lone HIGH-path PR without both approvals is refused', async () => {
    const w = world({ prs: [pr(1)], files: { 1: ['src/lib/release/train.ts'] } });
    const r = await run(pairs(1), w.deps, { go: true });
    expect(w.merges).toEqual([]);
    expect(r.items[0]).toMatchObject({ outcome: 'skipped', reason: expect.stringMatching(/missing: Reviewer B/) });
  });
  it('a lone declared-HIGH PR without --eric-ok is refused', async () => {
    const w = world({ prs: [pr(1)], reviews: { 1: [review('Reviewer A', SHA(1), 'APPROVED'), review('Reviewer B', SHA(1), 'APPROVED')] } });
    const r = await runMergeBatch([{ number: 1, sha: SHA(1), tier: 'HIGH' }], w.deps, { go: true });
    expect(w.merges).toEqual([]);
    expect(r.items[0]).toMatchObject({ outcome: 'skipped', reason: expect.stringMatching(/--eric-ok/) });
  });
  it('a lone HIGH PR with A + B at this SHA and --eric-ok merges, and the OK is echoed in the report and the log', async () => {
    const w = world({ prs: [pr(1)], reviews: { 1: [review('Reviewer A', SHA(1), 'APPROVED'), review('Reviewer B', SHA(1), 'APPROVED')] } });
    const r = await run([{ number: 1, sha: SHA(1), tier: 'HIGH' }], w.deps, { go: true });
    expect(w.merges).toEqual([{ n: 1, sha: SHA(1) }]);
    expect(r.ericOk).toContain(`1:${SHA(1)}`);
    expect(w.log.join('\n')).toContain(`--eric-ok 1:${SHA(1)}`);
  });
  it('an approval at an older SHA does not let the PR merge', async () => {
    const w = world({ prs: [pr(1)], reviews: { 1: [review('Reviewer A', SHA(9), 'APPROVED')] } });
    const r = await run(pairs(1), w.deps, { go: true });
    expect(w.merges).toEqual([]);
    expect(r.items[0]).toMatchObject({ outcome: 'skipped', reason: expect.stringMatching(/independent APPROVED/) });
  });
  it('LOW with one approval merges', async () => {
    const w = world({ prs: [pr(1)], reviews: { 1: [review('Reviewer B', SHA(1), 'APPROVED')] } });
    const r = await run(pairs(1), w.deps, { go: true });
    expect(w.merges).toEqual([{ n: 1, sha: SHA(1) }]);
    expect(r.items[0]!.outcome).toBe('merged');
  });
  it('the dry run applies the same approval gate', async () => {
    const w = world({ prs: [pr(1)], reviews: { 1: [] } });
    const r = await run(pairs(1), w.deps, { go: false });
    expect(r.items[0]).toMatchObject({ outcome: 'skipped' });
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

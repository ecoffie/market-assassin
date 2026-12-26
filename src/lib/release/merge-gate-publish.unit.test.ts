/**
 * Overlapping gate runs on one head: an older snapshot must never publish `success` over a newer failure (verify).
 */
import { describe, expect, it } from 'vitest';
import { MERGE_GATE_CHECK, type PullReview } from './merge-gate';
import { MAX_PUBLISH_ATTEMPTS, evaluateAndPublish, type GateCheckBody, type GateCheckRun, type GatePublishDeps, type GatePull } from './merge-gate-publish';

const HEAD = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);
const APP = { id: 999001, slug: 'mindy-orbital' };
const ACTIONS = { id: 15368, slug: 'github-actions' };

function run(over: Partial<GateCheckRun> & { id: number; name: string }): GateCheckRun {
  return { status: 'completed', conclusion: 'success', started_at: '2024-12-01T00:00:00Z', head_sha: HEAD, app: APP, ...over };
}
const verify = run({ id: 1, name: 'verify', app: ACTIONS });
const verifyFailed = run({ id: 2, name: 'verify', app: ACTIONS, conclusion: 'failure', started_at: '2024-12-01T02:00:00Z' });

/** A HIGH path, so a pass needs two exact-head PASS verdicts from different model families. */
const HIGH_FILE = { filename: 'src/lib/mcp/packages.ts', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' };

/** Reviewer A (Grok, ecoffie) and Reviewer B (Gemini, cursor[bot]) PASS on either head, in the formats posted on #3452 and #3457. */
const REVIEWS_PASS: PullReview[] = [HEAD, NEXT].flatMap((sha) => [
  { login: 'ecoffie', state: 'COMMENTED', commitId: null, submittedAt: '2024-12-01T00:30:00Z', body: `## Reviewer A (Max, Grok) — PASS @${sha}`, userType: 'User' },
  { login: 'cursor[bot]', state: 'COMMENTED', commitId: null, submittedAt: '2024-12-01T00:31:00Z', body: `Reviewer B (gemini-4-neon) review at ${sha}: PASS`, userType: 'Bot' },
]);

function harness(over: { runs: () => GateCheckRun[]; pull?: () => GatePull; reviews?: () => Promise<PullReview[]>; commits?: string[]; hardGates?: GatePublishDeps['hardGates'] }) {
  const posted: GateCheckBody[] = [];
  const deps: GatePublishDeps = {
    getPull: async () => (over.pull ?? (() => ({ state: 'open', merged: false, head: { sha: HEAD }, labels: [] })))(),
    files: async () => [HIGH_FILE],
    reviews: over.reviews ?? (async () => REVIEWS_PASS),
    commitMessages: async () => over.commits ?? ['feat: x'],
    checkRuns: async () => over.runs(),
    hardGates: over.hardGates ?? (async () => []),
    postCheck: async (body) => { posted.push(body); },
    appId: String(APP.id),
    appSlug: APP.slug,
    now: () => new Date('2024-12-01T03:00:00Z'),
  };
  return { deps, posted };
}

describe('evaluateAndPublish', () => {
  it('sanity: a HIGH path with green verify and a Grok + Gemini PASS passes, and a failed verify fails', async () => {
    const pass = harness({ runs: () => [verify] });
    expect((await evaluateAndPublish(7, pass.deps)).kind).toBe('posted');
    expect(pass.posted.map((p) => p.conclusion)).toEqual(['success']);
    expect(pass.posted[0]!.output.summary).not.toMatch(/owner/i);
    const fail = harness({ runs: () => [verify, verifyFailed] });
    await evaluateAndPublish(7, fail.deps);
    expect(fail.posted.map((p) => p.conclusion)).toEqual(['failure']);
  });

  it('a HIGH PR passes with no owner decision, and a declined orbital/owner-approval check on the head changes nothing', async () => {
    const none = harness({ runs: () => [verify] });
    await evaluateAndPublish(7, none.deps);
    const declined = run({ id: 11, name: 'orbital/owner-approval', conclusion: 'failure', started_at: '2024-12-01T02:00:00Z' });
    const withDecline = harness({ runs: () => [verify, declined] });
    await evaluateAndPublish(7, withDecline.deps);
    expect(none.posted.map((p) => p.conclusion)).toEqual(['success']);
    expect(withDecline.posted.map((p) => p.conclusion)).toEqual(['success']);
    expect(withDecline.posted[0]!.output.title).toMatch(/passed \(HIGH\)/);
  });

  it('one family is not enough, and no owner-approval check is read or needed', async () => {
    const one = harness({ runs: () => [verify], reviews: async () => [REVIEWS_PASS[0]!] });
    await evaluateAndPublish(7, one.deps);
    expect(one.posted.map((p) => p.conclusion)).toEqual(['failure']);
    expect(one.posted[0]!.output.summary).toMatch(/two different model families/);
  });

  it('reads the author family from the PR commits: a Claude-built PR needs a non-Claude pair', async () => {
    const claudeTrailer = 'feat: x\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>';
    const claudeB: PullReview[] = [REVIEWS_PASS[0]!, { ...REVIEWS_PASS[1]!, body: `Reviewer B (Claude Opus) review at ${HEAD}: PASS` }];
    const blocked = harness({ runs: () => [verify], reviews: async () => claudeB, commits: [claudeTrailer] });
    await evaluateAndPublish(7, blocked.deps);
    expect(blocked.posted.map((p) => p.conclusion)).toEqual(['failure']);
    const ok = harness({ runs: () => [verify], commits: [claudeTrailer] });
    await evaluateAndPublish(7, ok.deps);
    expect(ok.posted.map((p) => p.conclusion)).toEqual(['success']);
  });

  it('a commit list that cannot be read posts nothing', async () => {
    const { deps, posted } = harness({ runs: () => [verify] });
    deps.commitMessages = async () => { throw new Error('GitHub 502'); };
    await expect(evaluateAndPublish(7, deps)).rejects.toThrow(/502/);
    expect(posted).toEqual([]);
  });

  it('delayed review gathering: a verify failure that lands mid-evaluation is never overwritten by the older green snapshot', async () => {
    let failureLanded = false;
    let release!: () => void;
    const reviewsGate = new Promise<void>((r) => { release = r; });
    const { deps, posted } = harness({
      runs: () => (failureLanded ? [verify, verifyFailed] : [verify]),
      reviews: async () => { await reviewsGate; return REVIEWS_PASS; },
    });
    const first = evaluateAndPublish(7, deps);
    // The snapshot of check runs has been taken (verify green); now verify fails while reviews are still loading.
    await new Promise((r) => setTimeout(r, 0));
    failureLanded = true;
    release();
    const outcome = await first;
    expect(outcome.kind).toBe('posted');
    expect(posted.map((p) => p.conclusion)).toEqual(['failure']);
    expect(posted.some((p) => p.conclusion === 'success')).toBe(false);
  });

  it('a head that moves during evaluation is re-evaluated on the new head, never published on the old one', async () => {
    let calls = 0;
    const { deps, posted } = harness({
      runs: () => [verify],
      pull: () => ({ state: 'open', merged: false, head: { sha: ++calls <= 1 ? HEAD : NEXT }, labels: [] }),
    });
    const baseRuns = deps.checkRuns;
    deps.checkRuns = async (sha) => (await baseRuns(sha)).map((r) => ({ ...r, head_sha: sha }));
    await evaluateAndPublish(7, deps);
    expect(posted.map((p) => p.head_sha)).toEqual([NEXT]);
  });

  it('gives up without posting when the inputs never settle', async () => {
    let n = 0;
    const { deps, posted } = harness({
      runs: () => [run({ id: 100 + n, name: 'verify', app: ACTIONS, conclusion: n++ % 2 ? 'success' : 'failure', started_at: `2024-12-01T0${n % 10}:00:00Z` })],
    });
    await expect(evaluateAndPublish(7, deps)).rejects.toThrow(/kept changing/);
    expect(posted).toEqual([]);
    expect(MAX_PUBLISH_ATTEMPTS).toBeGreaterThan(1);
  });

  it('does not post again when the newest merge-gate check already says the same thing', async () => {
    const first = harness({ runs: () => [verify] });
    await evaluateAndPublish(7, first.deps);
    const existing = run({ id: 50, name: MERGE_GATE_CHECK, output: { summary: first.posted[0]!.output.summary } });
    const again = harness({ runs: () => [verify, existing] });
    expect((await evaluateAndPublish(7, again.deps)).kind).toBe('unchanged');
    expect(again.posted).toEqual([]);
  });

  it('a merged or closed pull request posts nothing', async () => {
    const { deps, posted } = harness({ runs: () => [verify], pull: () => ({ state: 'closed', merged: true, head: { sha: HEAD }, labels: [] }) });
    expect((await evaluateAndPublish(7, deps)).kind).toBe('not_open');
    expect(posted).toEqual([]);
  });
});

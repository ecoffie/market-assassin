/**
 * Overlapping gate runs on one head: an older snapshot must never publish `success` over a newer owner decline.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CODEX_LOGIN, MERGE_GATE_CHECK, OWNER_APPROVAL_CHECK, type PullReview } from './merge-gate';
import { MAX_PUBLISH_ATTEMPTS, evaluateAndPublish, type GateCheckBody, type GateCheckRun, type GatePublishDeps, type GatePull } from './merge-gate-publish';

const HEAD = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);
const APP = { id: 999001, slug: 'mindy-orbital' };
const ACTIONS = { id: 15368, slug: 'github-actions' };

function run(over: Partial<GateCheckRun> & { id: number; name: string }): GateCheckRun {
  return { status: 'completed', conclusion: 'success', started_at: '2024-12-01T00:00:00Z', head_sha: HEAD, app: APP, ...over };
}
const verify = run({ id: 1, name: 'verify', app: ACTIONS });
const approved = run({ id: 10, name: OWNER_APPROVAL_CHECK, started_at: '2024-12-01T01:00:00Z' });
const declined = run({ id: 11, name: OWNER_APPROVAL_CHECK, conclusion: 'failure', started_at: '2024-12-01T02:00:00Z' });

/** A HIGH path, so a pass needs the owner approval. */
const HIGH_FILE = { filename: 'src/lib/mcp/packages.ts', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' };

/** A Codex PASS on either head, as a conversation comment (commitId null), so a HIGH path needs only the owner check to move. */
const CODEX_PASS: PullReview = {
  login: DEFAULT_CODEX_LOGIN,
  state: 'COMMENTED',
  commitId: null,
  submittedAt: '2024-12-01T00:30:00Z',
  body: `Codex verdict: PASS ${HEAD}\nCodex verdict: PASS ${NEXT}`,
  userType: 'Bot',
  appSlug: 'chatgpt-codex-connector',
};

function harness(over: { runs: () => GateCheckRun[]; pull?: () => GatePull; reviews?: () => Promise<PullReview[]> }) {
  const posted: GateCheckBody[] = [];
  const deps: GatePublishDeps = {
    getPull: async () => (over.pull ?? (() => ({ state: 'open', merged: false, head: { sha: HEAD }, labels: [] })))(),
    files: async () => [HIGH_FILE],
    reviews: over.reviews ?? (async () => [CODEX_PASS]),
    checkRuns: async () => over.runs(),
    postCheck: async (body) => { posted.push(body); },
    appId: String(APP.id),
    appSlug: APP.slug,
    now: () => new Date('2024-12-01T03:00:00Z'),
  };
  return { deps, posted };
}

describe('evaluateAndPublish', () => {
  it('sanity: an approved owner check on a HIGH path passes and a declined one fails', async () => {
    const pass = harness({ runs: () => [verify, approved] });
    expect((await evaluateAndPublish(7, pass.deps)).kind).toBe('posted');
    expect(pass.posted.map((p) => p.conclusion)).toEqual(['success']);
    const fail = harness({ runs: () => [verify, approved, declined] });
    await evaluateAndPublish(7, fail.deps);
    expect(fail.posted.map((p) => p.conclusion)).toEqual(['failure']);
  });

  it('delayed review gathering: an owner decline that lands mid-evaluation is never overwritten by the older approved snapshot', async () => {
    let declineLanded = false;
    let release!: () => void;
    const reviewsGate = new Promise<void>((r) => { release = r; });
    const { deps, posted } = harness({
      runs: () => (declineLanded ? [verify, approved, declined] : [verify, approved]),
      reviews: async () => { await reviewsGate; return [CODEX_PASS]; },
    });
    const first = evaluateAndPublish(7, deps);
    // The snapshot of check runs has been taken (owner approved); now the decline arrives while reviews are still loading.
    await new Promise((r) => setTimeout(r, 0));
    declineLanded = true;
    release();
    const outcome = await first;
    expect(outcome.kind).toBe('posted');
    expect(posted.map((p) => p.conclusion)).toEqual(['failure']);
    expect(posted.some((p) => p.conclusion === 'success')).toBe(false);
  });

  it('a head that moves during evaluation is re-evaluated on the new head, never published on the old one', async () => {
    let calls = 0;
    const { deps, posted } = harness({
      runs: () => [verify, approved],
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
      runs: () => [verify, run({ id: 100 + n++, name: OWNER_APPROVAL_CHECK })],
    });
    await expect(evaluateAndPublish(7, deps)).rejects.toThrow(/kept changing/);
    expect(posted).toEqual([]);
    expect(MAX_PUBLISH_ATTEMPTS).toBeGreaterThan(1);
  });

  it('does not post again when the newest merge-gate check already says the same thing', async () => {
    const first = harness({ runs: () => [verify, approved] });
    await evaluateAndPublish(7, first.deps);
    const existing = run({ id: 50, name: MERGE_GATE_CHECK, output: { summary: first.posted[0]!.output.summary } });
    const again = harness({ runs: () => [verify, approved, existing] });
    expect((await evaluateAndPublish(7, again.deps)).kind).toBe('unchanged');
    expect(again.posted).toEqual([]);
  });

  it('a merged or closed pull request posts nothing', async () => {
    const { deps, posted } = harness({ runs: () => [verify], pull: () => ({ state: 'closed', merged: true, head: { sha: HEAD }, labels: [] }) });
    expect((await evaluateAndPublish(7, deps)).kind).toBe('not_open');
    expect(posted).toEqual([]);
  });
});

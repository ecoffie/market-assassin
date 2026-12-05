/**
 * SHA-guarded sequential merge (Eric, 2026-12-05: "yes build the local setup").
 *
 * The release controller (Release Bay) hands over an explicit, already-approved list of PR:SHA pairs. For each pair,
 * in order:
 *   1. wait until main's Vercel production build is `success` (merges are spaced one production build apart);
 *   2. gate the PR at that exact head: open, not draft, no auto-merge armed, head.sha == the given SHA,
 *      mergeable_state `clean`, and the newest non-skipped `verify` run completed with `success`;
 *   3. merge with `sha=<given SHA>` and `merge_method=merge` (GitHub refuses if the head moved in between).
 * A PR that fails a gate is SKIPPED with the reason; the batch continues. GitHub's "stacked PRs" 403 is reported as
 * "merge in the GitHub UI" and the batch continues. Any other merge error STOPS the batch (nothing after it merges).
 * After the last merge it waits for the final main build and checks getmindy.ai answers 200.
 *
 * This decides nothing about approval: it only executes pairs the controller already approved (rule 15). It never
 * touches vercel, env vars, flags or migrations. Dry run unless `go` is set. CLI: scripts/release/merge-batch.ts.
 */

export interface BatchPair { number: number; sha: string }

export interface PrState {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  draft: boolean;
  headSha: string;
  /** GitHub `mergeable_state`: clean | dirty | blocked | behind | unstable | unknown | has_hooks | draft */
  mergeableState: string;
  autoMergeArmed: boolean;
}

export type VerifyState = 'success' | 'failure' | 'pending' | 'missing';

export type Gate = { ok: true } | { ok: false; reason: string };

export type MergeResult =
  | { kind: 'merged'; mergeSha: string }
  | { kind: 'stacked' }
  | { kind: 'error'; message: string };

export interface MergeBatchDeps {
  getPr(n: number): Promise<PrState>;
  verify(sha: string): Promise<VerifyState>;
  /** The Vercel production status of main's current head commit. */
  mainDeploy(): Promise<{ sha: string; state: 'success' | 'pending' | 'failure' | 'missing' }>;
  merge(n: number, sha: string): Promise<MergeResult>;
  siteStatus(): Promise<number | 'error'>;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
}

export interface MergeBatchOptions {
  go: boolean;
  /** How long to wait for main's Vercel build before stopping (default 25 min). */
  deployTimeoutMs?: number;
  pollMs?: number;
  /** How many times to re-read a PR whose mergeable_state is still `unknown` (GitHub computes it lazily). */
  unknownRetries?: number;
}

export type ItemOutcome =
  | { number: number; sha: string; outcome: 'merged'; mergeSha: string }
  | { number: number; sha: string; outcome: 'would-merge' }
  | { number: number; sha: string; outcome: 'skipped'; reason: string }
  | { number: number; sha: string; outcome: 'merge-in-ui' }
  | { number: number; sha: string; outcome: 'not-reached' };

export interface BatchReport {
  dryRun: boolean;
  items: ItemOutcome[];
  stopped: string | null;
  /** null when no merge happened (dry run, or every item skipped). */
  final: { deploy: 'success' | 'failure' | 'timeout'; site: number | 'error' | 'not-checked' } | null;
}

const FULL_SHA = /^[0-9a-f]{40}$/;

/** Parse `N:SHA` arguments. Only full 40-character SHAs: a merge is pinned to an exact head. */
export function parsePairs(args: string[]): BatchPair[] {
  const out: BatchPair[] = [];
  const seen = new Set<number>();
  for (const a of args) {
    const m = /^#?(\d+):([0-9a-fA-F]+)$/.exec(a.trim());
    if (!m) throw new Error(`not a PR:SHA pair: ${a}`);
    const number = Number(m[1]);
    const sha = m[2]!.toLowerCase();
    if (!FULL_SHA.test(sha)) throw new Error(`#${number}: the SHA must be the full 40 characters (got ${sha.length})`);
    if (seen.has(number)) throw new Error(`#${number} is listed twice`);
    seen.add(number);
    out.push({ number, sha });
  }
  if (!out.length) throw new Error('no PR:SHA pairs given');
  return out;
}

/** The merge gate for one PR at one pinned head. Pure. */
export function gatePr(pair: BatchPair, pr: PrState, verify: VerifyState): Gate {
  if (pr.merged) return { ok: false, reason: 'already merged' };
  if (pr.state !== 'open') return { ok: false, reason: 'PR is closed' };
  if (pr.draft) return { ok: false, reason: 'PR is a draft' };
  if (pr.autoMergeArmed) return { ok: false, reason: 'auto-merge is armed (disarm it; this tool merges explicitly)' };
  if (pr.headSha.toLowerCase() !== pair.sha) return { ok: false, reason: `head moved: ${pr.headSha.slice(0, 9)} ≠ approved ${pair.sha.slice(0, 9)}` };
  if (pr.mergeableState === 'dirty') return { ok: false, reason: 'merge conflict (dirty)' };
  if (pr.mergeableState !== 'clean') return { ok: false, reason: `mergeable_state is ${pr.mergeableState}, not clean` };
  if (verify === 'failure') return { ok: false, reason: 'newest verify run failed' };
  if (verify === 'pending') return { ok: false, reason: 'newest verify run has not finished' };
  if (verify === 'missing') return { ok: false, reason: 'no verify run at this head' };
  return { ok: true };
}

/**
 * Wait for main's Vercel build. After a merge, `expectSha` is that merge commit: main's head must have MOVED to it
 * before its status counts (right after a merge GitHub can still report the previous head's green build).
 */
async function waitForMainDeploy(deps: MergeBatchDeps, opts: Required<Pick<MergeBatchOptions, 'deployTimeoutMs' | 'pollMs'>>, expectSha: string | null): Promise<'success' | 'failure' | 'timeout'> {
  const deadline = opts.deployTimeoutMs;
  let waited = 0;
  for (;;) {
    const d = await deps.mainDeploy();
    const current = !expectSha || d.sha === expectSha;
    if (current && d.state === 'success') return 'success';
    if (current && d.state === 'failure') return 'failure';
    if (waited >= deadline) return 'timeout';
    await deps.sleep(opts.pollMs);
    waited += opts.pollMs;
  }
}

export async function runMergeBatch(pairs: BatchPair[], deps: MergeBatchDeps, options: MergeBatchOptions): Promise<BatchReport> {
  const opts = { deployTimeoutMs: 25 * 60_000, pollMs: 20_000, unknownRetries: 3, ...options };
  const report: BatchReport = { dryRun: !opts.go, items: [], stopped: null, final: null };
  let lastMerge: string | null = null;

  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i]!;
    // 1. main must be live before the next merge goes on top of it.
    const deploy = await waitForMainDeploy(deps, opts, lastMerge);
    if (deploy !== 'success') {
      report.stopped = `main's Vercel build is ${deploy === 'timeout' ? 'still not ready' : 'failing'}; stopped before #${pair.number}`;
      for (const rest of pairs.slice(i)) report.items.push({ ...rest, outcome: 'not-reached' });
      break;
    }

    // 2. the gate, at the pinned head. `unknown` is GitHub still computing mergeability: re-read a few times.
    let pr = await deps.getPr(pair.number);
    for (let r = 0; pr.mergeableState === 'unknown' && r < opts.unknownRetries; r++) {
      await deps.sleep(3_000);
      pr = await deps.getPr(pair.number);
    }
    const gate = gatePr(pair, pr, await deps.verify(pair.sha));
    if (!gate.ok) {
      deps.log(`#${pair.number} SKIP: ${gate.reason}`);
      report.items.push({ ...pair, outcome: 'skipped', reason: gate.reason });
      continue;
    }
    if (!opts.go) {
      deps.log(`#${pair.number} would merge at ${pair.sha.slice(0, 9)} (dry run)`);
      report.items.push({ ...pair, outcome: 'would-merge' });
      continue;
    }

    // 3. merge, pinned to the SHA.
    const res = await deps.merge(pair.number, pair.sha);
    if (res.kind === 'merged') {
      deps.log(`#${pair.number} merged → ${res.mergeSha.slice(0, 9)}`);
      report.items.push({ ...pair, outcome: 'merged', mergeSha: res.mergeSha });
      lastMerge = res.mergeSha;
    } else if (res.kind === 'stacked') {
      deps.log(`#${pair.number}: merge in the GitHub UI (the API refuses stacked PRs)`);
      report.items.push({ ...pair, outcome: 'merge-in-ui' });
    } else {
      report.stopped = `#${pair.number} merge failed: ${res.message}`;
      report.items.push({ ...pair, outcome: 'skipped', reason: `merge failed: ${res.message}` });
      for (const rest of pairs.slice(i + 1)) report.items.push({ ...rest, outcome: 'not-reached' });
      break;
    }
  }

  // 4. after the last merge: the final production build, then the site itself.
  if (lastMerge) {
    const deploy = await waitForMainDeploy(deps, opts, lastMerge);
    report.final = { deploy, site: deploy === 'success' ? await deps.siteStatus() : 'not-checked' };
  }
  return report;
}

/** Exit code: 0 = every item merged (or would merge) and the site answered 200; 1 = anything else needs a look. */
export function exitCode(r: BatchReport): 0 | 1 {
  if (r.stopped) return 1;
  if (r.items.some((i) => i.outcome !== 'merged' && i.outcome !== 'would-merge')) return 1;
  if (r.final && (r.final.deploy !== 'success' || r.final.site !== 200)) return 1;
  return 0;
}

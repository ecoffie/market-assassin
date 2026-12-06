/**
 * SHA-guarded sequential merge (Eric, 2026-12-05: "yes build the local setup").
 *
 * This is the RULE 15 PER-PR PATH: Eric's word on each PR at each SHA, recorded by the operator as `--eric-ok N:SHA`.
 * It is NOT the LOW/MEDIUM self-merge path: that runs only through `scripts/release/train.ts --approved-by reviewer`
 * with its approval records (CLAUDE.md, docs/agents/release-trains.md).
 *
 * Before anything merges, every pair's tier is the HIGHER of the reviewer-declared tier (`N:SHA:TIER`) and
 * `classifyRisk()` over the PR's changed files. HIGH releases one at a time, never on a train: a batch of more than one
 * pair that contains a HIGH PR is refused whole, before any merge.
 *
 * Then, for each pair, in order:
 *   1. wait until main's Vercel production build is `success` (merges are spaced one production build apart);
 *   2. gate the PR at that exact head: open, not draft, no auto-merge armed, head.sha == the given SHA,
 *      mergeable_state `clean`, and the newest non-skipped `verify` run completed with `success`;
 *   3. require the approvals at that exact SHA (`## Independent review (…)` comments, latest per reviewer, the PR
 *      author's own label ignored) plus the operator's `--eric-ok N:SHA`:
 *      LOW/MEDIUM → at least one of Reviewer A, Reviewer B, Release Bay APPROVED;
 *      HIGH → Reviewer A AND Reviewer B APPROVED;
 *   4. merge with `sha=<given SHA>` and `merge_method=merge` (GitHub refuses if the head moved in between).
 * A PR that fails a gate is SKIPPED with the reason; the batch continues. GitHub's "stacked PRs" 403 is reported as
 * "merge in the GitHub UI" (at the same SHA, with the same approvals) and the batch continues. Any other merge error
 * STOPS the batch (nothing after it merges). After the last merge it waits for the final main build and checks
 * getmindy.ai answers 200.
 *
 * Every session acts on GitHub as ONE account, so neither the comments nor `--eric-ok` PROVE who approved: they are
 * records, and skipping them becomes a deliberate, logged act. It never touches vercel, env vars, flags or migrations.
 * Dry run unless `go` is set. CLI: scripts/release/merge-batch.ts.
 */
import { classifyRisk, type ChangedFile, type RiskTier } from './risk-tier';

export type ReviewerLabel = 'Reviewer A' | 'Reviewer B' | 'Release Bay';
export interface ReviewComment {
  body: string;
  createdAt: string;
  /** GitHub's author_association. The repo is public: only OWNER, MEMBER or COLLABORATOR comments can count. */
  authorAssociation?: string;
  author?: string;
}
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export interface BatchPair { number: number; sha: string; tier: RiskTier }

export interface PrState {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  draft: boolean;
  headSha: string;
  /** GitHub `mergeable_state`: clean | dirty | blocked | behind | unstable | unknown | has_hooks | draft */
  mergeableState: string;
  autoMergeArmed: boolean;
  /** The PR's authoring session when it is one of the reviewer labels (its own approvals never count). */
  authorLabel?: ReviewerLabel | null;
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
  changedFiles(n: number): Promise<ChangedFile[]>;
  /** The PR's issue comments (reviews are posted as `## Independent review (…)` comments). */
  reviews(n: number): Promise<ReviewComment[]>;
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
  /** `N:SHA` attestations that Eric OK'd that PR at that exact SHA (rule 15). Echoed into the report and the log. */
  ericOk?: string[];
}

export type ItemOutcome =
  | { number: number; sha: string; outcome: 'merged'; mergeSha: string }
  | { number: number; sha: string; outcome: 'would-merge' }
  | { number: number; sha: string; outcome: 'skipped'; reason: string }
  | { number: number; sha: string; outcome: 'merge-in-ui' }
  | { number: number; sha: string; outcome: 'not-reached' };

export interface TierLine { declared: RiskTier; paths: RiskTier; effective: RiskTier; reasons: string[] }

export interface BatchReport {
  dryRun: boolean;
  items: ItemOutcome[];
  stopped: string | null;
  tiers: Record<number, TierLine>;
  /** The operator's `--eric-ok` attestations, echoed verbatim. */
  ericOk: string[];
  /** null when no merge happened (dry run, or every item skipped). */
  final: { deploy: 'success' | 'failure' | 'timeout'; site: number | 'error' | 'not-checked' } | null;
}

const FULL_SHA = /^[0-9a-f]{40}$/;

/** Parse `N:SHA:TIER` arguments (the train's grammar). Only full 40-character SHAs: a merge is pinned to an exact head. */
export function parsePairs(args: string[]): BatchPair[] {
  const out: BatchPair[] = [];
  const seen = new Set<number>();
  for (const a of args) {
    const m = /^#?(\d+):([0-9a-fA-F]+):(LOW|MEDIUM|HIGH)$/i.exec(a.trim());
    if (!m) throw new Error(`not a PR:SHA:TIER triple (TIER = the reviewer-declared LOW, MEDIUM or HIGH): ${a}`);
    const number = Number(m[1]);
    const sha = m[2]!.toLowerCase();
    if (!FULL_SHA.test(sha)) throw new Error(`#${number}: the SHA must be the full 40 characters (got ${sha.length})`);
    if (seen.has(number)) throw new Error(`#${number} is listed twice`);
    seen.add(number);
    out.push({ number, sha, tier: m[3]!.toUpperCase() as RiskTier });
  }
  if (!out.length) throw new Error('no PR:SHA:TIER triples given');
  return out;
}

/** Parse `--eric-ok N:SHA` values. Full SHAs only, so an OK can never cover a different head. */
export function parseEricOk(values: string[]): string[] {
  return values.map((v) => {
    const m = /^#?(\d+):([0-9a-fA-F]+)$/.exec(v.trim());
    if (!m || !FULL_SHA.test(m[2]!.toLowerCase())) throw new Error(`--eric-ok must be N:<full 40-char SHA>: ${v}`);
    return `${Number(m[1])}:${m[2]!.toLowerCase()}`;
  });
}

const RANK: Record<RiskTier, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
const higher = (a: RiskTier, b: RiskTier): RiskTier => (RANK[a] >= RANK[b] ? a : b);

/**
 * One `## Independent review (Reviewer A|Reviewer B|Release Bay)` comment: who, at which head, which verdict.
 * The canonical format (docs/agents/release-trains.md) is `**Head:** \`<full sha>\`` and
 * `**Verdict:** APPROVED | CHANGES REQUESTED`. Formats already in use on past PRs are read too:
 * `### Verdict: APPROVE`, `**Verdict: PASS WITH NITS**`, and delta re-reviews with no Verdict line
 * (`**Head:** \`<sha>\` (delta …). **APPROVED.**`, or the SHA in the heading plus `**My APPROVE carries to this head.**`).
 */
export function parseReview(body: string): { reviewer: ReviewerLabel; head: string | null; approved: boolean; verdict: string } | null {
  const who = /^##\s*Independent review\s*\((Reviewer A|Reviewer B|Release Bay)\)(.*)$/m.exec(body);
  if (!who) return null;
  const headLine = /\*\*Head:\*\*\s*`?([0-9a-fA-F]{7,40})`?/.exec(body)?.[1];
  const inTitle = /\b([0-9a-fA-F]{40})\b/.exec(who[2] ?? '')?.[1];
  const head = (headLine ?? inTitle)?.toLowerCase() ?? null;
  let verdict = (/(?:\*\*Verdict:(?:\*\*)?|^#{1,4}\s*Verdict:)\s*\**\s*([A-Za-z][A-Za-z ]*)/m.exec(body)?.[1] ?? '').trim().toUpperCase();
  // A delta re-review with no Verdict line: a bold standalone APPROVE/APPROVED statement.
  if (!verdict && /\*\*\s*(?:My\s+)?APPROVED?\b[^*\n]*\*\*/.test(body)) verdict = 'APPROVED (delta)';
  return { reviewer: who[1] as ReviewerLabel, head, approved: /^APPROVED?\b/.test(verdict), verdict: verdict || 'none found' };
}

/**
 * Read every Independent-review comment against `sha`. A reviewer counts when their LATEST trusted review at exactly
 * that SHA is an approval. Every comment that does not count gets a printed reason.
 */
export function readReviews(comments: ReviewComment[], sha: string, authorLabel: ReviewerLabel | null = null): { approved: Set<ReviewerLabel>; notes: string[] } {
  const latest = new Map<ReviewerLabel, { ok: boolean; at: string }>();
  const notes: string[] = [];
  const want = sha.toLowerCase();
  for (const c of [...comments].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    const r = parseReview(c.body);
    if (!r) continue;
    const tag = `${r.reviewer} @ ${c.createdAt}`;
    if (!TRUSTED_ASSOCIATIONS.has(String(c.authorAssociation ?? '').toUpperCase())) { notes.push(`${tag}: ignored, author ${c.author ?? '?'} is ${c.authorAssociation ?? 'unknown'} (only OWNER, MEMBER or COLLABORATOR count)`); continue; }
    if (r.reviewer === authorLabel) { notes.push(`${tag}: ignored, ${r.reviewer} authored this PR`); continue; }
    if (!r.head) { notes.push(`${tag}: ignored, no Head SHA found`); continue; }
    if (r.head !== want) { notes.push(`${tag}: ignored, it is for ${r.head.length < 40 ? 'a short head ' : ''}${r.head.slice(0, 9)}, not ${want.slice(0, 9)}`); continue; }
    if (!r.approved) notes.push(`${tag}: at this SHA, verdict ${r.verdict}`);
    latest.set(r.reviewer, { ok: r.approved, at: c.createdAt });
  }
  return { approved: new Set([...latest].filter(([, v]) => v.ok).map(([who]) => who)), notes };
}

/** Reviewers whose LATEST trusted review at exactly `sha` is an approval. */
export function approvedAt(comments: ReviewComment[], sha: string, authorLabel: ReviewerLabel | null = null): Set<ReviewerLabel> {
  return readReviews(comments, sha, authorLabel).approved;
}

/** Rule 15 at one head: Eric's attested OK, plus one independent APPROVED (LOW/MEDIUM) or Reviewer A AND B (HIGH). Pure. */
export function approvalGate(pair: BatchPair, tier: RiskTier, approved: Set<ReviewerLabel>, ericOk: string[]): Gate {
  if (!ericOk.includes(`${pair.number}:${pair.sha}`)) return { ok: false, reason: `no --eric-ok ${pair.number}:${pair.sha} (rule 15: Eric's OK on this PR at this SHA)` };
  if (tier === 'HIGH') {
    const missing = (['Reviewer A', 'Reviewer B'] as const).filter((r) => !approved.has(r));
    if (missing.length) return { ok: false, reason: `HIGH needs Reviewer A and Reviewer B APPROVED at ${pair.sha.slice(0, 9)}; missing: ${missing.join(', ')}` };
    return { ok: true };
  }
  if (!approved.size) return { ok: false, reason: `${tier} needs an independent APPROVED (Reviewer A, Reviewer B or Release Bay) at ${pair.sha.slice(0, 9)}` };
  return { ok: true };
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
  const ericOk = opts.ericOk ?? [];
  const report: BatchReport = { dryRun: !opts.go, items: [], stopped: null, tiers: {}, ericOk, final: null };
  let lastMerge: string | null = null;

  // 0. tiers, before anything merges: the higher of the declared tier and the changed paths.
  for (const pair of pairs) {
    const risk = classifyRisk(await deps.changedFiles(pair.number));
    report.tiers[pair.number] = { declared: pair.tier, paths: risk.tier, effective: higher(pair.tier, risk.tier), reasons: risk.reasons };
  }
  const high = pairs.filter((p) => report.tiers[p.number]!.effective === 'HIGH');
  if (pairs.length > 1 && high.length) {
    report.stopped = `HIGH releases one at a time, never in a batch: ${high.map((p) => `#${p.number}`).join(', ')} ${high.length > 1 ? 'are' : 'is'} HIGH. Run each HIGH PR on its own; nothing was merged`;
    deps.log(report.stopped);
    for (const p of pairs) report.items.push({ number: p.number, sha: p.sha, outcome: 'not-reached' });
    return report;
  }

  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i]!;
    // 1. main must be live before the next merge goes on top of it.
    const deploy = await waitForMainDeploy(deps, opts, lastMerge);
    if (deploy !== 'success') {
      report.stopped = `main's Vercel build is ${deploy === 'timeout' ? 'still not ready' : 'failing'}; stopped before #${pair.number}`;
      for (const rest of pairs.slice(i)) report.items.push({ number: rest.number, sha: rest.sha, outcome: 'not-reached' });
      break;
    }

    // 2. the gate, at the pinned head. `unknown` is GitHub still computing mergeability: re-read a few times.
    let pr = await deps.getPr(pair.number);
    for (let r = 0; pr.mergeableState === 'unknown' && r < opts.unknownRetries; r++) {
      await deps.sleep(3_000);
      pr = await deps.getPr(pair.number);
    }
    let gate = gatePr(pair, pr, await deps.verify(pair.sha));
    const tier = report.tiers[pair.number]!.effective;
    if (gate.ok) {
      const rv = readReviews(await deps.reviews(pair.number), pair.sha, pr.authorLabel ?? null);
      for (const n of rv.notes) deps.log(`#${pair.number} review ${n}`);
      gate = approvalGate(pair, tier, rv.approved, ericOk);
    }
    if (!gate.ok) {
      deps.log(`#${pair.number} SKIP: ${gate.reason}`);
      report.items.push({ number: pair.number, sha: pair.sha, outcome: 'skipped', reason: gate.reason });
      continue;
    }
    if (!opts.go) {
      deps.log(`#${pair.number} would merge at ${pair.sha.slice(0, 9)} (dry run)`);
      report.items.push({ number: pair.number, sha: pair.sha, outcome: 'would-merge' });
      continue;
    }

    // 3. merge, pinned to the SHA.
    deps.log(`#${pair.number} [${tier}]: Eric's OK attested by the operator (--eric-ok ${pair.number}:${pair.sha})`);
    const res = await deps.merge(pair.number, pair.sha);
    if (res.kind === 'merged') {
      deps.log(`#${pair.number} merged → ${res.mergeSha.slice(0, 9)}`);
      report.items.push({ number: pair.number, sha: pair.sha, outcome: 'merged', mergeSha: res.mergeSha });
      lastMerge = res.mergeSha;
    } else if (res.kind === 'stacked') {
      deps.log(`#${pair.number}: merge in the GitHub UI (the API refuses stacked PRs), at exactly ${pair.sha} and only with the approvals and Eric's OK checked above; the UI skips this tool's gates`);
      report.items.push({ number: pair.number, sha: pair.sha, outcome: 'merge-in-ui' });
    } else {
      report.stopped = `#${pair.number} merge failed: ${res.message}`;
      report.items.push({ number: pair.number, sha: pair.sha, outcome: 'skipped', reason: `merge failed: ${res.message}` });
      for (const rest of pairs.slice(i + 1)) report.items.push({ number: rest.number, sha: rest.sha, outcome: 'not-reached' });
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

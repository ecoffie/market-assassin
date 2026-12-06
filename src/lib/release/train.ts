/**
 * Release trains (Eric, 2026-11-29: "build release trains"). Release a whole approved batch with ONE production
 * build and ONE verification, instead of 10–15 minutes per PR. scripts/release/train.ts drives it; this module holds
 * every rule and is unit-tested with injected dependencies (no production writes in tests).
 *
 *   1. settle    production serves main (stamp == main tip) and the standard checks pass, or nothing starts
 *   2. preflight per PR: head == pinned SHA, verify green on it, mergeable, base main (or stacked on an earlier train
 *                PR whose pinned head it contains), and no high-risk paths (those release one at a time)
 *   3. merge     sequentially, with the pinned SHA; re-check mergeable before each; a refusal is skipped + recorded
 *   4. wait      until the production stamp CONTAINS the last merged commit (Vercel may skip intermediate builds)
 *   5. verify    once: the standard set + every merged PR's prod-check block; a Vercel firewall answer is UNVERIFIED
 *   0. approval  who approved the batch: 'eric' (his "merge batch": LOW + MEDIUM) or 'reviewer' (self-merge: an
 *                independent reviewer APPROVED each pinned head; LOW + MEDIUM, only while docs/agents/self-merge.json
 *                is enabled, the revert guard has not tripped since it was enabled, and no `no-auto-merge` label).
 *                HIGH never rides a train. A trip is sticky: only Eric re-enables (a newer enabled_at).
 *   6. on fail   STOP, rank revert candidates (PRs whose own checks failed, then halves of the train), PREPARE draft
 *                revert PRs. Nothing is ever reverted, redeployed, promoted or rolled back here.
 */
import { classifyRisk, describeGuard, revertGuard, selfMergeState, type ChangedFile, type MainMerge, type RevertGuard, type RiskTier, type SelfMergeState, type SelfMergeSwitch } from './risk-tier';
import { evaluateStep, isFirewallResponse, parseProdChecks, type Check, type ObservedResponse } from './prod-check';

export type DeclaredTier = 'LOW' | 'MEDIUM' | 'HIGH';
/** One approved PR: the pinned head and the risk tier the independent reviewer declared AT that head. */
export interface TrainItem { pr: number; sha: string; tier?: DeclaredTier }

export interface PrInfo {
  number: number;
  headSha: string;
  headRef: string;
  baseRef: string;
  /** GitHub's mergeable flag; null while GitHub is still computing it. */
  mergeable: boolean | null;
  merged: boolean;
  body: string | null;
  /** PR labels; `no-auto-merge` keeps a PR out of a self-merge train. */
  labels?: string[];
  /** GitHub's merge_commit_sha once merged (for the read-back). */
  mergeCommitSha?: string | null;
}

export type CheckState = 'pass' | 'fail' | 'unverified';
export interface CheckResult { name: string; pr: number | null; state: CheckState; detail: string }

export interface TrainDeps {
  getPr(pr: number): Promise<PrInfo>;
  /** Conclusion of the `verify` check run on a commit. */
  verifyState(sha: string): Promise<'success' | 'failure' | 'pending' | 'missing'>;
  /** Changed files; with status + patch where available (needed to call a new script LOW). */
  changedFiles(pr: number): Promise<Array<ChangedFile | string>>;
  /** Commits on main (first-parent) since an ISO time, with full messages. Feeds the revert-rate guard. */
  recentMainMerges(sinceIso: string): Promise<MainMerge[]>;
  /** Files main changed since its merge-base with `headSha` (GitHub compare head...main): trunk drift. */
  mainFilesSince(headSha: string): Promise<string[]>;
  /** docs/agents/self-merge.json at `ref` (a main SHA), or null if missing. Read-only: the train never writes it. */
  selfMergeSwitch(ref: string): Promise<SelfMergeSwitch | null>;
  /** The controller-written approval record for a PR (branch release-approvals, approvals/<pr>.json), or null. */
  approvalRecord(pr: number): Promise<ApprovalRecord | null>;
  /** True when `ancestor` is reachable from `descendant` (or equal). */
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
  mainTip(): Promise<string>;
  /** The commit production serves (maps-account-build stamp on /opportunity-map), or null if unreadable. */
  servingSha(): Promise<string | null>;
  /** Merge with the pinned head SHA. Resolves the merge commit, or a refusal reason. */
  merge(pr: number, sha: string): Promise<{ ok: true; mergeSha: string } | { ok: false; reason: string; unknown?: true }>;
  /** Parent SHAs of a commit, in order (a direct merge commit's parents are [main tip at merge time, merged head]). */
  commitParents(sha: string): Promise<string[]>;
  /** Retarget a stacked PR to main once its base PR has merged. */
  retargetToMain(pr: number): Promise<void>;
  /** One HTTP request, redirects NOT followed. Must report x-vercel-mitigated as `mitigated`. */
  http(method: 'GET' | 'HEAD' | 'POST', url: string): Promise<ObservedResponse>;
  /** Prepare (never merge) a draft revert PR for a merged PR. Resolves its number, or null if it could not. */
  prepareRevert(pr: number, mergeSha: string): Promise<number | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
}

// ── risk tiers + revert guard live in ./risk-tier (re-exported for existing callers) ────────────────────────────────
export { HIGH_RISK_PATTERNS, highRiskHits } from './risk-tier';

/**
 * The `verify` conclusion for a commit from its check runs: the NEWEST run decides (an older success does not make a
 * later failure green). Newest = latest started_at, then highest id. Skipped/neutral runs are ignored.
 */
/** GitHub Actions' app id: our `verify` is the Actions check of that name, never a same-named check from another app. */
export const ACTIONS_APP_ID = 15368;

export function newestVerify(runs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; app?: { id?: number } | null }>): 'success' | 'failure' | 'pending' | 'missing' {
  // a skipped or neutral run (a duplicate trigger, a path filter) is not a verdict: it never decides either way; and a
  // check merely NAMED verify from another app never counts (parity with merge-guarded.sh; Codex on #3061)
  const v = runs.filter((r) => r.name === 'verify' && r.app?.id === ACTIONS_APP_ID && r.conclusion !== 'skipped' && r.conclusion !== 'neutral').sort((a, b) => (Date.parse(b.started_at ?? '') || 0) - (Date.parse(a.started_at ?? '') || 0) || b.id - a.id)[0];
  if (!v) return 'missing';
  if (v.status !== 'completed') return 'pending';
  return v.conclusion === 'success' ? 'success' : 'failure';
}

// ── the standard production checks (run before and after) ─────────────────────────────────────────────────────────
export interface StandardCheck { name: string; method: 'GET' | 'POST'; url: string; expect: number[]; redirectTo?: string }
export const STANDARD_CHECKS: StandardCheck[] = [
  { name: 'home', method: 'GET', url: 'https://getmindy.ai/', expect: [200] },
  { name: 'map', method: 'GET', url: 'https://getmindy.ai/opportunity-map', expect: [200] },
  { name: 'pricing', method: 'GET', url: 'https://getmindy.ai/pricing', expect: [200] },
  { name: 'mcp setup', method: 'GET', url: 'https://getmindy.ai/mcp/setup', expect: [200] },
  { name: 'agency page', method: 'GET', url: 'https://getmindy.ai/agencies/department-of-veterans-affairs', expect: [200] },
  { name: 'agency alias', method: 'GET', url: 'https://getmindy.ai/agencies/va', expect: [301, 302, 307, 308], redirectTo: '/agencies/department-of-veterans-affairs' },
  { name: 'mcp oauth metadata', method: 'GET', url: 'https://mcp.getmindy.ai/.well-known/oauth-authorization-server', expect: [200] },
  { name: 'mcp endpoint', method: 'POST', url: 'https://mcp.getmindy.ai/mcp', expect: [400, 401, 406] },
];

export const FIREWALL_RETRIES_MS = [5_000, 15_000, 30_000];

async function settled(deps: TrainDeps, method: 'GET' | 'HEAD' | 'POST', url: string): Promise<ObservedResponse | 'error'> {
  let res: ObservedResponse;
  try { res = await deps.http(method, url); } catch { return 'error'; }
  for (const wait of FIREWALL_RETRIES_MS) {
    if (!isFirewallResponse(res)) break;
    await deps.sleep(wait);
    try { res = await deps.http(method, url); } catch { return 'error'; }
  }
  return res;
}

export async function runStandardCheck(c: StandardCheck, deps: TrainDeps): Promise<CheckResult> {
  const res = await settled(deps, c.method, c.url);
  if (res === 'error') return { name: c.name, pr: null, state: 'unverified', detail: 'request failed' };
  if (isFirewallResponse(res)) return { name: c.name, pr: null, state: 'unverified', detail: `Vercel firewall (${res.mitigated}) answered ${res.status}` };
  if (!c.expect.includes(res.status)) return { name: c.name, pr: null, state: 'fail', detail: `got ${res.status}, expected ${c.expect.join('/')}` };
  if (c.redirectTo) {
    let loc = '';
    try { loc = res.location ? new URL(res.location, c.url).pathname : ''; } catch { loc = res.location || ''; }
    if (loc !== c.redirectTo) return { name: c.name, pr: null, state: 'fail', detail: `redirects to ${loc || '(none)'}, expected ${c.redirectTo}` };
  }
  return { name: c.name, pr: null, state: 'pass', detail: String(res.status) };
}

/** One prod-check line (from a PR body), following only the redirects it declares. */
export async function runDeclaredCheck(c: Check, pr: number, deps: TrainDeps): Promise<CheckResult> {
  let url = c.url;
  for (let i = 0; i < c.steps.length; i++) {
    const res = await settled(deps, c.method, url);
    if (res === 'error') return { name: c.source, pr, state: 'unverified', detail: `request to ${url} failed` };
    if (isFirewallResponse(res)) return { name: c.source, pr, state: 'unverified', detail: `Vercel firewall (${res.mitigated}) answered ${res.status}` };
    const fails = evaluateStep(c.steps[i]!, res);
    if (fails.length) return { name: c.source, pr, state: 'fail', detail: fails.join('; ') };
    if (i < c.steps.length - 1) {
      if (!res.location) return { name: c.source, pr, state: 'fail', detail: 'expected a redirect' };
      url = new URL(res.location, url).toString();
    }
  }
  return { name: c.source, pr, state: 'pass', detail: 'ok' };
}

// ── preflight ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type ApprovedBy = 'eric' | 'reviewer';

/**
 * A reviewer's verdict, written by the RELEASE CONTROLLER (never the author) to approvals/<pr>.json on the
 * release-approvals branch (scripts/release/record-approval.ts). Every session acts on GitHub as one account, so this
 * record cannot PROVE independence by itself: independence is enforced by process (only the controller writes records
 * and runs the train). The train enforces what it can check: the verdict, the exact head, and reviewer != author.
 */
export interface ApprovalRecord { pr: number; head_sha: string; verdict: string; tier: string; reviewer_session: string; author_session: string; recorded_at: string }

export function checkApproval(rec: ApprovalRecord | null, it: TrainItem, headSha: string): string[] {
  if (!rec) return ['no approval record (approvals/<pr>.json on release-approvals)'];
  const r: string[] = [];
  if (rec.pr !== it.pr) r.push(`approval record is for #${rec.pr}`);
  if (rec.verdict !== 'APPROVED') r.push(`approval record verdict is ${rec.verdict}`);
  if (!rec.head_sha || !headSha.startsWith(rec.head_sha.toLowerCase()) || !headSha.startsWith(it.sha.toLowerCase())) r.push(`approval record is for head ${String(rec.head_sha).slice(0, 9)}, not ${headSha.slice(0, 9)}`);
  if (!rec.reviewer_session || !rec.author_session) r.push('approval record lacks reviewer or author session');
  else if (rec.reviewer_session === rec.author_session) r.push('approval record reviewer is the author');
  if (rec.tier !== 'LOW' && rec.tier !== 'MEDIUM') r.push(`approval record tier is ${rec.tier}`);
  else if (it.tier && it.tier !== rec.tier && it.tier !== 'HIGH') r.push(`pinned tier ${it.tier} differs from the recorded ${rec.tier}`);
  return r;
}
export interface Preflight { pr: number; sha: string; ok: boolean; reasons: string[]; stackedOn: number | null; info: PrInfo | null; tier: RiskTier | null }

export interface PreflightOpts { approvedBy: ApprovedBy; selfMerge: SelfMergeState | null }

export async function preflight(items: TrainItem[], deps: TrainDeps, opts: PreflightOpts = { approvedBy: 'eric', selfMerge: null }): Promise<Preflight[]> {
  const out: Preflight[] = [];
  const headRefs = new Map<string, TrainItem>();
  for (const it of items) {
    const reasons: string[] = [];
    let info: PrInfo | null = null;
    let stackedOn: number | null = null;
    let tier: RiskTier | null = null;
    try { info = await deps.getPr(it.pr); } catch (e) { reasons.push(`PR unreadable: ${(e as Error).message}`); }
    if (info) {
      if (info.merged) reasons.push('already merged');
      if (!it.sha || !info.headSha.startsWith(it.sha.toLowerCase())) reasons.push(`head moved: pinned ${it.sha.slice(0, 9)}, now ${info.headSha.slice(0, 9)}`);
      const v = await deps.verifyState(info.headSha);
      if (v !== 'success') reasons.push(`verify is ${v} on ${info.headSha.slice(0, 9)}`);
      if (info.mergeable === false) reasons.push('not mergeable (conflict)');
      if (info.baseRef !== 'main') {
        const base = headRefs.get(info.baseRef);
        if (!base) reasons.push(`base is ${info.baseRef}, not main, and no earlier PR in this train owns that branch`);
        else if (!(await deps.isAncestor(base.sha, info.headSha))) reasons.push(`stacked on #${base.pr} but its head does not contain #${base.pr}'s pinned ${base.sha.slice(0, 9)}`);
        else stackedOn = base.pr;
      }
      // "HIGH never rides" needs two independent signals: the reviewer's declared tier at this exact head AND the paths.
      if (!it.tier) reasons.push('no reviewer-declared tier at this head (pin as PR:SHA:TIER)');
      else if (it.tier === 'HIGH') reasons.push('reviewer declared HIGH: releases one at a time, with Eric\'s OK');
      const risk = classifyRisk(await deps.changedFiles(it.pr));
      tier = risk.tier;
      if (risk.tier === 'HIGH') reasons.push(`HIGH risk (release one at a time, with Eric's OK): ${risk.reasons.join(', ')}`);
      else if (opts.approvedBy === 'reviewer') {
        if (!opts.selfMerge?.on) reasons.push(`self-merge is off (${opts.selfMerge?.reason ?? 'unknown'}): needs Eric's approval`);
        let rec: ApprovalRecord | null = null;
        try { rec = await deps.approvalRecord(it.pr); } catch (e) { reasons.push(`approval record unreadable: ${(e as Error).message}`); }
        reasons.push(...checkApproval(rec, it, info.headSha));
        if ((info.labels ?? []).includes('no-auto-merge')) reasons.push('labelled no-auto-merge: needs Eric\'s approval');
      }
      headRefs.set(info.headRef, it);
    }
    out.push({ pr: it.pr, sha: it.sha, ok: reasons.length === 0, reasons, stackedOn, info, tier });
  }
  return out;
}

// ── the train ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface TrainReport {
  started: boolean;
  dry: boolean;
  aborted_reason: string | null;
  approved_by: ApprovedBy;
  self_merge: SelfMergeState | null;
  revert_guard: RevertGuard | null;
  preflight: Array<{ pr: number; ok: boolean; tier: RiskTier | null; reasons: string[] }>;
  merged: Array<{ pr: number; sha: string; merge_sha: string }>;
  /** The merge call said yes but the read-back disagreed: it MAY be on main. Never counted as merged or verified. */
  merged_unconfirmed: Array<{ pr: number; merge_sha: string; reason: string }>;
  skipped: Array<{ pr: number; reason: string }>;
  live_stamp: string | null;
  checks: CheckResult[];
  outcome: 'dry_run' | 'aborted' | 'nothing_merged' | 'verified' | 'failed' | 'unverified';
  revert_candidates: number[][];
  revert_prs: Array<{ pr: number; revert_pr: number | null }>;
}

export const STAMP_TIMEOUT_MS = 30 * 60_000;
const REVERT_WINDOW_MS = 7 * 86_400_000;
export const STAMP_POLL_MS = 30_000;
const MERGEABLE_TRIES = 5;

export async function runTrain(items: TrainItem[], deps: TrainDeps, opts: { dry: boolean; approvedBy?: ApprovedBy }): Promise<TrainReport> {
  const approvedBy: ApprovedBy = opts.approvedBy ?? 'eric';
  const report: TrainReport = { started: false, dry: opts.dry, approved_by: approvedBy, self_merge: null, revert_guard: null, aborted_reason: null, preflight: [], merged: [], merged_unconfirmed: [], skipped: [], live_stamp: null, checks: [], outcome: 'aborted', revert_candidates: [], revert_prs: [] };

  // 0. revert guard + self-merge switch first, so even an aborted train reports them
  let sw: SelfMergeSwitch | null = null;
  try { sw = await deps.selfMergeSwitch(await deps.mainTip()); } catch (e) { deps.log(`self-merge switch unreadable: ${(e as Error).message}`); }
  const enabledAt = sw?.enabled && sw.enabled_at ? Date.parse(sw.enabled_at) : NaN;
  const lookbackFrom = Math.min(deps.now(), Number.isFinite(enabledAt) ? enabledAt : deps.now()) - REVERT_WINDOW_MS;
  let merges: MainMerge[] | null = null;
  try {
    merges = await deps.recentMainMerges(new Date(lookbackFrom).toISOString());
    report.revert_guard = revertGuard(merges, deps.now());
  } catch (e) {
    deps.log(`revert-rate guard unavailable: ${(e as Error).message}`);
  }
  report.self_merge = selfMergeState(sw, merges, deps.now());

  // 1. production settled on main, and healthy before we touch anything
  const [tip, stamp] = await Promise.all([deps.mainTip(), deps.servingSha()]);
  report.live_stamp = stamp;
  if (!stamp) { report.aborted_reason = 'production build stamp unreadable'; return report; }
  if (!tip.startsWith(stamp) && !stamp.startsWith(tip)) { report.aborted_reason = `production is not settled on main: serving ${stamp.slice(0, 9)}, main is ${tip.slice(0, 9)}`; return report; }
  const before = await Promise.all(STANDARD_CHECKS.map((c) => runStandardCheck(c, deps)));
  const badBefore = before.filter((c) => c.state !== 'pass');
  if (badBefore.length) { report.checks = before; report.aborted_reason = `production is not healthy before the train: ${badBefore.map((c) => `${c.name} ${c.state}`).join(', ')}`; return report; }

  // 2. preflight (with the revert-rate guard read above)
  const pf = await preflight(items, deps, { approvedBy, selfMerge: report.self_merge });
  report.preflight = pf.map((p) => ({ pr: p.pr, ok: p.ok, tier: p.tier, reasons: p.reasons }));
  for (const p of pf) if (!p.ok) report.skipped.push({ pr: p.pr, reason: `preflight: ${p.reasons.join('; ')}` });
  if (opts.dry) { report.outcome = 'dry_run'; return report; }
  report.started = true;

  // 3. merge, one at a time
  const mergedPrs = new Set<number>();
  for (const p of pf.filter((x) => x.ok)) {
    if (p.stackedOn !== null) {
      if (!mergedPrs.has(p.stackedOn)) { report.skipped.push({ pr: p.pr, reason: `its base #${p.stackedOn} did not merge` }); continue; }
      try { await deps.retargetToMain(p.pr); } catch (e) { report.skipped.push({ pr: p.pr, reason: `retarget to main failed: ${(e as Error).message}` }); continue; }
    }
    let fresh: PrInfo | null = null;
    for (let i = 0; i < MERGEABLE_TRIES; i++) {
      fresh = await deps.getPr(p.pr);
      if (fresh.mergeable !== null) break;
      await deps.sleep(3_000);
    }
    if (!fresh || !fresh.headSha.startsWith(p.sha.toLowerCase())) { report.skipped.push({ pr: p.pr, reason: 'head moved after preflight' }); continue; }
    if (fresh.mergeable !== true) { report.skipped.push({ pr: p.pr, reason: fresh.mergeable === false ? 'conflict after earlier merges' : 'GitHub never reported it mergeable' }); continue; }
    // trunk drift: if main changed a file this PR changes since the head's merge-base, the merge result was never
    // tested. Skip it: merge main into the branch, re-run verify, and re-check the verdict (patch-id).
    // main's tip as the checks below see it; the merge must land on THIS tip (see mainBefore), or the checks are stale
    const tipAtChecks = await deps.mainTip();
    // A rename counts under BOTH paths: main editing the OLD path is drift too (Codex on #3061).
    const prFiles = new Set((await deps.changedFiles(p.pr)).flatMap((f) => (typeof f === 'string' ? [f] : [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])])));
    // A drift read that fails is UNKNOWN: skip this PR (never treat it as "no drift"), and keep the train's report.
    let mainChanged: string[];
    try { mainChanged = await deps.mainFilesSince(fresh.headSha); } catch (e) { report.skipped.push({ pr: p.pr, reason: `trunk drift could not be read (unknown): ${(e as Error).message}` }); continue; }
    const drift = mainChanged.filter((f) => prFiles.has(f));
    if (drift.length) { report.skipped.push({ pr: p.pr, reason: `main changed ${drift.slice(0, 5).join(', ')}${drift.length > 5 ? ', …' : ''} since this head: merge main in and re-verify` }); continue; }
    // Self-merge: re-read the switch at the exact main SHA this merge lands on (never a cached copy). If it went off,
    // stop: every remaining PR needs Eric's approval. This is the last read before the merge request; GitHub cannot
    // recall a request once accepted, so switching self-merge off stops every LATER PR, never one already in flight.
    if (approvedBy === 'reviewer') {
      let now: SelfMergeState;
      try {
        const tipNow = await deps.mainTip();
        const sw = await deps.selfMergeSwitch(tipNow);
        // re-read the revert history with the switch: a revert that landed mid-train counts now, not next train
        const enabled = sw?.enabled && sw.enabled_at ? Date.parse(sw.enabled_at) : NaN;
        const freshMerges = await deps.recentMainMerges(new Date(Math.min(deps.now(), Number.isFinite(enabled) ? enabled : deps.now()) - REVERT_WINDOW_MS).toISOString());
        now = selfMergeState(sw, freshMerges, deps.now());
        if (!now.on) now = { ...now, reason: `${now.reason} (read at main ${tipNow.slice(0, 9)})` };
        else {
          const recNow = checkApproval(await deps.approvalRecord(p.pr), items.find((x) => x.pr === p.pr)!, fresh.headSha);
          if (recNow.length) { report.skipped.push({ pr: p.pr, reason: `approval record changed before merge: ${recNow.join('; ')}` }); continue; }
        }
      } catch (e) { now = { on: false, reason: `switch, revert history or approval unreadable: ${(e as Error).message}` }; }
      if (!now.on) {
        report.self_merge = now;
        for (const rest of pf.filter((x) => x.ok && !mergedPrs.has(x.pr) && !report.skipped.some((sk) => sk.pr === x.pr))) report.skipped.push({ pr: rest.pr, reason: `self-merge switched off before merge: ${now.reason}` });
        break;
      }
    }
    // Async merge: a PR whose base is another PR's branch would ALSO merge every open downstack PR, none of which
    // passed this train's gates. Only a PR based on main merges here (the train retargets stacked children first).
    if (fresh.baseRef !== 'main') { report.skipped.push({ pr: p.pr, reason: `base is ${fresh.baseRef}, not main: an async merge would also merge its downstack PRs` }); continue; }
    const mainBefore = await deps.mainTip();
    if (mainBefore !== tipAtChecks) { report.skipped.push({ pr: p.pr, reason: `main moved during this PR's checks (${tipAtChecks.slice(0, 9)} -> ${mainBefore.slice(0, 9)}); re-run to re-check drift and the switch on the new tip` }); continue; }
    const r = await deps.merge(p.pr, fresh.headSha);
    if (!r.ok && r.unknown) {
      // GitHub accepted the merge but its outcome is unknown: it may still land. STOP, exactly like a read-back miss.
      report.merged_unconfirmed.push({ pr: p.pr, merge_sha: '', reason: `merge outcome unknown: ${r.reason}` });
      report.skipped.push({ pr: p.pr, reason: 'merge outcome unknown; it may still land; STOPPED' });
      break;
    }
    if (!r.ok) { report.skipped.push({ pr: p.pr, reason: `merge refused: ${r.reason}` }); continue; }
    // read-back: a merge call can report success while only queueing. Trust only a PR that reads merged into main
    // with the same merge commit, and a main that contains it, before the next merge.
    let back: PrInfo; let mainNow: string;
    try { back = await deps.getPr(p.pr); mainNow = await deps.mainTip(); }
    catch (e) {
      report.merged_unconfirmed.push({ pr: p.pr, merge_sha: r.mergeSha, reason: `read-back failed: ${(e as Error).message}` });
      report.skipped.push({ pr: p.pr, reason: 'merge not confirmed on read-back; it may be on main; STOPPED' });
      break;
    }
    // The merged HEAD must be the pinned SHA too: a "200 already merged" after someone else pushed and merged a newer
    // head must never be credited to this train.
    // Exact parents: [main tip read just before the merge, the full pinned head]. Anything else means extra merges
    // landed with ours (downstack PRs after a retarget race) or concurrently: STOP, never credit.
    let parents: string[] | null = null;
    try { parents = await deps.commitParents(r.mergeSha); } catch { parents = null; } // null = unreadable, reported as such
    const parentsOk = !!parents && parents.length === 2 && parents[0] === mainBefore && parents[1] === fresh.headSha;
    let contained: boolean | null = null;
    try { contained = await deps.isAncestor(r.mergeSha, mainNow); } catch { contained = null; } // null = unknown
    if (!back.merged || back.baseRef !== 'main' || back.headSha !== fresh.headSha || !parentsOk || (back.mergeCommitSha ?? '') !== r.mergeSha || contained !== true) {
      // "contained in main" and "parents match" are SEPARATE facts: a merge can be on main with extra parents, or have
      // the right parents and not (yet) be contained.
      const parentsFact = parents === null ? 'unreadable' : parentsOk ? 'yes' : `no (got ${parents.map((x) => x.slice(0, 9)).join(', ') || 'none'}; expected ${mainBefore.slice(0, 9)}, ${fresh.headSha.slice(0, 9)})`;
      const containedFact = contained === null ? 'unknown (read failed)' : contained ? 'yes' : 'no';
      report.merged_unconfirmed.push({ pr: p.pr, merge_sha: r.mergeSha, reason: `read-back disagreed (merged=${back.merged}, base=${back.baseRef}, head=${back.headSha.slice(0, 9)} vs ${fresh.headSha.slice(0, 9)}, merge_commit=${(back.mergeCommitSha ?? 'none').slice(0, 9)} vs ${r.mergeSha.slice(0, 9)}; contained in main: ${containedFact}; parents match: ${parentsFact})` });
      report.skipped.push({ pr: p.pr, reason: 'merge not confirmed on read-back; it may be on main; STOPPED' });
      break;
    }
    report.merged.push({ pr: p.pr, sha: fresh.headSha, merge_sha: r.mergeSha });
    mergedPrs.add(p.pr);
    deps.log(`merged #${p.pr} → ${r.mergeSha.slice(0, 9)}`);
  }
  if (report.merged.length === 0) {
    if (report.merged_unconfirmed.length) { report.outcome = 'unverified'; report.aborted_reason = `a merge could not be confirmed on read-back (#${report.merged_unconfirmed.map((m) => m.pr).join(', #')}); check main by hand`; return report; }
    report.outcome = 'nothing_merged'; return report;
  }

  // 4. one production build that contains the last merge
  const last = report.merged[report.merged.length - 1]!.merge_sha;
  const deadline = deps.now() + STAMP_TIMEOUT_MS;
  for (;;) {
    const s = await deps.servingSha();
    report.live_stamp = s;
    if (s && (await deps.isAncestor(last, s))) break;
    if (deps.now() > deadline) {
      report.outcome = 'unverified';
      report.aborted_reason = `production did not serve a build containing ${last.slice(0, 9)} within 30 minutes (serving ${s ? s.slice(0, 9) : 'unknown'})`;
      return report;
    }
    await deps.sleep(STAMP_POLL_MS);
  }

  // 5. verify once
  const checks: CheckResult[] = await Promise.all(STANDARD_CHECKS.map((c) => runStandardCheck(c, deps)));
  for (const m of report.merged) {
    const body = pf.find((p) => p.pr === m.pr)?.info?.body ?? null;
    const parsed = parseProdChecks(body);
    for (const e of parsed.errors) checks.push({ name: `#${m.pr} prod-check parse`, pr: m.pr, state: 'fail', detail: e });
    for (const c of parsed.checks) checks.push(await runDeclaredCheck(c, m.pr, deps));
  }
  report.checks = checks;
  const failed = checks.filter((c) => c.state === 'fail');
  if (failed.length === 0) {
    report.outcome = checks.some((c) => c.state === 'unverified') || report.merged_unconfirmed.length ? 'unverified' : 'verified';
    if (report.merged_unconfirmed.length && !report.aborted_reason) report.aborted_reason = `a merge could not be confirmed on read-back (#${report.merged_unconfirmed.map((m) => m.pr).join(', #')})`;
    return report;
  }

  // 6. failure: stop, rank, prepare (never merge) reverts
  report.outcome = 'failed';
  report.revert_candidates = revertCandidates(report.merged.map((m) => m.pr), failed);
  const first = report.revert_candidates[0] ?? [];
  for (const pr of first) {
    const m = report.merged.find((x) => x.pr === pr)!;
    let revertPr: number | null = null;
    try { revertPr = await deps.prepareRevert(pr, m.merge_sha); } catch { revertPr = null; }
    report.revert_prs.push({ pr, revert_pr: revertPr });
  }
  return report;
}

/**
 * Ordered groups to try reverting. First the PRs whose OWN declared checks failed; if the failures are only in the
 * standard set (no owner), halve the train: the later half first (newest changes are the likeliest cause), then the
 * earlier half, then quarters.
 */
export function revertCandidates(mergedInOrder: number[], failed: CheckResult[]): number[][] {
  const owners = [...new Set(failed.map((f) => f.pr).filter((p): p is number => p !== null && mergedInOrder.includes(p)))];
  const groups: number[][] = [];
  if (owners.length) groups.push(owners);
  const halves = (xs: number[]): number[][] => {
    if (xs.length <= 1) return xs.length ? [xs] : [];
    const mid = Math.ceil(xs.length / 2);
    return [xs.slice(mid), xs.slice(0, mid)];
  };
  for (const h of halves(mergedInOrder)) if (!groups.some((g) => g.join() === h.join())) groups.push(h);
  return groups;
}

export function summary(r: TrainReport): string {
  const lines: string[] = [];
  if (r.outcome === 'dry_run') lines.push(`Dry run. ${r.preflight.filter((p) => p.ok).length} of ${r.preflight.length} PRs would ride the train.`);
  else if (r.outcome === 'aborted') lines.push(`Train did not start: ${r.aborted_reason}.`);
  else if (r.outcome === 'nothing_merged') lines.push('Nothing was merged.');
  // An unknown outcome is never folded into the count: "1 merged + 1 UNKNOWN (stopped)", never "Merged 0" (Codex on #3061).
  else if (r.merged_unconfirmed.length) lines.push(`${r.merged.length} merged${r.merged.length ? ` (${r.merged.map((m) => `#${m.pr}`).join(', ')})` : ''} + ${r.merged_unconfirmed.length} UNKNOWN (stopped): ${r.merged_unconfirmed.map((m) => `#${m.pr}`).join(', ')} may be on main.`);
  else lines.push(`Merged ${r.merged.length} PR${r.merged.length === 1 ? '' : 's'}: ${r.merged.map((m) => `#${m.pr}`).join(', ')}. Production serves ${r.live_stamp ? r.live_stamp.slice(0, 9) : 'unknown'}.`);
  if (r.outcome === 'verified') lines.push(`All ${r.checks.length} production checks passed.`);
  if (r.outcome === 'unverified') lines.push(r.aborted_reason ? `Not verified: ${r.aborted_reason}.` : `No check failed, but ${r.checks.filter((c) => c.state === 'unverified').length} could not be verified (Vercel firewall or network). Not a pass.`);
  if (r.outcome === 'failed') {
    const f = r.checks.filter((c) => c.state === 'fail');
    lines.push(`STOPPED: ${f.length} production check${f.length === 1 ? '' : 's'} failed: ${f.map((c) => `${c.pr ? `#${c.pr} ` : ''}${c.name} (${c.detail})`).join('; ')}.`);
    lines.push(`Revert candidates, in order: ${r.revert_candidates.map((g) => g.map((p) => `#${p}`).join('+')).join(' → ')}.`);
    const prepared = r.revert_prs.filter((x) => x.revert_pr).map((x) => `#${x.revert_pr} (reverts #${x.pr})`);
    lines.push(prepared.length ? `Draft revert PRs prepared, NOT merged: ${prepared.join(', ')}. A revert needs Eric's word.` : 'No revert PR could be prepared automatically.');
  }
  lines.push(r.revert_guard ? describeGuard(r.revert_guard) : 'Revert rate: unavailable (could not read main). Self-merge is off for this train.');
  lines.push(`Self-merge: ${r.self_merge?.on ? 'ON' : 'OFF'} (${r.self_merge?.reason ?? 'unknown'}).`);
  lines.push(`Approved by: ${r.approved_by === 'eric' ? 'Eric (LOW + MEDIUM may ride)' : 'independent reviewer, self-merge (LOW + MEDIUM)'}. Tiers: ${r.preflight.map((p) => `#${p.pr} ${p.tier ?? '?'}`).join(', ') || 'none'}.`);
  if (r.merged_unconfirmed.length) lines.push(`UNCONFIRMED (may be on main, check by hand): ${r.merged_unconfirmed.map((m) => `#${m.pr} ${m.merge_sha.slice(0, 9)}`).join(', ')}.`);
  if (r.skipped.length) lines.push(`Skipped: ${r.skipped.map((s) => `#${s.pr} (${s.reason})`).join('; ')}.`);
  return lines.join('\n');
}

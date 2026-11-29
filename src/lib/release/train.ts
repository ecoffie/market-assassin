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
 *   6. on fail   STOP, rank revert candidates (PRs whose own checks failed, then halves of the train), PREPARE draft
 *                revert PRs. Nothing is ever reverted, redeployed, promoted or rolled back here.
 */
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
  /** GitHub's merge_commit_sha once merged (for the read-back). */
  mergeCommitSha?: string | null;
}

export type CheckState = 'pass' | 'fail' | 'unverified';
export interface CheckResult { name: string; pr: number | null; state: CheckState; detail: string }

export interface TrainDeps {
  getPr(pr: number): Promise<PrInfo>;
  /** Conclusion of the `verify` check run on a commit. */
  verifyState(sha: string): Promise<'success' | 'failure' | 'pending' | 'missing'>;
  changedFiles(pr: number): Promise<string[]>;
  /** True when `ancestor` is reachable from `descendant` (or equal). */
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
  mainTip(): Promise<string>;
  /** The commit production serves (maps-account-build stamp on /opportunity-map), or null if unreadable. */
  servingSha(): Promise<string | null>;
  /** Merge with the pinned head SHA. Resolves the merge commit, or a refusal reason. */
  merge(pr: number, sha: string): Promise<{ ok: true; mergeSha: string } | { ok: false; reason: string }>;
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

// ── high-risk paths: these never ride a train ─────────────────────────────────────────────────────────────────────
export const HIGH_RISK_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'payments/pricing/credits', re: /(^|[\/_.-])(stripe|payments?|billing|checkout|pricing|credits?|entitlements?)([\/_.-]|$)|webhooks?\/stripe|^src\/lib\/mcp\/packages\.ts$/i },
  { label: 'auth/access control', re: /(^|[\/_.-])(auth|access|sessions?|two-factor|2fa|mfa|oauth|login|signin|grants?)([\/_.-]|$)|admin-identity\.ts$|^src\/proxy\.ts$|(^|\/)middleware\.ts$|^src\/app\/api\/admin\/|^src\/lib\/admin\//i },
  { label: 'database migrations', re: /^supabase\/migrations\/|^scripts\/migrate[^/]*$/i },
  { label: 'env/flags', re: /(^|\/)\.env(\.|$)|(^|\/)vercel\.json$|(^|\/)flags?\.ts$|feature-flags?/i },
  {
    label: 'release tooling/authority',
    re: /^(scripts\/release\/|src\/lib\/release\/|\.github\/(workflows|actions)\/|\.github\/CODEOWNERS$|\.githooks\/|scripts\/prepush[^/]*|scripts\/audit-claude-md\.mjs$|CLAUDE\.md$|docs\/agents\/(release-and-worktrees|release-trains|nightly-team)\.md$|docs\/agents\/self-merge\.json$|docs\/agents\/claude-md-anchor-manifest\.json$)/,
  },
];

export function highRiskHits(files: string[]): string[] {
  const hits = new Set<string>();
  for (const f of files) for (const p of HIGH_RISK_PATTERNS) if (p.re.test(f)) hits.add(`${p.label}: ${f}`);
  return [...hits];
}

/**
 * The `verify` conclusion for a commit from its check runs: the NEWEST run decides (an older success does not make a
 * later failure green). Newest = latest started_at, then highest id. Skipped/neutral runs are ignored.
 */
export function newestVerify(runs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null }>): 'success' | 'failure' | 'pending' | 'missing' {
  // a skipped or neutral run (a duplicate trigger, a path filter) is not a verdict: it never decides either way
  const v = runs.filter((r) => r.name === 'verify' && r.conclusion !== 'skipped' && r.conclusion !== 'neutral').sort((a, b) => (Date.parse(b.started_at ?? '') || 0) - (Date.parse(a.started_at ?? '') || 0) || b.id - a.id)[0];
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
export interface Preflight { pr: number; sha: string; ok: boolean; reasons: string[]; stackedOn: number | null; info: PrInfo | null }

export async function preflight(items: TrainItem[], deps: TrainDeps): Promise<Preflight[]> {
  const out: Preflight[] = [];
  const headRefs = new Map<string, TrainItem>();
  for (const it of items) {
    const reasons: string[] = [];
    let info: PrInfo | null = null;
    let stackedOn: number | null = null;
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
      const risky = highRiskHits(await deps.changedFiles(it.pr));
      if (risky.length) reasons.push(`high-risk paths (release one at a time): ${risky.join(', ')}`);
      headRefs.set(info.headRef, it);
    }
    out.push({ pr: it.pr, sha: it.sha, ok: reasons.length === 0, reasons, stackedOn, info });
  }
  return out;
}

// ── the train ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface TrainReport {
  started: boolean;
  dry: boolean;
  aborted_reason: string | null;
  preflight: Array<{ pr: number; ok: boolean; reasons: string[] }>;
  merged: Array<{ pr: number; sha: string; merge_sha: string }>;
  skipped: Array<{ pr: number; reason: string }>;
  live_stamp: string | null;
  checks: CheckResult[];
  outcome: 'dry_run' | 'aborted' | 'nothing_merged' | 'verified' | 'failed' | 'unverified';
  revert_candidates: number[][];
  revert_prs: Array<{ pr: number; revert_pr: number | null }>;
}

export const STAMP_TIMEOUT_MS = 30 * 60_000;
export const STAMP_POLL_MS = 30_000;
const MERGEABLE_TRIES = 5;

export async function runTrain(items: TrainItem[], deps: TrainDeps, opts: { dry: boolean }): Promise<TrainReport> {
  const report: TrainReport = { started: false, dry: opts.dry, aborted_reason: null, preflight: [], merged: [], skipped: [], live_stamp: null, checks: [], outcome: 'aborted', revert_candidates: [], revert_prs: [] };

  // 1. production settled on main, and healthy before we touch anything
  const [tip, stamp] = await Promise.all([deps.mainTip(), deps.servingSha()]);
  report.live_stamp = stamp;
  if (!stamp) { report.aborted_reason = 'production build stamp unreadable'; return report; }
  if (!tip.startsWith(stamp) && !stamp.startsWith(tip)) { report.aborted_reason = `production is not settled on main: serving ${stamp.slice(0, 9)}, main is ${tip.slice(0, 9)}`; return report; }
  const before = await Promise.all(STANDARD_CHECKS.map((c) => runStandardCheck(c, deps)));
  const badBefore = before.filter((c) => c.state !== 'pass');
  if (badBefore.length) { report.checks = before; report.aborted_reason = `production is not healthy before the train: ${badBefore.map((c) => `${c.name} ${c.state}`).join(', ')}`; return report; }

  // 2. preflight
  const pf = await preflight(items, deps);
  report.preflight = pf.map((p) => ({ pr: p.pr, ok: p.ok, reasons: p.reasons }));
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
    const r = await deps.merge(p.pr, fresh.headSha);
    if (!r.ok) { report.skipped.push({ pr: p.pr, reason: `merge refused: ${r.reason}` }); continue; }
    // read-back: a merge call can report success while only queueing. Trust only a PR that reads merged into main
    // with the same merge commit, and a main that contains it, before the next merge.
    const back = await deps.getPr(p.pr);
    const mainNow = await deps.mainTip();
    if (!back.merged || back.baseRef !== 'main' || (back.mergeCommitSha ?? '') !== r.mergeSha || !(await deps.isAncestor(r.mergeSha, mainNow))) {
      report.skipped.push({ pr: p.pr, reason: `merge not confirmed on read-back (merged=${back.merged}, base=${back.baseRef}, merge_commit=${(back.mergeCommitSha ?? 'none').slice(0, 9)} vs ${r.mergeSha.slice(0, 9)}, main contains it: no or unknown); STOPPED` });
      break;
    }
    report.merged.push({ pr: p.pr, sha: fresh.headSha, merge_sha: r.mergeSha });
    mergedPrs.add(p.pr);
    deps.log(`merged #${p.pr} → ${r.mergeSha.slice(0, 9)}`);
  }
  if (report.merged.length === 0) { report.outcome = 'nothing_merged'; return report; }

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
    report.outcome = checks.some((c) => c.state === 'unverified') ? 'unverified' : 'verified';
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
  if (r.skipped.length) lines.push(`Skipped: ${r.skipped.map((s) => `#${s.pr} (${s.reason})`).join('; ')}.`);
  return lines.join('\n');
}

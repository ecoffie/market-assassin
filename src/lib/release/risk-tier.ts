/**
 * Risk tiers for a PR, computed from its changed files (Eric via Agent 4 v3, 2026-11-29). The policy is in
 * docs/agents/release-trains.md:
 *   LOW, MEDIUM  may ride a release train run by the release controller on a recorded independent APPROVED at the
 *                exact head (docs/agents/self-merge.json enabled, no revert-guard trip since)
 *   HIGH         releases one at a time: a second reviewer plus Eric's explicit OK
 *
 * Rules (any HIGH file makes the PR HIGH; the PR is LOW only when EVERY file is LOW):
 *   HIGH   payments/pricing/credits/entitlements · auth and access control (incl. admin routes, cron auth, login,
 *          grants) · migrations · env/flags · release tooling and release-authority files · CI gates and their
 *          allowlists (scripts/audit-*, *gates*, *allowlist*, test setup, package.json) · bulk-write scripts (by name,
 *          or a script that adds --go / --apply)
 *   LOW    only Markdown docs (not release authority, not .github/, not docs/ops/) and added or changed colocated
 *          test files (not removed, not fixtures, setup or allowlists)
 *   MEDIUM everything else: product code, any script, non-Markdown docs (some are read by production)
 *
 * The classifier is a FLOOR: a reviewer may declare a higher tier and the higher wins.
 */

export type RiskTier = 'LOW' | 'MEDIUM' | 'HIGH';

export interface ChangedFile {
  filename: string;
  /** GitHub's file status: added, modified, removed, renamed, … */
  status?: string;
  /** The unified diff for this file, when GitHub returns one (it omits it for very large or binary files). */
  patch?: string;
  /** Lines GitHub counts as added. 0 with no patch is a pure rename, a mode change or an empty file, not a file whose patch was omitted. */
  additions?: number;
  /** For a rename: the path the file had before (GitHub's previous_filename). Drift compares both paths. */
  previous_filename?: string;
}

export interface RiskResult { tier: RiskTier; reasons: string[]; files: Array<{ filename: string; tier: RiskTier; reason: string }> }

export const HIGH_RISK_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'payments/pricing/credits', re: /(^|[\/_.-])(stripe|payments?|billing|checkout|pricing|credits?|entitlements?)([\/_.-]|$)|webhooks?\/stripe|^src\/lib\/mcp\/packages\.ts$/i },
  { label: 'auth/access control', re: /(^|[\/_.-])(auth|access|sessions?|two-factor|2fa|mfa|oauth|login|signin|grants?)([\/_.-]|$)|admin-identity\.ts$|^src\/proxy\.ts$|(^|\/)middleware\.ts$|^src\/app\/api\/admin\/|^src\/app\/admin\/|^src\/lib\/admin\//i },
  { label: 'database migrations', re: /^supabase\/migrations\/|^scripts\/migrate[^/]*$/i },
  { label: 'env/flags', re: /(^|\/)\.env(\.|$)|(^|\/)vercel\.json$|(^|\/)flags?\.ts$|feature-flags?/i },
  {
    label: 'CI gates/allowlists',
    re: /^scripts\/(audit-[^/]*|[^/]*gates?[^/]*)\.[cm]?[jt]s$|(^|\/)[^/]*allowlist[^/]*$|^src\/test\/[^/]*\.setup\.[cm]?[jt]s$|^vitest\.config\.[cm]?[jt]s$|^package\.json$/i,
  },
  { label: 'bulk-write scripts', re: /^scripts\/(.*\/)?[^/]*(backfill|re-?encrypt|rotate|bulk|purge|seed|import|repair|drain)[^/]*\.[cm]?[jt]s$/i },
  { label: 'agent instructions', re: /(^|\/)AGENTS\.md$|^\.(claude|cursor)\// },
  {
    label: 'release tooling/authority',
    re: /^(scripts\/release\/|src\/lib\/release\/|\.github\/(workflows|actions)\/|\.github\/CODEOWNERS$|\.githooks\/|scripts\/pre-?push[^/]*|scripts\/audit-claude-md\.mjs$|CLAUDE\.md$|docs\/agents\/(release-and-worktrees|release-trains|nightly-team)\.md$|docs\/agents\/self-merge\.json$|docs\/agents\/claude-md-anchor-manifest\.json$)/,
  },
];

/** Text in a script that means it can write to production (or send, merge, deploy). */
export const WRITE_MARKERS: RegExp[] = [
  /--go\b/, /--apply\b/, /--write\b/, /--commit\b/,
  /\.(insert|update|upsert|delete)\s*\(/, /\.rpc\s*\(/,
  /method:\s*['"](POST|PUT|PATCH|DELETE)['"]/i, /['"]-X['"],\s*['"](POST|PUT|PATCH|DELETE)['"]/i,
  /\bsendEmail\s*\(/, /\bsendOpsAlert\s*\(/,
  /\b(execFileSync|execSync|spawnSync|spawn|exec)\s*\(\s*['"`](gh|vercel|git|psql|supabase)\b/,
];

const LOW_DOC = /\.md$/i;
const NOT_LOW_DOC = /^(\.github\/|docs\/ops\/)/;
const COLOCATED_TEST = /\.(unit\.)?(test|spec)\.[cm]?[jt]sx?$/;
const NOT_PLAIN_TEST = /(^|\/)(__fixtures__|fixtures|src\/test)\/|\.setup\.[cm]?[jt]s$|allowlist/i;
const SCRIPT = /^scripts\/.*\.[cm]?[jt]s$/i;
/** A script-level write switch: a HIGH reason even before we look for LOW. */
const WRITE_SWITCH = /(['"`])--(go|apply)\1|argv\.includes\(\s*['"`]--(go|apply)['"`]\s*\)/;

/** Only the lines a patch ADDS (or, for a new file, the whole file). Removed lines are not in the result. */
function addedText(patch: string | undefined): string {
  if (!patch) return '';
  return patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');
}

export function classifyFile(f: ChangedFile | string): { filename: string; tier: RiskTier; reason: string } {
  const file: ChangedFile = typeof f === 'string' ? { filename: f } : f;
  const name = file.filename;
  for (const p of HIGH_RISK_PATTERNS) if (p.re.test(name)) return { filename: name, tier: 'HIGH', reason: `${p.label}: ${name}` };
  const added = addedText(file.patch);
  if (SCRIPT.test(name) && WRITE_SWITCH.test(added)) return { filename: name, tier: 'HIGH', reason: `production write switch (--go/--apply): ${name}` };
  if (COLOCATED_TEST.test(name) && !NOT_PLAIN_TEST.test(name) && file.status !== 'removed') return { filename: name, tier: 'LOW', reason: `test: ${name}` };
  if (LOW_DOC.test(name) && !NOT_LOW_DOC.test(name)) return { filename: name, tier: 'LOW', reason: `docs: ${name}` };
  if (SCRIPT.test(name)) {
    const hit = WRITE_MARKERS.find((re) => re.test(added));
    return { filename: name, tier: 'MEDIUM', reason: hit ? `script with a write path (${hit.source}): ${name}` : `script: ${name}` };
  }
  return { filename: name, tier: 'MEDIUM', reason: `product code: ${name}` };
}

export function classifyRisk(files: Array<ChangedFile | string>): RiskResult {
  const per = files.map(classifyFile);
  if (per.length === 0) return { tier: 'MEDIUM', reasons: ['no changed files reported'], files: [] };
  const tier: RiskTier = per.some((x) => x.tier === 'HIGH') ? 'HIGH' : per.every((x) => x.tier === 'LOW') ? 'LOW' : 'MEDIUM';
  const reasons = per.filter((x) => x.tier === tier).map((x) => x.reason);
  return { tier, reasons, files: per };
}

/** Back-compat for the train's preflight: the HIGH reasons only. */
export function highRiskHits(files: Array<ChangedFile | string>): string[] {
  return [...new Set(files.map(classifyFile).filter((x) => x.tier === 'HIGH').map((x) => x.reason))];
}

// ── revert-rate guard ─────────────────────────────────────────────────────────────────────────────────────────────

export interface MainMerge { sha: string; message: string; date: string }

export interface RevertGuard {
  window_days: number;
  merged: number;
  reverts: number;
  revert_shas: string[];
  /** reverts / merged, or null when nothing merged in the window. */
  rate: number | null;
  tripped: boolean;
  reason: string | null;
}

export const REVERT_WINDOW_DAYS = 7;
export const REVERT_RATE_LIMIT = 0.01;
export const REVERT_COUNT_LIMIT = 2;

/**
 * A merge commit is a revert when its title, or the PR title GitHub puts in the body, starts with "Revert", or when
 * the merged branch is a revert branch (GitHub's `revert-NNNN-…` or the train's `revert/pr-…`).
 */
export function isRevertMerge(message: string): boolean {
  const lines = message.split('\n').map((l) => l.trim());
  const title = lines[0] ?? '';
  if (/^revert\b/i.test(title)) return true;
  if (/^Merge pull request #\d+ from \S+\/(revert-\d+|revert\/)/i.test(title)) return true;
  const prTitle = lines.slice(1).find((l) => l.length > 0) ?? '';
  return /^Merge pull request #\d+/i.test(title) && /^revert\b/i.test(prTitle);
}

/** A first-parent commit is a PR landing when it is a GitHub merge commit or a squash merge whose title ends "(#N)". */
export function isPrLanding(message: string): boolean {
  const title = message.split('\n')[0]!.trim();
  return /^Merge pull request #\d+/i.test(title) || /\(#\d+\)\s*$/.test(title);
}

/**
 * `merges` = FIRST-PARENT commits on main, so commits inside a PR branch (a `git revert` on a revert branch, say) are
 * never counted. Merged PRs = PR landings (merge commits and "(#N)" squash commits); reverts = PR landings or direct
 * commits that are reverts, including a squash revert with one parent. All PRs count, not only agent PRs: a human revert
 * is just as much a signal, and the stricter count is the safer default.
 */
export function revertGuard(merges: MainMerge[], nowMs: number, windowDays = REVERT_WINDOW_DAYS): RevertGuard {
  const since = nowMs - windowDays * 86_400_000;
  const inWindow = merges.filter((m) => { const t = Date.parse(m.date); return t >= since && t <= nowMs; });
  const prMerges = inWindow.filter((m) => isPrLanding(m.message));
  const reverts = inWindow.filter((m) => isRevertMerge(m.message));
  const merged = prMerges.length;
  const rate = merged > 0 ? reverts.length / merged : null;
  const overCount = reverts.length >= REVERT_COUNT_LIMIT;
  const overRate = rate !== null && rate > REVERT_RATE_LIMIT;
  const tripped = overCount || overRate;
  const reason = !tripped ? null
    : overCount ? `${reverts.length} reverts on main in ${windowDays} days (the guard trips at ${REVERT_COUNT_LIMIT})`
      : `revert rate ${(rate! * 100).toFixed(1)}% over ${windowDays} days (limit ${REVERT_RATE_LIMIT * 100}%)`;
  return { window_days: windowDays, merged, reverts: reverts.length, revert_shas: reverts.map((r) => r.sha), rate, tripped, reason };
}

export function describeGuard(g: RevertGuard): string {
  const rate = g.rate === null ? 'n/a' : `${(g.rate * 100).toFixed(1)}%`;
  return `Revert rate (${g.window_days} days): ${g.reverts} revert${g.reverts === 1 ? '' : 's'} / ${g.merged} merged PRs = ${rate}${g.tripped ? ` — GUARD TRIPPED: ${g.reason}. Self-merge is off until Eric re-enables it; every PR needs Eric's approval.` : '.'}`;
}

// ── the self-merge switch ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * `docs/agents/self-merge.json` on main. Changing it is a HIGH (release-authority) PR, so only Eric turns self-merge
 * on. It is a file, not a repo variable, because agent sessions cannot read Actions variables, and a switch an agent
 * cannot read must fail closed for everyone.
 */
export interface SelfMergeSwitch { enabled: boolean; enabled_at: string | null; enabled_by?: string | null }

export interface SelfMergeState { on: boolean; reason: string }

/**
 * Self-merge is on only when the switch is enabled AND the revert guard has not tripped at any moment since
 * `enabled_at`. Checking every revert since then (not just the current 7-day window) makes a trip STICKY: it stays off
 * after the window rolls past, until Eric re-enables it with a newer `enabled_at`.
 * `merges` must cover from `enabled_at` minus the window.
 */
export function selfMergeState(sw: SelfMergeSwitch | null, merges: MainMerge[] | null, nowMs: number): SelfMergeState {
  if (!sw) return { on: false, reason: 'switch file docs/agents/self-merge.json missing or unreadable on main' };
  if (!sw.enabled || !sw.enabled_at) return { on: false, reason: 'not enabled (docs/agents/self-merge.json)' };
  const since = Date.parse(sw.enabled_at);
  if (!Number.isFinite(since)) return { on: false, reason: `enabled_at is not a date: ${sw.enabled_at}` };
  if (since > nowMs) return { on: false, reason: `enabled_at ${sw.enabled_at} is in the future` };
  if (!merges) return { on: false, reason: 'revert history unreadable' };
  const moments = [nowMs, ...merges.filter((m) => isRevertMerge(m.message) && Date.parse(m.date) >= since).map((m) => Date.parse(m.date))];
  for (const t of moments.sort((a, b) => a - b)) {
    const g = revertGuard(merges, t);
    if (g.tripped) return { on: false, reason: `revert guard tripped ${new Date(t).toISOString().slice(0, 10)} (${g.reason}) since self-merge was enabled ${sw.enabled_at.slice(0, 10)}; off until Eric re-enables it` };
  }
  return { on: true, reason: `enabled ${sw.enabled_at.slice(0, 10)}${sw.enabled_by ? ` by ${sw.enabled_by}` : ''}; guard has not tripped since` };
}

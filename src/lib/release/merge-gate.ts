/**
 * Whether the `merge-gate` check may pass on one head SHA. Deterministic: no model calls.
 * A new push is a new SHA, so every input here is stale the moment the head moves.
 */

import { classifyMerge, type MergeTier } from './merge-tier';
import type { ChangedFile } from './risk-tier';

export const MERGE_GATE_CHECK = 'merge-gate';
export const OWNER_APPROVAL_CHECK = 'orbital/owner-approval';
/** GitHub Actions' own app. A check it creates is never owner approval, whatever the name is. */
export const GITHUB_ACTIONS_SLUG = 'github-actions';
export const GITHUB_ACTIONS_APP_ID = 15368;

export type CheckConclusion = 'success' | 'failure' | 'pending' | 'missing';

export interface OwnerCheck {
  name: string;
  /** The SHA the check run was created on. */
  sha: string;
  conclusion: string | null;
  status: string;
  appId: number | string | null;
  appSlug: string | null;
}

/** Codex cloud posts COMMENTED reviews as this bot. It cannot submit APPROVED. */
export const DEFAULT_CODEX_LOGIN = 'chatgpt-codex-connector[bot]';

export interface PullReview {
  login: string;
  state: string;
  /** The commit a review was submitted on. Null for a pull-request conversation comment. */
  commitId: string | null;
  /** When the bot created the review or comment. Ordering uses this, never an edit time. */
  submittedAt: string;
  body?: string | null;
  /** GitHub user.type. Codex counts only when this is Bot. */
  userType?: string | null;
  /** performed_via_github_app.slug, when GitHub sent it. */
  appSlug?: string | null;
  /** Set when the body was edited. An edit counts only if the editor is the Codex bot. */
  lastEditedAt?: string | null;
  editorLogin?: string | null;
  editorType?: string | null;
  /** A review body whose edit history could not be read. It does not count. */
  editUnchecked?: boolean;
  /**
   * GraphQL reviewThreads.isResolved for an inline comment.
   * true: a P0/P1 in this thread does not block. false: it does.
   * null: GraphQL could not say, so a P0/P1 still blocks.
   */
  threadResolved?: boolean | null;
}

export interface MergeGateInput {
  files: Array<ChangedFile | string>;
  labels?: string[];
  headSha: string;
  verify: CheckConclusion;
  /** Newest `orbital/owner-approval` check the caller found, or null. */
  owner: OwnerCheck | null;
  /** Configured GitHub App. At least one of id or slug must be set before a HIGH check can pass. */
  appId?: string | null;
  appSlug?: string | null;
  reviews?: PullReview[];
  /** Only chatgpt-codex-connector[bot] is accepted. Empty means that bot. Any other value is refused. */
  codexLogin?: string | null;
}

export interface MergeGateResult {
  pass: boolean;
  tier: MergeTier;
  summary: string;
}

export function isActionsApp(app: { id?: number | null; slug?: string | null } | null | undefined): boolean {
  return app?.slug === GITHUB_ACTIONS_SLUG || String(app?.id ?? '') === String(GITHUB_ACTIONS_APP_ID);
}

/** `verify` counts only when GitHub Actions (app 15368) created it. */
export function actionsCheckRuns<T extends { app?: { id?: number | null; slug?: string | null } | null }>(runs: T[]): T[] {
  return runs.filter((r) => isActionsApp(r.app));
}

/** `merge-gate` counts only when the configured GitHub App created it. Actions never matches. */
export function appCheckRuns<T extends { app?: { id?: number | null; slug?: string | null } | null }>(runs: T[], expected: { appId?: string | null; appSlug?: string | null }): T[] {
  return runs.filter((r) => appMatches({ appId: r.app?.id ?? null, appSlug: r.app?.slug ?? null }, expected));
}

export function appMatches(check: { appId: number | string | null; appSlug: string | null }, expected: { appId?: string | null; appSlug?: string | null }): boolean {
  if (check.appSlug === GITHUB_ACTIONS_SLUG || String(check.appId ?? '') === String(GITHUB_ACTIONS_APP_ID)) return false;
  const idSet = !!expected.appId;
  const slugSet = !!expected.appSlug;
  if (!idSet && !slugSet) return false;
  if (idSet && String(check.appId ?? '') !== String(expected.appId)) return false;
  if (slugSet && (check.appSlug ?? '') !== expected.appSlug) return false;
  return true;
}

/**
 * A changes-requested review on this exact SHA that the same person has not later approved on this SHA.
 * A review on an older SHA does not count: the push already dismissed it.
 */
export function unresolvedChangesRequested(reviews: PullReview[], headSha: string): string | null {
  const onHead = reviews.filter((r) => r.commitId === headSha && (r.state === 'CHANGES_REQUESTED' || r.state === 'APPROVED' || r.state === 'DISMISSED'));
  const latest = new Map<string, PullReview>();
  for (const r of [...onHead].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))) latest.set(r.login.toLowerCase(), r);
  const blocking = [...latest.values()].filter((r) => r.state === 'CHANGES_REQUESTED');
  if (!blocking.length) return null;
  return `changes requested by ${blocking.map((r) => r.login).join(', ')} on ${headSha.slice(0, 9)}`;
}

/** Only the Codex connector bot. Any other login, including a repo-variable override, is refused. */
export function codexLoginOf(login: string | null | undefined): string | null {
  const who = (login ?? '').trim();
  if (!who || who === DEFAULT_CODEX_LOGIN) return DEFAULT_CODEX_LOGIN;
  return null;
}

function codexAppSlug(login: string): string {
  return login.endsWith('[bot]') ? login.slice(0, -'[bot]'.length) : login;
}

/** Last verdict line in the body that names this full SHA, if any. */
export function codexVerdictOn(body: string, headSha: string): 'PASS' | 'PASS WITH NITS' | 'FAIL' | null {
  const verdictLine = /^[ \t]*Codex verdict:[ \t]+(PASS WITH NITS|PASS|FAIL)[ \t]+([0-9a-fA-F]{40})[ \t]*$/gim;
  let found: 'PASS' | 'PASS WITH NITS' | 'FAIL' | null = null;
  for (const match of body.matchAll(verdictLine)) {
    if (match[2]!.toLowerCase() === headSha.toLowerCase()) found = match[1]!.toUpperCase() as 'PASS' | 'PASS WITH NITS' | 'FAIL';
  }
  return found;
}

/** A P0 or P1 badge. Body wording such as "resolved" does not clear it. */
function hasBlockingPriority(body: string): boolean {
  return /\bP[01]\b/.test(body);
}

export type NativeCodexVerdict = 'PASS' | 'PASS WITH NITS' | 'FAIL' | null;

/**
 * Codex's own summary comment. Absent when this is not that comment.
 * null when it is that comment but it is not a completed verdict for this head
 * (still running, or a different SHA). 'invalid' when the JSON is missing,
 * unparsable, or missing a required field: that is not a PASS.
 */
const CODEX_STATE_MARKER = '<!-- codex-review-state:v1 ';

export function nativeCodexVerdict(body: string, headSha: string): NativeCodexVerdict | 'invalid' {
  if (!body.includes('<!-- codex-pull-request-review-summary -->')) return null;
  const marks: number[] = [];
  for (let from = 0; from < body.length;) {
    const at = body.indexOf(CODEX_STATE_MARKER, from);
    if (at < 0) break;
    marks.push(at);
    from = at + CODEX_STATE_MARKER.length;
  }
  if (marks.length !== 1) return 'invalid';
  const start = marks[0]! + CODEX_STATE_MARKER.length;
  if (body[start] !== '{') return 'invalid';
  let depth = 0;
  let end = -1;
  for (let i = start; i < body.length; i++) {
    if (body[i] === '{') depth++;
    else if (body[i] === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0 || !body.slice(end + 1, end + 12).includes('-->')) return 'invalid';
  let parsed: unknown;
  try { parsed = JSON.parse(body.slice(start, end + 1)); } catch { return 'invalid'; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'invalid';
  const code = (parsed as { code_review?: unknown }).code_review;
  if (!code || typeof code !== 'object' || Array.isArray(code)) return 'invalid';
  const rec = code as Record<string, unknown>;
  if (!('status' in rec) || !('commit_sha' in rec) || !('has_unresolved_findings' in rec) || !('has_any_findings' in rec)) return 'invalid';
  if (typeof rec.status !== 'string') return 'invalid';
  if (rec.status !== 'completed') return null;
  if (typeof rec.commit_sha !== 'string' || !/^[0-9a-fA-F]{40}$/.test(rec.commit_sha)) return 'invalid';
  if (rec.commit_sha.toLowerCase() !== headSha.toLowerCase()) return null;
  if (typeof rec.has_unresolved_findings !== 'boolean' || typeof rec.has_any_findings !== 'boolean') return 'invalid';
  if (rec.has_unresolved_findings) return 'FAIL';
  return rec.has_any_findings ? 'PASS WITH NITS' : 'PASS';
}

/**
 * An unedited bot body is the original. A write-access user can edit the bot's
 * comment and the author stays the bot, so an edit counts only when the editor
 * is the bot itself. A missing editor on an edited body is not the bot.
 */
export function codexEditTrusted(review: PullReview, login: string | null | undefined): boolean {
  if (review.editUnchecked) return false;
  if (!review.lastEditedAt) return true;
  const who = codexLoginOf(login);
  if (!who) return false;
  const editor = review.editorLogin ?? '';
  const sameBot = editor === who || (!editor.endsWith('[bot]') && `${editor}[bot]` === who);
  return review.editorType === 'Bot' && sameBot && editor.toLowerCase() !== 'ecoffie';
}

/**
 * Created time, not the edit time. updated_at after created_at means the body was edited
 * when GraphQL did not already say. Equal instants are unedited.
 */
export function codexTimestamps(created: string | null | undefined, updated: string | null | undefined): { submittedAt: string; lastEditedAt: string | null } {
  const submittedAt = created || updated || '';
  if (!created || !updated || !Number.isFinite(Date.parse(created)) || !Number.isFinite(Date.parse(updated)) || Date.parse(created) === Date.parse(updated)) {
    return { submittedAt, lastEditedAt: null };
  }
  return { submittedAt: created, lastEditedAt: updated };
}

/**
 * Codex counts only as chatgpt-codex-connector[bot]. A verdict line or the native
 * summary comment (`codex-review-state:v1`) can pass. Any unresolved bot P0/P1
 * on this head cancels a PASS, including one posted before the verdict.
 */
export function isCodexActor(review: PullReview, login: string | null | undefined): boolean {
  const who = codexLoginOf(login);
  if (!who) return false;
  if (review.login.toLowerCase() === 'ecoffie') return false;
  if (review.login !== who) return false;
  if (review.userType !== 'Bot') return false;
  if (review.appSlug && review.appSlug !== codexAppSlug(who)) return false;
  return true;
}

function signalVerdict(body: string, headSha: string): NativeCodexVerdict {
  const native = nativeCodexVerdict(body, headSha);
  if (native === 'invalid') return null;
  const line = codexVerdictOn(body, headSha);
  if (native === 'FAIL' || line === 'FAIL') return 'FAIL';
  if (native === 'PASS WITH NITS' || line === 'PASS WITH NITS') return 'PASS WITH NITS';
  if (native === 'PASS' || line === 'PASS') return 'PASS';
  return null;
}

export function codexApproved(reviews: PullReview[], login: string | null | undefined, headSha: string): { ok: boolean; reason: string } {
  const who = codexLoginOf(login);
  if (!who) return { ok: false, reason: 'Codex reviewer must be chatgpt-codex-connector[bot]' };
  const onHead = reviews.filter((r) => {
    if (!isCodexActor(r, who)) return false;
    if (r.commitId && r.commitId.toLowerCase() !== headSha.toLowerCase()) return false;
    return true;
  }).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.login.localeCompare(b.login));
  const trusted = onHead.filter((r) => codexEditTrusted(r, who));
  const verdicts = trusted.flatMap((r) => {
    const verdict = signalVerdict(r.body ?? '', headSha);
    return verdict ? [{ at: r.submittedAt, verdict }] : [];
  });
  const latest = verdicts.at(-1);
  if (!latest) return { ok: false, reason: `no ${who} verdict on ${headSha.slice(0, 9)}` };
  if (latest.verdict === 'FAIL') return { ok: false, reason: `${who} verdict on ${headSha.slice(0, 9)} is FAIL` };
  const untrusted = onHead.filter((r) => !codexEditTrusted(r, who));
  if (untrusted.some((r) => r.commitId !== null && r.threadResolved !== true)) return { ok: false, reason: `${who} has an unresolved untrusted item on ${headSha.slice(0, 9)}` };
  if (untrusted.some((r) => r.submittedAt >= latest.at || (r.lastEditedAt && r.lastEditedAt >= latest.at))) return { ok: false, reason: `${who} has untrusted evidence after the PASS on ${headSha.slice(0, 9)}` };
  if (onHead.some((r) => r.threadResolved !== true && hasBlockingPriority(r.body ?? ''))) return { ok: false, reason: `${who} has an unresolved P0 or P1 on ${headSha.slice(0, 9)}` };
  if (latest.verdict !== 'PASS' && latest.verdict !== 'PASS WITH NITS') return { ok: false, reason: `no ${who} verdict on ${headSha.slice(0, 9)}` };
  return { ok: true, reason: `${who} verdict ${latest.verdict} on ${headSha.slice(0, 9)}` };
}

export function ownerApprovalOk(owner: OwnerCheck | null, headSha: string, expected: { appId?: string | null; appSlug?: string | null }): { ok: boolean; reason: string } {
  if (!expected.appId && !expected.appSlug) return { ok: false, reason: 'GH_APP_ID / GH_APP_SLUG is not set, so the owner-approval app cannot be checked' };
  if (!owner) return { ok: false, reason: `no ${OWNER_APPROVAL_CHECK} check on ${headSha.slice(0, 9)}` };
  if (owner.name !== OWNER_APPROVAL_CHECK) return { ok: false, reason: `check name is ${owner.name}` };
  if (owner.sha !== headSha) return { ok: false, reason: `owner approval is for ${owner.sha.slice(0, 9)}, not ${headSha.slice(0, 9)}` };
  if (!appMatches(owner, expected)) return { ok: false, reason: `owner approval was created by app ${owner.appSlug ?? owner.appId ?? 'unknown'}, not the configured GitHub App` };
  if (owner.status !== 'completed' || owner.conclusion !== 'success') return { ok: false, reason: `owner approval is ${owner.status}/${owner.conclusion ?? 'none'}` };
  return { ok: true, reason: `owner approval by the GitHub App on ${headSha.slice(0, 9)}` };
}

export type OwnerApprovalState = 'approved' | 'declined' | 'none' | 'unknown';

/** What Orbital may show. A check from any other app is `unknown`, never `approved`. */
export function displayOwnerApproval(runs: Array<OwnerCheck & { startedAt?: string | null; id?: number }>, expected: { appId?: string | null; appSlug?: string | null }): OwnerApprovalState {
  if (!expected.appId && !expected.appSlug) return 'unknown';
  const mine = runs.filter((r) => r.name === OWNER_APPROVAL_CHECK);
  const newest = [...mine].sort((a, b) => (Date.parse(b.startedAt ?? '') || 0) - (Date.parse(a.startedAt ?? '') || 0) || (b.id ?? 0) - (a.id ?? 0))[0];
  if (!newest) return 'none';
  if (!appMatches(newest, expected)) return 'unknown';
  if (newest.status !== 'completed') return 'unknown';
  if (newest.conclusion === 'success') return 'approved';
  if (newest.conclusion === 'failure') return 'declined';
  return 'none';
}

export function evaluateMergeGate(input: MergeGateInput): MergeGateResult {
  const merge = classifyMerge(input.files, input.labels ?? []);
  const problems: string[] = [];
  if (input.verify !== 'success') problems.push(`verify is ${input.verify}`);
  const changes = unresolvedChangesRequested(input.reviews ?? [], input.headSha);
  if (changes) problems.push(changes);
  if (merge.needsOwner) {
    const owner = ownerApprovalOk(input.owner, input.headSha, { appId: input.appId, appSlug: input.appSlug });
    if (!owner.ok) problems.push(owner.reason);
  }
  if (merge.needsCodex) {
    const codex = codexApproved(input.reviews ?? [], input.codexLogin, input.headSha);
    if (!codex.ok) problems.push(codex.reason);
  }
  const tierNote = `${merge.tier}${merge.ericOnly && merge.tier === 'HIGH' ? ' (also eric-only)' : ''}`;
  const summary = problems.length
    ? `${tierNote}: ${problems.join('; ')}`
    : `${tierNote}: verify green${merge.needsOwner ? '; owner approval on this head' : ''}${merge.needsCodex ? '; Codex verdict PASS on this head' : ''}`;
  return { pass: problems.length === 0, tier: merge.tier, summary };
}

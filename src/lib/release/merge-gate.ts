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
  /** Repo variable CODEX_REVIEWER_LOGIN. Empty uses DEFAULT_CODEX_LOGIN. */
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

export function codexLoginOf(login: string | null | undefined): string {
  const who = (login ?? '').trim();
  return who || DEFAULT_CODEX_LOGIN;
}

function codexAppSlug(login: string): string {
  return login.endsWith('[bot]') ? login.slice(0, -'[bot]'.length) : login;
}

/** Last verdict line in the body that names this full SHA, if any. */
export function codexVerdictOn(body: string, headSha: string): 'PASS' | 'PASS WITH NITS' | 'FAIL' | null {
  const verdictLine = /^[ \t]*Codex verdict:[ \t]+(PASS WITH NITS|PASS|FAIL)[ \t]+([0-9a-fA-F]{40})[ \t]*$/gim;
  let found: 'PASS' | 'PASS WITH NITS' | 'FAIL' | null = null;
  for (const match of body.matchAll(verdictLine)) {
    if (match[2]!.toLowerCase() === headSha.toLowerCase()) found = match[1] as 'PASS' | 'PASS WITH NITS' | 'FAIL';
  }
  return found;
}

function unresolvedBlockingFinding(body: string): boolean {
  return body.split(/\r?\n/).some((line) => /\bP[01]\b/.test(line) && !/\bresolved\b/i.test(line));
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
 * Codex counts only as a Bot whose login is exactly CODEX_REVIEWER_LOGIN (default
 * chatgpt-codex-connector[bot]), never ecoffie, and only with a clean verdict line
 * for this head. A review's commit_id must be this head when it has one. A later
 * FAIL, a later P0 or P1, or an unresolved P0/P1 line invalidates an earlier PASS.
 * APPROVED is not how this bot reviews.
 */
export function isCodexActor(review: PullReview, login: string | null | undefined): boolean {
  const who = codexLoginOf(login);
  if (who.toLowerCase() === 'ecoffie') return false;
  if (review.login.toLowerCase() === 'ecoffie') return false;
  if (review.login !== who) return false;
  if (review.userType !== 'Bot') return false;
  if (review.appSlug && review.appSlug !== codexAppSlug(who)) return false;
  return true;
}

export function codexApproved(reviews: PullReview[], login: string | null | undefined, headSha: string): { ok: boolean; reason: string } {
  const who = codexLoginOf(login);
  if (who.toLowerCase() === 'ecoffie') return { ok: false, reason: 'CODEX_REVIEWER_LOGIN cannot be ecoffie' };
  const onHead = reviews.filter((r) => {
    if (!isCodexActor(r, who) || !codexEditTrusted(r, who)) return false;
    if (r.commitId && r.commitId.toLowerCase() !== headSha.toLowerCase()) return false;
    return true;
  }).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.login.localeCompare(b.login));
  const verdicts = onHead.filter((r) => codexVerdictOn(r.body ?? '', headSha));
  const latest = verdicts.at(-1);
  if (!latest) return { ok: false, reason: `no ${who} verdict on ${headSha.slice(0, 9)}` };
  const verdict = codexVerdictOn(latest.body ?? '', headSha);
  if (verdict === 'FAIL') return { ok: false, reason: `${who} verdict on ${headSha.slice(0, 9)} is FAIL` };
  if (unresolvedBlockingFinding(latest.body ?? '')) return { ok: false, reason: `${who} verdict on ${headSha.slice(0, 9)} has an unresolved P0 or P1` };
  const laterFinding = onHead.some((r) => r !== latest && r.submittedAt > latest.submittedAt && unresolvedBlockingFinding(r.body ?? ''));
  if (laterFinding) return { ok: false, reason: `${who} posted a later unresolved P0 or P1 on ${headSha.slice(0, 9)}` };
  if (verdict !== 'PASS' && verdict !== 'PASS WITH NITS') return { ok: false, reason: `no ${who} verdict on ${headSha.slice(0, 9)}` };
  return { ok: true, reason: `${who} verdict ${verdict} on ${headSha.slice(0, 9)}` };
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

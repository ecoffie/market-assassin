/**
 * Whether the `merge-gate` check may pass on one head SHA. Deterministic: no model calls.
 * A new push is a new SHA, so every input here is stale the moment the head moves.
 *
 * Rules (Eric, 2026-12-14; docs/agents/release-trains.md "The merge-gate check"):
 *   - every tier: `verify` green on the head and no unresolved CHANGES_REQUESTED;
 *   - HIGH also needs two exact-head PASS verdicts from different model families (see `crossFamilyApproval`);
 *   - Eric's approval is his "merge N" in the Release Bay chat, outside GitHub. This gate does not read, and no
 *     longer requires, an `orbital/owner-approval` check, for HIGH or for ERIC_ONLY.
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
  /** When the bot created the review or comment. Ordering uses this; only an edited (so blocking) verdict is dated by its edit instead. */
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
  reviews?: PullReview[];
  /**
   * Model families that wrote the PR (from commit `Co-Authored-By:` trailers, see `modelFamilyOf`). Empty or
   * missing means the author is not determinable, and no reviewer is excluded on that ground.
   */
  authorFamilies?: ModelFamily[];
  /** Only chatgpt-codex-connector[bot] is accepted. Empty means that bot. Any other value is refused. */
  codexLogin?: string | null;
  /** Problems from the hard gates (src/lib/release/hard-gates.ts): Proof, Self-review, body claims, notice-verify. Any one fails the gate. */
  hardGateProblems?: string[];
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

export type Priority = 'P0' | 'P1' | 'P2';

const PRIORITY_BADGE = /!\[(P[0-3]) Badge\]|img\.shields\.io\/badge\/(P[0-3])-/g;
const PRIORITY_LABEL = /^(?:>\s*)*(?:\|\s*)?(?:(?:[-*+•]|\d+[.)]|#{1,6})\s+)*[*_[(]*\s*(P[0-3](?:\s*[/,&]\s*P[0-3])*)(?![\w-])(.*)$/;
const PRIORITY_FIELD = /\b(?:severity|priority)\**\s*[:=]\s*\**(P[0-3])(?![\w-])/gi;
/** What a label's remainder says when nothing is open: the WHOLE remainder is an empty value ("None.", "No P2 findings", "0 open"). A noun phrase that merely starts with "No" ("No auth check on /admin") is a finding. */
const NONE_PHRASE = /^[\s|*_\]):—–-]*(?:none|n\/a|nil|no|0)(?:\s+(?:open\s+)?(?:p[0-3]\s+)?(?:findings?|issues?|items?|comments?|blockers?))?[\s|*_.!)—–-]*$/i;
/** A closed recap: a parenthesized status tag (`P2 (fixed): ...`) or a status word that ends the clause or cites a commit (`P2: resolved in 1234abc`). "Fixed buffer size truncates output" is a finding. */
const CLOSED_TAG = /^[\s|*_\]):—–-]*(?:\(\s*(?:resolved|fixed|addressed|closed)\b|(?:resolved|fixed|addressed|closed)\b\s*(?:[.!)]?[\s|*_]*$|(?:in|by|at|on|with|via)\s+(?:commit\s+|#)?`?[0-9a-f]{7,40}\b|(?:in|by|at|on)\s+#\d+))/i;
/** A label line with nothing after it (a bare `### P2` heading, `P1/P2 Findings`): its content is on the next line. */
const BARE_LABEL = /^[\s|*_\]):—–-]*(?:findings?|issues?|items?|comments?|blocking)?[\s|*_:)—–-]*$/i;
const notOpenRemainder = (rest: string): boolean => NONE_PHRASE.test(rest) || CLOSED_TAG.test(rest) || /^[\s|*_\]):]*[—–-]+\s*$/.test(rest);

/**
 * Open P0/P1/P2 findings a review comment states, outside code: a line that LEADS with the priority (a heading, a list
 * item, `**P2:**`, `P1/P2:`), a Codex badge image, or a `Severity: P2` field. A count ("0 P1 / 0 P2 / 3 P3"), "P1/P2: None"
 * and a recap marked resolved or fixed are not findings, and neither is P3. No PASS WITH NITS survives a P1 or P2 (Eric,
 * 2026-12-22): see `reviewerVerdictsOn` and `codexStatus`.
 */
export function openPriorityFindings(body: string): Priority[] {
  const found = new Set<Priority>();
  const text = withoutCode(body);
  const add = (p: string) => { if (p === 'P0' || p === 'P1' || p === 'P2') found.add(p); };
  for (const m of text.matchAll(PRIORITY_BADGE)) add(m[1] ?? m[2]!);
  for (const m of text.matchAll(PRIORITY_FIELD)) add(m[1]!.toUpperCase());
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  lines.forEach((line, i) => {
    const m = PRIORITY_LABEL.exec(line);
    if (!m || notOpenRemainder(m[2]!)) return;
    if (BARE_LABEL.test(m[2]!)) {
      const next = lines.slice(i + 1).find((l) => l !== '');
      if (next !== undefined && NONE_PHRASE.test(next.replace(/^(?:[-*+•]|\d+[.)])\s+/, ''))) return;
    }
    for (const p of m[1]!.split(/[/,&]/)) add(p.trim());
  });
  return [...found].sort();
}

/** A P0 or P1 anywhere (a bare word counts), or an open P2 finding. Body wording such as "resolved" does not clear P0/P1. */
export function hasBlockingPriority(body: string): boolean {
  return /\bP[01]\b/.test(body) || openPriorityFindings(body).includes('P2');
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

/**
 * True when the body names at least one FULL commit sha (exactly 40 hex characters) and none of them is the head.
 * Short hex is never read as a sha here (Reviewer A on #3468): a comment id, a date like 20261214 or an abbreviated sha
 * could otherwise make a head's own comment look like it was about another commit and slip past the untrusted check.
 */
function namesOnlyOtherShas(body: string, headSha: string): boolean {
  const head = headSha.toLowerCase();
  const tokens = (body.match(/(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/gi) ?? []).map((t) => t.toLowerCase());
  return tokens.length > 0 && tokens.every((t) => t !== head);
}

/** A trusted Codex verdict on the head strictly after both the creation and the last edit of an older conversation comment. */
function supersededBy(r: PullReview, latest: { at: string } | undefined): boolean {
  // An edit we could not check has no trustworthy edit time, so nothing can be "strictly after" it.
  if (r.editUnchecked) return false;
  return !!latest && latest.at > r.submittedAt && (!r.lastEditedAt || latest.at > r.lastEditedAt);
}

/** Codex items that can be about `headSha`: every conversation comment, plus reviews and inline comments on that commit. */
function codexItemsOnHead(reviews: PullReview[], who: string, headSha: string): PullReview[] {
  return reviews.filter((r) => {
    if (!isCodexActor(r, who)) return false;
    if (r.commitId && r.commitId.toLowerCase() !== headSha.toLowerCase()) return false;
    return true;
  }).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.login.localeCompare(b.login));
}

function headVerdicts(onHead: PullReview[], who: string, headSha: string): { at: string; verdict: NonNullable<NativeCodexVerdict>; trusted: boolean }[] {
  return onHead.flatMap((r) => {
    const verdict = signalVerdict(r.body ?? '', headSha);
    return verdict ? [{ at: r.submittedAt, verdict, trusted: codexEditTrusted(r, who) }] : [];
  });
}

export type CodexState = 'pass' | 'fail' | 'none';

/**
 * 'pass': a trusted PASS verdict on this head and nothing blocking.
 * 'fail': a FAIL verdict, an unresolved P0/P1 on this head, or untrusted evidence. Blocks HIGH.
 * 'none': Codex has said nothing about this head. Neutral: it neither counts as a family nor blocks.
 */
export function codexStatus(reviews: PullReview[], login: string | null | undefined, headSha: string): { state: CodexState; reason: string } {
  const who = codexLoginOf(login);
  if (!who) return { state: 'fail', reason: 'Codex reviewer must be chatgpt-codex-connector[bot]' };
  const onHead = codexItemsOnHead(reviews, who, headSha);
  const verdicts = headVerdicts(onHead, who, headSha);
  // An edited or unchecked body can never produce a PASS, but it can still produce a FAIL: a write-access user
  // editing a FAIL, or a GraphQL failure leaving the edit history unread, must not turn it into silence.
  const latest = verdicts.filter((v) => v.trusted).at(-1);
  const untrusted = onHead.filter((r) => !codexEditTrusted(r, who));
  const fails = verdicts.filter((v) => v.verdict === 'FAIL');
  if (fails.some((f) => !latest || f.at >= latest.at)) return { state: 'fail', reason: `${who} verdict on ${headSha.slice(0, 9)} is FAIL` };
  // Any Codex item on this head that was edited by someone else, or whose edit history could not be read, fails closed
  // whether or not a verdict can still be parsed from it: the edit may be what removed the FAIL.
  // A conversation comment has no commit, so every Codex comment the PR ever had is in `onHead`. One whose body names
  // only other SHAs was about an older head, and one a fresh trusted PASS on this head post-dates is superseded. A new
  // push must not be wedged by either. An untrusted item tied to this head (commitId === head) always blocks.
  const stillBlocking = untrusted.filter((r) => !(r.commitId === null && (namesOnlyOtherShas(r.body ?? '', headSha) || supersededBy(r, latest))));
  if (stillBlocking.length) return { state: 'fail', reason: `${who} has an edited or unverified item on ${headSha.slice(0, 9)}` };
  if (onHead.some((r) => r.commitId !== null && r.threadResolved !== true && hasBlockingPriority(r.body ?? ''))) return { state: 'fail', reason: `${who} has an unresolved P0, P1 or P2 on ${headSha.slice(0, 9)}` };
  if (!latest) return { state: 'none', reason: `no ${who} verdict on ${headSha.slice(0, 9)}` };
  // Same filter as the commit-tied check above: an old conversation comment that names only other SHAs, or that a later
  // trusted verdict on this head supersedes, must not wedge the new head (a conversation comment has no commit to resolve).
  const livePriority = (r: PullReview) => r.threadResolved !== true && hasBlockingPriority(r.body ?? '') && !(r.commitId === null && (namesOnlyOtherShas(r.body ?? '', headSha) || supersededBy(r, latest)));
  if (onHead.some(livePriority)) return { state: 'fail', reason: `${who} has an unresolved P0, P1 or P2 on ${headSha.slice(0, 9)}` };
  if (latest.verdict !== 'PASS' && latest.verdict !== 'PASS WITH NITS') return { state: 'none', reason: `no ${who} verdict on ${headSha.slice(0, 9)}` };
  return { state: 'pass', reason: `${who} verdict ${latest.verdict} on ${headSha.slice(0, 9)}` };
}

// ── Unfinished requested reviews (every tier) ─────────────────────────────────────────────────────────────────────
//
// #3553 (2026-12-21) merged at 15:22:10 while Codex, started by ready-for-review at 15:21:51, was still running: its
// summary appeared at 15:22:06 and its review, with an unresolved finding, at 15:24:18. A review that has started or
// been asked for is part of the evidence, so the gate waits for it at every tier. Codex keeps ONE summary comment and
// rewrites it in place, so its running state is visible only while it runs; an `@codex review` request is the other
// durable signal. A review handed to a person or another model by label (`next:max`) is not read here.

/**
 * The text of a Markdown comment with code removed, as CommonMark reads it: fenced blocks (``` or ~~~, closed by a fence
 * of the same character at least as long) and inline spans (a run of N backticks closed by the next run of exactly N
 * in the same paragraph; an unmatched run is literal).
 */
export function withoutCode(body: string): string {
  const kept: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  for (const line of body.replace(/\r\n?/g, '\n').split('\n')) {
    const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1]![0] === fence.ch && m[1]!.length >= fence.len && line.trim() === m[1]) { fence = null; kept.push(''); }
      continue;
    }
    // A backtick fence's info string has no backtick; ```foo``` on one line is an inline span, not a fence.
    if (m && !(m[1]![0] === '`' && line.slice(m[0].length).includes('`'))) { fence = { ch: m[1]![0]!, len: m[1]!.length }; kept.push(''); continue; }
    kept.push(line);
  }
  return kept.join('\n').split(/\n[ \t]*\n/).map((para) => {
    let out = '';
    let i = 0;
    while (i < para.length) {
      if (para[i] !== '`') { out += para[i]; i++; continue; }
      let n = 0;
      while (para[i + n] === '`') n++;
      let j = i + n;
      let close = -1;
      while (j < para.length) {
        if (para[j] !== '`') { j++; continue; }
        let k = 0;
        while (para[j + k] === '`') k++;
        if (k === n) { close = j; break; }
        j += k;
      }
      if (close < 0) { out += '`'.repeat(n); i += n; continue; }
      out += ' ';
      i = close + n;
    }
    return out;
  }).join('\n\n');
}

/** A comment that asks Codex for a review: `@codex review` on one line, outside code. */
export function isCodexReviewRequest(body: string): boolean {
  return /(^|[^\w@])@codex[ \t]+review\b/i.test(withoutCode(body));
}

type SummaryState = { kind: 'not_summary' } | { kind: 'unreadable' } | { kind: 'read'; status: string; commitSha: string | null; securityRunning: string | null; securitySha: string | null };

/** Codex's native summary comment, read. A summary whose state cannot be read is `unreadable`, never finished. */
function codexSummary(body: string): SummaryState {
  if (!body.includes('<!-- codex-pull-request-review-summary -->')) return { kind: 'not_summary' };
  const m = body.match(/<!-- codex-review-state:v1 (\{[\s\S]*?\}) -->/);
  if (!m) return { kind: 'unreadable' };
  let parsed: { code_review?: { status?: unknown; commit_sha?: unknown }; security_review?: { status?: unknown; commit_sha?: unknown } };
  try { parsed = JSON.parse(m[1]!); } catch { return { kind: 'unreadable' }; } // trap-ok: returned as 'unreadable', which blocks
  const code = parsed?.code_review;
  if (!code || typeof code.status !== 'string') return { kind: 'unreadable' };
  const sec = parsed.security_review;
  const securitySha = sec && typeof sec.commit_sha === 'string' ? sec.commit_sha.toLowerCase() : null;
  const securityRunning = securitySha && sec!.status !== 'completed' ? String(sec!.status ?? 'unknown') : null;
  return { kind: 'read', status: code.status, commitSha: typeof code.commit_sha === 'string' ? code.commit_sha.toLowerCase() : null, securityRunning, securitySha };
}

/** True when this Codex item is a finished review of exactly `headSha`. */
function finishedReviewOf(r: PullReview, headSha: string): boolean {
  const head = headSha.toLowerCase();
  const body = r.body ?? '';
  const summary = codexSummary(body);
  if (summary.kind === 'read') return summary.status === 'completed' && summary.commitSha === head && !(summary.securityRunning && summary.securitySha === head);
  if (summary.kind === 'unreadable') return false;
  if (r.commitId) return r.commitId.toLowerCase() === head; // a Codex PR review or inline comment on the head
  const receipt = body.match(/Reviewed commit:\**\s*`?([0-9a-f]{7,40})`?/i);
  if (receipt && head.startsWith(receipt[1]!.toLowerCase())) return true;
  return codexVerdictOn(body, headSha) !== null;
}

/**
 * Why a requested review is unfinished, or null. Blocks at every tier while:
 * - Codex's summary about this head (or naming no commit) is still running (code or security review), cannot be read,
 *   or was edited by someone else;
 * - the newest `@codex review` request has no finished Codex review OF THE HEAD posted after it.
 * Only Codex's own, unedited (or self-edited) items count; a summary Codex rewrote in place counts at that edit.
 * An old conversation comment someone else edited stops blocking once a trusted PASS on the head post-dates its creation
 * and its edit (`supersededBy`, as in codexStatus).
 * A request answered on an older commit is not answered for the head: after a push, ask again or let Codex re-review.
 */
export function unfinishedReview(reviews: PullReview[], headSha: string, login: string | null | undefined): string | null {
  const who = codexLoginOf(login) ?? DEFAULT_CODEX_LOGIN;
  const short = headSha.slice(0, 9);
  const codexItems = reviews.filter((r) => isCodexActor(r, who));
  const latestTrusted = headVerdicts(codexItemsOnHead(reviews, who, headSha), who, headSha).filter((v) => v.trusted).at(-1);
  const latestPass = latestTrusted && latestTrusted.verdict !== 'FAIL' ? latestTrusted : undefined;
  for (const r of codexItems) {
    // An item about another commit (a new push since) is not about this head and must not wedge it, as in codexStatus.
    // Same trust caveat as codexStatus: a shared account can edit a body to name another commit; this is a tripwire.
    if (r.commitId ? r.commitId.toLowerCase() !== headSha.toLowerCase() : namesOnlyOtherShas(r.body ?? '', headSha)) continue;
    // Trust before reading the body: an edit by someone else (marker removed, status changed) fails closed.
    // As in codexStatus, an old edited CONVERSATION comment is superseded by a trusted PASS on this head strictly after
    // it; an untrusted item tied to the head by commit id, or any edit that could not be read, is never superseded.
    if (!codexEditTrusted(r, who)) {
      if (r.commitId === null && supersededBy(r, latestPass)) continue;
      return `a ${who} item on ${short} was edited by someone else or its edit history could not be read`;
    }
    const summary = codexSummary(r.body ?? '');
    if (summary.kind === 'not_summary') continue;
    if (summary.kind === 'unreadable') return `the ${who} review summary cannot be read, so the review is not known to be finished (${short})`;
    if (summary.status !== 'completed' && (!summary.commitSha || summary.commitSha === headSha.toLowerCase())) return `a requested ${who} review is still running (status ${summary.status}) on ${short}`;
    if (summary.securityRunning && summary.securitySha === headSha.toLowerCase()) return `a ${who} security review is still running (status ${summary.securityRunning}) on ${short}`;
  }
  const lastRequest = reviews.filter((r) => !isCodexActor(r, who) && isCodexReviewRequest(r.body ?? '')).map((r) => r.submittedAt).sort().at(-1);
  if (!lastRequest) return null;
  const answered = codexItems.some((r) => {
    if (!codexEditTrusted(r, who) || !finishedReviewOf(r, headSha)) return false;
    return (r.lastEditedAt ?? r.submittedAt) >= lastRequest;
  });
  return answered ? null : `a ${who} review requested at ${lastRequest} has not finished on ${short}`;
}

export function codexApproved(reviews: PullReview[], login: string | null | undefined, headSha: string): { ok: boolean; reason: string } {
  const status = codexStatus(reviews, login, headSha);
  return { ok: status.state === 'pass', reason: status.reason };
}

// ── Cross-family review (HIGH) ────────────────────────────────────────────────────────────────────────────────────
//
// TRUST CAVEAT. `ecoffie` and `cursor[bot]` are SHARED accounts: every session that acts for Eric posts as `ecoffie`
// (Max, Reviewer A, and Eric himself), and every Cursor cloud agent posts as `cursor[bot]` (Reviewer B and the
// builder both). GitHub cannot tell a reviewer from the PR's own builder, so this gate cannot prove that a verdict
// came from the model it names, or that the reviewer did not also write the PR. Independence is enforced by the
// process in docs/agents/release-trains.md (Release Bay assigns reviewers; the family is stated in the header), and
// this check only enforces what it can read: an exact-head verdict, a recognised model family in the header, two
// different families, and no family that left a Co-Authored-By trailer on the PR. It is a tripwire for
// honest mistakes, not a defence against a hostile session. Eric's own "merge N" in chat is the approval that matters.

/** Accounts whose `Reviewer A|B` comments are read, with the GitHub `user.type` each must have. */
export const REVIEWER_POSTERS: Record<string, 'User' | 'Bot'> = { ecoffie: 'User', 'cursor[bot]': 'Bot' };

export type ModelFamily = 'grok' | 'gemini' | 'gpt' | 'claude' | 'excluded' | 'unknown';

/**
 * Chinese-developed model families. Their verdicts are ignored, for or against (Eric, 2026-12-14).
 */
const EXCLUDED_FAMILY = /\b(kimi|moonshot|glm|zhipu|deepseek|minimax|qwen)/i;
const FAMILY_PATTERNS: Array<[Exclude<ModelFamily, 'excluded' | 'unknown'>, RegExp]> = [
  ['grok', /\bgrok/i],
  ['gemini', /\bgemini/i],
  ['gpt', /\b(gpt|codex|openai|chatgpt)/i],
  ['claude', /\b(claude|anthropic|opus|sonnet|haiku|fable)/i],
];

/**
 * The model family a free-text description names ("Max, Grok", "Gemini 4 Neon", "gemini-4-neon", "Claude Opus 4.8").
 * 'unknown' when it names none or more than one: a verdict the gate cannot place does not count.
 * 'excluded' when it names a Chinese-developed family.
 */
export function modelFamilyOf(description: string): ModelFamily {
  if (EXCLUDED_FAMILY.test(description)) return 'excluded';
  const hits = FAMILY_PATTERNS.filter(([, re]) => re.test(description)).map(([family]) => family);
  return hits.length === 1 ? hits[0]! : 'unknown';
}

/** Model families named in `Co-Authored-By:` trailers of the PR's commit messages. */
export function authorFamiliesFromCommits(messages: string[]): ModelFamily[] {
  const found = new Set<ModelFamily>();
  for (const message of messages) {
    for (const line of message.split(/\r?\n/)) {
      const trailer = /^\s*co-authored-by:\s*(.+)$/i.exec(line);
      if (!trailer) continue;
      const family = modelFamilyOf(trailer[1]!);
      if (family !== 'unknown' && family !== 'excluded') found.add(family);
    }
  }
  return [...found];
}

export type ReviewerVerdictKind = 'PASS' | 'FAIL';

export interface ReviewerVerdict {
  role: 'A' | 'B';
  family: ModelFamily;
  verdict: ReviewerVerdictKind;
  login: string;
  at: string;
  /** A PASS that was edited after posting. It cannot count, and it blocks until the reviewer posts a fresh verdict. */
  edited?: boolean;
  /** A blocker whose edit time is unknown (GraphQL edit metadata failed). No other verdict can supersede it, as in `codexStatus()`. */
  sticky?: boolean;
  /** The model description from the header, kept so an unplaced reviewer's FAIL can name itself. */
  description: string;
  /** A PASS from a reviewer whose family cannot be placed: it replaces that reviewer's earlier verdict, but earns no family credit. */
  noCredit?: boolean;
  /** Open P0/P1/P2 findings inside a comment whose header said PASS (or PASS WITH NITS). The comment counts as a FAIL. */
  priorities?: Priority[];
}

const VERDICT = '(PASS WITH NITS|PASS|FAIL|NEEDS CHANGES)';
/**
 * The strict PASS headers below never put two optional whitespace quantifiers next to each other: each optional group
 * owns the whitespace before it and starts with a literal (`*`, `.`, `(`), so a long run of spaces is matched in one
 * place and a non-matching line fails in linear time (#3579, #3592 Reviewer B). `\s*\**\s*` and `\s*\.?\s*\**\s*` were
 * quadratic and cubic: 4,000 spaces after a `review at` or model/head verdict took 16-45 s.
 * STRICT_PREFIX accepts exactly what `(?:#{1,6}\s*)?\**\s*` did; STRICT_TAIL exactly what `\s*\**\s*$` did.
 */
const STRICT_PREFIX = '^(?:#{1,6}\\s*(?:\\*+\\s*)?|\\*+\\s*|\\s*)';
const STRICT_TAIL = '(?:\\s*\\*+)?\\s*$';
/** `## Reviewer A (Max, Grok) — PASS @<sha>`, also `— delta PASS @sha` and `— PASS (delta) @sha`. */
const DASH_HEADER = new RegExp(`${STRICT_PREFIX}Reviewer\\s+([AB])\\s*\\(([^)]*)\\)\\s*[—–-]+\\s*(?:delta\\s+)?${VERDICT}(?:\\s*\\(delta\\))?\\s*@([0-9a-f]{7,40})${STRICT_TAIL}`, 'i');
/** `Reviewer B (gemini-4-neon) review at <40-char sha>: PASS`. */
const REVIEW_AT_HEADER = new RegExp(`${STRICT_PREFIX}Reviewer\\s+([AB])\\s*\\(([^)]*)\\)\\s+review at\\s+([0-9a-f]{40})\\s*:\\s*${VERDICT}(?:\\s*\\.)?${STRICT_TAIL}`, 'i');

/**
 * `**Reviewer B (Gemini 4 Neon) — PASS WITH NITS** at \`<sha>\` ([agent run](<url>))` (#3339): the verdict, then `at`
 * and the sha. The only thing allowed after the sha is one parenthesised markdown link (the agent-run link), so a PASS
 * followed by any other text ("— but see P1 below") is never read as a PASS, and the link must target an http(s) URL.
 */
const VERDICT_AT_HEADER = new RegExp(`${STRICT_PREFIX}Reviewer\\s+([AB])\\s*\\(([^)]*)\\)\\s*[—–-]+\\s*${VERDICT}(?:\\s*\\*+)?\\s+at\\s+\`?([0-9a-f]{7,40})\`?(?:\\s*\\(\\[agent run\\]\\(https?:\\/\\/[^)\\s]+\\)\\))?${STRICT_TAIL}`, 'i');

/** `Reviewer B — model: gemini-4-neon — head: <40-char sha> — verdict: PASS` (the dispatch format reviewers post now). */
const MODEL_HEAD_HEADER = new RegExp(`${STRICT_PREFIX}Reviewer\\s+([AB])\\s+[—–-]+\\s+model:\\s*(\\S(?:.*?\\S)?)\\s+[—–-]+\\s+head:\\s*([0-9a-f]{40})\\s+[—–-]+\\s+verdict:\\s*${VERDICT}(?:\\s*\\.)?${STRICT_TAIL}`, 'i');

/**
 * The verdict a comment's FIRST non-blank line gives on this head, or null. Only the first line counts, so a routing
 * note or a quotation of someone else's verdict further down never reads as one. A short sha counts only when it is a
 * prefix of the head (7+ hex characters). `NEEDS CHANGES` is a FAIL.
 */
/**
 * Max (Reviewer A, Grok) heads his verdicts `## Independent Review (Max, Grok) — PASS @<sha>` (#3339, #3364, #3558).
 * That heading is read as `Reviewer A`, BEFORE any form is matched, so it takes exactly the same strict PASS forms and
 * the same loose FAIL-blocking forms: a FAIL written that way blocks just like one headed `Reviewer A`. The family still
 * comes from the parenthesised model, never from the alias.
 */
/** `(?:#{1,6}\s*)?[*_`\s]*` written as `#{0,6}[*_`\s]*`: the same strings, but one quantifier owns each run of spaces. */
const INDEPENDENT_REVIEW_ALIAS = /^(#{0,6}[*_`\s]*)Independent\s+Review\b/i;
export const normalizeReviewerHeading = (line: string): string => line.replace(INDEPENDENT_REVIEW_ALIAS, '$1Reviewer A');

export function reviewerHeaderVerdict(body: string, headSha: string): { role: 'A' | 'B'; description: string; verdict: ReviewerVerdictKind; strict: boolean; blockForm?: boolean } | null {
  const lines = body.split(/\r?\n/);
  const firstAt = lines.findIndex((line) => line.trim() !== '');
  if (firstAt < 0) return null;
  const line = normalizeReviewerHeading(lines[firstAt]!.trim());
  const strict = strictHeaderVerdict(line, headSha);
  if (strict) return { ...strict, strict: true };
  const loose = looseBlockingHeader(line, headSha);
  if (loose) return { ...loose, strict: false };
  return blockVerdict(line, lines.slice(firstAt + 1), headSha);
}

/** A header-block line, with an optional list bullet or `###` heading marker removed. */
const blockLine = (l: string): string => l.trim().replace(/^(?:#{1,6}\s+|[-•]\s+)/, '');
const BLOCK_VERDICT = /^[*_`\s]*verdict[*_`\s]*[:—–-]+[*_`\s]*(PASS WITH NITS|PASS|FAIL|NEEDS\s+CHANGES|NEEDS\s+WORK|CHANGES\s+REQUESTED|ISSUES\s+FOUND)(?![\w-])/i;
/**
 * What may follow a block-form PASS / PASS WITH NITS on the verdict line: formatting wrappers, one optional sha
 * (`@<sha>`, `at <sha>`, `(<sha>)`, backticks fine) and a full stop. Anything else ("PASS after the P1 is fixed; do not
 * merge yet", "PASS with conditions") is a conditional or withheld approval, not a PASS, and never supersedes an earlier
 * negative verdict. A negative word needs no such check: it blocks whatever follows it.
 */
// Written `W(?:sha W)?(?:\.W)?$`, which is `W(?:sha)?W\.?W$` with one quantifier per run of spaces (that form was cubic:
// `**Verdict:** PASS` + 2,000 spaces + `x` took over a second).
const BLOCK_PASS_TAIL = /^[*_`\s]*(?:(?:(?:@|at\s+)`?[0-9a-f]{7,40}`?|\(`?[0-9a-f]{7,40}`?\))[*_`\s]*)?(?:\.[*_`\s]*)?$/i;
const REVIEWED_SHA_LINE = /^[*_`\s]*(?:reviewed\s+(?:sha|commit)|commit\s+sha|commit|sha)[*_`\s]*[:—–-]/i;
const OTHER_SHA_LINE = /^[*_`\s]*(?:head\s+(?:sha|commit)|head)[*_`\s]*[:—–-]/i;
/** The first whole-word hex token of 7-40 characters; `feedback` is a word, not the sha `feedbac`. */
const firstSha = (l: string): string | null => l.match(/\b[0-9a-f]{7,40}\b/i)?.[0]?.toLowerCase() ?? null;

/**
 * Max's block layout (#3537, #3577 on 2026-12-20/21): a reviewer heading (any trailing context after a dash or colon, such as
 * `— re-review`), then `**Verdict:** NEEDS WORK`, bulleted or not, in the same header block (the lines before the first
 * `###` subheading that is not itself the verdict, at most 8). The reviewed commit is the first sha on a `Reviewed SHA` /
 * `Reviewed commit` / `Commit SHA` line, else the first on the verdict line, else on a `Head SHA` line; only that one sha is
 * compared, so a note naming the head beside an older reviewed sha does not tie the verdict to the head.
 * A negative verdict blocks like any FAIL, and one negative line among several `Verdict:` lines blocks the whole block; a
 * PASS needs every verdict line to be an unqualified PASS. A PASS here is `blockForm`: it can replace the same reviewer's earlier
 * verdict, but it never earns family credit at HIGH (only the strict one-line forms do).
 */
function blockVerdict(heading: string, rest: string[], headSha: string): { role: 'A' | 'B'; description: string; verdict: ReviewerVerdictKind; strict: boolean; blockForm: true } | null {
  const h = new RegExp(`${LOOSE_PREFIX}${ROLE}${WRAP}(?:\\(([^)]*)\\)${WRAP})?(?:[:—–-].*)?$`, 'i').exec(heading);
  if (!h) return null;
  const block: string[] = [];
  for (const raw of rest) {
    if (block.length >= 8) break;
    const l = blockLine(raw);
    if (/^\s*#{1,6}\s/.test(raw) && !BLOCK_VERDICT.test(l)) break;
    if (l !== '') block.push(l);
  }
  const verdictLines = block.filter((l) => BLOCK_VERDICT.test(l)).map((l) => {
    const found = BLOCK_VERDICT.exec(l)!;
    const word = found[1]!.toUpperCase().replace(/\s+/g, ' ');
    return { line: l, affirmative: word === 'PASS' || word === 'PASS WITH NITS', tail: l.slice(found[0].length) };
  });
  if (!verdictLines.length) return null;
  // Any negative verdict line blocks, whatever other verdict lines surround it.
  const negative = verdictLines.find((v) => !v.affirmative);
  const affirmative = !negative;
  if (affirmative && !verdictLines.every((v) => BLOCK_PASS_TAIL.test(v.tail))) return null;
  const verdictSha = negative ? firstSha(negative.line) : verdictLines.map((v) => firstSha(v.line)).find((x) => x !== null) ?? null;
  const reviewed = block.filter((l) => REVIEWED_SHA_LINE.test(l)).map(firstSha).find((x) => x !== null)
    ?? verdictSha
    ?? block.filter((l) => OTHER_SHA_LINE.test(l)).map(firstSha).find((x) => x !== null)
    ?? null;
  if (!reviewed || !headSha.toLowerCase().startsWith(reviewed)) return null;
  return { role: h[1]!.toUpperCase() as 'A' | 'B', description: h[2] ?? '', verdict: affirmative ? 'PASS' : 'FAIL', strict: false, blockForm: true };
}

const NOT_WORD = '(?![\\w-])';
const LOOSE_VERDICT = '(?:FAIL|NEEDS\\s+CHANGES|NEEDS\\s+WORK|CHANGES\\s+REQUESTED|ISSUES\\s+FOUND)';
const WRAP = '[*_`\\s]*';
const ROLE = 'Reviewer\\s+([AB])';
/** The three places a verdict token sits. `FAIL` anywhere else on the line (a note, a hyphenated word) is not one. */
const LABEL = '(?:verdict|re-?review|review|result)';
/**
 * The loose readers below block FAILs, so they must read exactly what they always read; they are only written so that
 * each run of whitespace is claimed by ONE quantifier and a non-matching line fails in linear time. Two optional
 * quantifiers that can both take a space, side by side (`(?:#{1,6}\s*)?[*_`\s]*`, or `[*_`\s]*[:—–-]*[*_`\s]*` with
 * no separator), backtracked quadratically or cubically: `Reviewer B` + 2,000 spaces + `x` took 1.6-3.6 s.
 * Each rewrite accepts the same strings with the same captures (fuzzed against the old patterns, see the PR):
 * - LOOSE_PREFIX `^#{0,6}W` is `^(?:#{1,6}\s*)?W` (the `\s*` after the hashes is part of W).
 * - SEP_RUN `W(?:[:—–-]+W)?` is `W[:—–-]*W`.
 * - `W(?:\(…\)W)?` is `W(?:\(…\))?W`.
 */
const LOOSE_PREFIX = `^#{0,6}${WRAP}`;
const SEP_RUN = `${WRAP}(?:[:—–-]+${WRAP})?`;
const LOOSE_FORMS: RegExp[] = [
  // The token is the FIRST word after the header. Separator: colon, dash or plain space; bold may close before it;
  // an optional label (verdict / review / re-review / result) may sit between (Reviewer A on #3468).
  new RegExp(`${LOOSE_PREFIX}${ROLE}${WRAP}(?:\\([^)]*\\)${WRAP})?(?:[:—–-]+${WRAP})?(?:${LABEL}${SEP_RUN})?(?:delta\\s+)?${LOOSE_VERDICT}${NOT_WORD}`, 'i'),
  new RegExp(`${LOOSE_PREFIX}${ROLE}\\b.*?\\bverdict${SEP_RUN}${LOOSE_VERDICT}${NOT_WORD}`, 'i'),
  new RegExp(`${LOOSE_PREFIX}${ROLE}${WRAP}\\([^)]*\\)\\s*review at\\s+[\`]?[0-9a-f]{7,40}[\`]?\\s*:${WRAP}${LOOSE_VERDICT}${NOT_WORD}`, 'i'),
];

/**
 * A first line that starts with `Reviewer A|B` and whose VERDICT token is FAIL or NEEDS CHANGES (any case, wrapped
 * in ** or backticks): directly after the role or model and a dash (before `@sha`), after `verdict:`, or after
 * `review at <sha>:`. It must also carry a sha of 7+ hex characters that prefixes the head (backticks fine). Text after
 * the verdict is ignored, but `fail` inside a note or a hyphenated word (fail-open) and a PASS verdict never match.
 * It only ever blocks: a PASS never counts from it. A FAIL that goes unread because of formatting is the failure this
 * gate must not have; a shaless one is ignored.
 */
function looseBlockingHeader(line: string, headSha: string): { role: 'A' | 'B'; description: string; verdict: ReviewerVerdictKind } | null {
  const form = LOOSE_FORMS.map((re) => re.exec(line)).find((m) => m !== null);
  if (!form) return null;
  const head = headSha.toLowerCase();
  const names = (line.match(/[0-9a-f]{7,40}/gi) ?? []).filter((token) => head.startsWith(token.toLowerCase()));
  if (!names.length) return null;
  const description = new RegExp(`${ROLE}[*_\`]*\\s*\\(([^)]*)\\)`, 'i').exec(line)?.[2]
    ?? modelDescription(line)
    ?? '';
  return { role: form[1]!.toUpperCase() as 'A' | 'B', description, verdict: 'FAIL' };
}

/**
 * What `/model:\s*([^,—–]+?)\s*(?:,|\s+[—–-]+\s|$)/i.exec(line)?.[1]` returned, linear in runs of whitespace. That pattern's lazy
 * capture re-scanned a run of spaces at every position inside it, while its leading `\s*` backtracked over the spaces
 * after `model:`, so `model: a` + 2,000 spaces + `x` took over a second. Its three outcomes at each `model:`, in its own
 * order (fuzzed against it, see the PR):
 * 1. after all the spaces, the shortest run of non-separator text that ends at a comma, the end, or ` — `; a run of
 *    spaces inside it is one step, because ending inside one succeeds only where ending at its start already did;
 * 2. else, if the spaces end at a comma or the end of the line, their last space;
 * 3. else, if they are 2+ and end at dashes followed by a space, their second-to-last space.
 * `(?=(\s+))\3` is an atomic run of spaces (JavaScript has no atomic groups): taken whole, never given back.
 */
const MODEL_DESCRIPTION = /model:(?:(?=(\s*))\1([^,—–\s](?:[^,—–\s]|(?=(\s+))\3)*?)(?:\s*(?:,|$)|\s+[—–-]+\s)|\s*(\s)(?:,|$)|\s*(\s)\s[—–-]+\s)/i;
function modelDescription(line: string): string | undefined {
  const m = MODEL_DESCRIPTION.exec(line);
  return m ? (m[2] ?? m[4] ?? m[5]) : undefined;
}

function strictHeaderVerdict(line: string, headSha: string): { role: 'A' | 'B'; description: string; verdict: ReviewerVerdictKind } | null {
  let role: string; let description: string; let verdict: string; let sha: string;
  const dash = DASH_HEADER.exec(line) ?? VERDICT_AT_HEADER.exec(line);
  if (dash) { [, role, description, verdict, sha] = dash as unknown as string[]; }
  else {
    const at = REVIEW_AT_HEADER.exec(line);
    const live = at ? null : MODEL_HEAD_HEADER.exec(line);
    if (at) [, role, description, sha, verdict] = at as unknown as string[];
    else if (live) [, role, description, sha, verdict] = live as unknown as string[];
    else return null;
  }
  if (!headSha.toLowerCase().startsWith(sha!.toLowerCase())) return null;
  return { role: role!.toUpperCase() as 'A' | 'B', description: description!, verdict: verdict!.toUpperCase() === 'PASS' || verdict!.toUpperCase() === 'PASS WITH NITS' ? 'PASS' : 'FAIL' };
}

/**
 * Reviewer A/B verdicts on this exact head from the accepted accounts. Verdicts from an excluded family are dropped.
 * A FAIL is read from any first line that says so (see `looseBlockingHeader`); a PASS only from the strict forms.
 * An edited PASS never counts and, because the edit may have turned a FAIL into it, it blocks (`edited`) until the
 * same reviewer posts a fresh verdict; post a new comment instead of editing. A reviewer whose family cannot be placed
 * gets no PASS credit (named in `unplaced`), but its FAIL is kept with family 'unknown': an accepted account's
 * objection never disappears over a header the gate cannot read. Its PASS is kept too (`noCredit`), so a re-review
 * replaces its own earlier FAIL. An edited blocker is dated by its edit, so only a verdict posted after it clears it.
 */
export function reviewerVerdictsOn(reviews: PullReview[], headSha: string): { verdicts: ReviewerVerdict[]; unplaced: string[]; unread: string[] } {
  const verdicts: ReviewerVerdict[] = [];
  const unplaced: string[] = [];
  const unread: string[] = [];
  for (const r of reviews) {
    const login = r.login.toLowerCase();
    const wantType = REVIEWER_POSTERS[login];
    if (!wantType || r.userType !== wantType) continue;
    if (r.commitId && r.commitId.toLowerCase() !== headSha.toLowerCase()) continue;
    const parsed = reviewerHeaderVerdict(r.body ?? '', headSha);
    if (!parsed) {
      const looks = unreadVerdictLine(r.body ?? '', headSha);
      if (looks && !unread.includes(looks)) unread.push(looks);
      continue;
    }
    const family = modelFamilyOf(parsed.description);
    if (family === 'excluded') continue;
    const editedAny = !!(r.lastEditedAt || r.editUnchecked);
    const edited = parsed.verdict === 'PASS' && editedAny;
    // No PASS or PASS WITH NITS stands over a P1/P2 finding in the same comment: the header is not the verdict.
    const priorities = parsed.verdict === 'PASS' ? openPriorityFindings(r.body ?? '') : [];
    const noCredit = (family === 'unknown' || !!parsed.blockForm) && parsed.verdict === 'PASS' && !edited && !priorities.length;
    if (noCredit) {
      const label = `Reviewer ${parsed.role} (${parsed.description.trim()})`;
      if (!unplaced.includes(label)) unplaced.push(label);
    }
    // A blocker is ordered by its edit time (a comment edited into a FAIL included), so only a verdict posted AFTER the edit replaces it.
    const at = editedAny && r.lastEditedAt && r.lastEditedAt > r.submittedAt ? r.lastEditedAt : r.submittedAt;
    const sticky = !!r.editUnchecked && (edited || parsed.verdict === 'FAIL');
    verdicts.push({ role: parsed.role, family, verdict: edited || priorities.length ? 'FAIL' : parsed.verdict, login: r.login, at, ...(edited ? { edited: true } : {}), ...(priorities.length ? { priorities } : {}), ...(sticky ? { sticky: true } : {}), ...(noCredit ? { noCredit: true } : {}), description: parsed.description.trim() });
  }
  return { verdicts, unplaced, unread };
}

/** A verdict word as a reviewer writes it: upper case, a whole word (`fail-open` and prose `tests pass` are not verdicts). */
const UNREAD_VERDICT = new RegExp(`(?<![\\w-])(?:PASS|${LOOSE_VERDICT})${NOT_WORD}`);

/**
 * The first line of a comment that reads like a verdict on this head, but is not a Reviewer A|B header; else null.
 * "Reads like a verdict": an upper-case verdict word (PASS, FAIL, NEEDS CHANGES, NEEDS WORK, CHANGES REQUESTED, ISSUES
 * FOUND) and a whole-word sha of 7+ characters that prefixes the head, both outside code spans. The line is returned safe to
 * quote in a Markdown code span: backticks and double quotes become `'`, and it is cut to 80 characters (whole code points). It is
 * REPORTED only, never credited and never blocking: the gate says why the review did not count instead of leaving the
 * reviewer to guess (#3590, 2026-12-21: two real PASS reviews headed `PASS WITH NITS @<sha>` earned no credit and the
 * gate said only "only gpt").
 */
export function unreadVerdictLine(body: string, headSha: string): string | null {
  // A bare CR is a line break too (CommonMark): a kept CR would end the code span the summary quotes this line in.
  const first = body.split(/\r\n?|\n/).find((line) => line.trim() !== '')?.trim();
  if (!first) return null;
  // Both the verdict word and the sha must be outside code: a status note that quotes a sha in backticks is not a verdict.
  const prose = withoutCode(first);
  if (!UNREAD_VERDICT.test(prose)) return null;
  const head = headSha.toLowerCase();
  if (!(prose.match(/\b[0-9a-f]{7,40}\b/gi) ?? []).some((token) => head.startsWith(token.toLowerCase()))) return null;
  const safe = Array.from(first.replace(/[`"]/g, "'"));
  return safe.length > 80 ? `${safe.slice(0, 77).join('')}...` : safe.join('');
}

export interface CrossFamilyResult {
  ok: boolean;
  /** Distinct families with a counting PASS on this head. */
  families: ModelFamily[];
  reason: string;
}

/**
 * HIGH: at least two exact-head PASS verdicts from reviewers on different model families, and none of the accepted
 * reviewers (or Codex) has a FAIL or an unresolved P0/P1 on this head. A family that also helped write the PR
 * (`authorFamilies`, when determinable) does not count toward the two, but its FAIL still blocks.
 * Per reviewer (role + family) the newest verdict on the head wins, so a re-review replaces an earlier one.
 */
/** The newest verdict per reviewer (role + family, or role + header text when the family is unknown) on this head. */
function newestPerReviewer(verdicts: ReviewerVerdict[]): Map<string, ReviewerVerdict> {
  const newest = new Map<string, ReviewerVerdict>();
  // Oldest first; on an equal second a blocker sorts last so FAIL wins the tie (as in codexStatus()), never array order.
  const blocking = (v: ReviewerVerdict) => (v.verdict === 'FAIL' ? 1 : 0);
  for (const v of [...verdicts].sort((a, b) => a.at.localeCompare(b.at) || blocking(a) - blocking(b))) {
    const key = `${v.role}:${v.family === 'unknown' ? v.description.toLowerCase() : v.family}`;
    if (newest.get(key)?.sticky) continue;
    newest.set(key, v);
  }
  return newest;
}

function blockerText(v: ReviewerVerdict, short: string): string {
  const what = v.priorities?.length
    ? `comment says PASS but states an open ${v.priorities.join('/')} finding, and no PASS WITH NITS stands over a P1 or P2, so it blocks until a fresh verdict without it is posted`
    : v.edited ? 'PASS was edited after posting, so it blocks until a fresh verdict is posted' : 'FAIL';
  return `Reviewer ${v.role} (${v.family === 'unknown' ? v.description : v.family}) ${what} on ${short}`;
}

/**
 * Every tier (#3537, #3577): an accepted reviewer's standing negative verdict on this head, or a Codex FAIL / unresolved
 * P0-P1 / untrusted item on it, blocks. Null when nothing blocks. HIGH additionally needs two families (crossFamilyApproval).
 */
export function reviewBlockers(reviews: PullReview[], headSha: string, codexLogin?: string | null): string | null {
  const short = headSha.slice(0, 9);
  const problems = [...newestPerReviewer(reviewerVerdictsOn(reviews, headSha).verdicts).values()].filter((v) => v.verdict === 'FAIL').map((v) => blockerText(v, short));
  const codex = codexStatus(reviews, codexLogin, headSha);
  if (codex.state === 'fail') problems.push(codex.reason);
  return problems.length ? problems.join('; ') : null;
}

export function crossFamilyApproval(reviews: PullReview[], headSha: string, opts: { codexLogin?: string | null; authorFamilies?: ModelFamily[] } = {}): CrossFamilyResult {
  const short = headSha.slice(0, 9);
  const authors = new Set(opts.authorFamilies ?? []);
  const { verdicts, unplaced, unread } = reviewerVerdictsOn(reviews, headSha);
  const newest = newestPerReviewer(verdicts);
  const failed = [...newest.values()].filter((v) => v.verdict === 'FAIL');
  const codex = codexStatus(reviews, opts.codexLogin, headSha);

  const problems: string[] = failed.map((v) => blockerText(v, short));
  if (codex.state === 'fail') problems.push(codex.reason);

  const passing = new Set<ModelFamily>();
  const sameAsAuthor = new Set<ModelFamily>();
  for (const v of newest.values()) {
    if (v.verdict !== 'PASS' || v.noCredit) continue;
    if (authors.has(v.family)) sameAsAuthor.add(v.family); else passing.add(v.family);
  }
  if (codex.state === 'pass') { if (authors.has('gpt')) sameAsAuthor.add('gpt'); else passing.add('gpt'); }

  const families = [...passing].sort();
  if (!problems.length && families.length < 2) {
    const notes = [
      families.length ? `only ${families.join(', ')}` : 'none',
      ...(sameAsAuthor.size ? [`${[...sameAsAuthor].sort().join(', ')} wrote the PR, so does not count`] : []),
      ...(unplaced.length ? [`${unplaced.join(', ')} names no single model family`] : []),
      // The line has no backticks (unreadVerdictLine), so one backtick pair makes it literal: no HTML, emphasis or link in it renders.
      ...unread.map((line) => `a comment starting \`${line}\` names this head but its first line is not a \`Reviewer A|B (<model>) — PASS|FAIL @<sha>\` header, so it does not count; post a new comment with that header`),
    ];
    problems.push(`needs PASS verdicts at ${short} from two different model families (${notes.join('; ')})`);
  }
  if (problems.length) return { ok: false, families, reason: problems.join('; ') };
  return { ok: true, families, reason: `PASS at ${short} from ${families.join(' + ')}` };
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
  problems.push(...(input.hardGateProblems ?? []).map((p) => p.replace(/\s+/g, ' ').trim()));
  const changes = unresolvedChangesRequested(input.reviews ?? [], input.headSha);
  if (changes) problems.push(changes);
  const unfinished = unfinishedReview(input.reviews ?? [], input.headSha, input.codexLogin);
  if (unfinished) problems.push(unfinished);
  if (!merge.needsCodex) {
    const blockers = reviewBlockers(input.reviews ?? [], input.headSha, input.codexLogin);
    if (blockers) problems.push(blockers);
  }
  let review: CrossFamilyResult | null = null;
  if (merge.needsCodex) {
    review = crossFamilyApproval(input.reviews ?? [], input.headSha, { codexLogin: input.codexLogin, authorFamilies: input.authorFamilies });
    if (!review.ok) problems.push(review.reason);
  }
  const tierNote = `${merge.tier}${merge.ericOnly && merge.tier === 'HIGH' ? ' (also eric-only)' : ''}`;
  const summary = problems.length
    ? `${tierNote}: ${problems.join('; ')}`
    : `${tierNote}: verify green${review ? `; ${review.reason}` : ''}`;
  return { pass: problems.length === 0, tier: merge.tier, summary };
}

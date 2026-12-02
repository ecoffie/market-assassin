/**
 * Codex station on Mindy Orbital: three lanes from GitHub facts only.
 *
 * The facts are the ones GitHub webhook events leave behind (issues, issue_comment,
 * pull_request, pull_request_review, pull_request_review_comment, check_run, push / timeline).
 * Orbital's existing gather reads those resources. Nothing here calls Codex, OpenAI, or a model.
 * A missing read is unknown. An assignment with no later activity stays assigned.
 *
 * Lane A is Codex Cloud engineering (a [Codex Cloud] issue, the codex-cloud label, or a
 * codex/* / connector-authored pull request). Lane B is an @codex review request. Lane C is
 * Local Codex, and only on an explicit assignment. They do not promote each other.
 */
import { WORKING_WINDOW_MS } from './stations';

export const CODEX_BOT = 'chatgpt-codex-connector[bot]';
export const CLOUD_LABEL = 'codex-cloud';

export type CodexLaneId = 'cloud' | 'review' | 'local';
/** `inactive` is "no active assignment": finished or stale, and not Standby. */
export type CodexLaneState = 'assigned' | 'working' | 'blocked' | 'inactive' | 'unknown';
export interface CodexUnknown { unknown: true; reason: string }
export interface CodexAssignment { kind: 'issue' | 'pr'; number: number; title: string; url: string | null }
export interface CodexActivity { at: string; source: string }
export interface CodexEvidence { kind: 'review' | 'commit' | 'check' | 'pr'; ref: string; url: string | null }
export interface CodexUnsupported { field: string; reason: string }

export interface CodexIssue {
  number: number;
  title: string;
  labels: string[];
  state: 'open' | 'closed';
  htmlUrl: string | null;
  createdAt: string;
  body: string | null;
}
export interface CodexPull {
  number: number;
  title: string;
  body: string | null;
  htmlUrl: string | null;
  headRef: string;
  headSha: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  merged: boolean;
  authorLogin: string;
  authorType: string;
  state: 'open' | 'closed';
  /** unread = this gather did not ask. unknown = the check request failed. */
  verify: 'success' | 'failure' | 'pending' | 'missing' | 'unknown' | 'unread';
  verifyRun: { id: number; htmlUrl: string | null; at: string } | null;
}
export interface CodexComment {
  id: number;
  at: string;
  userLogin: string;
  userType: string;
  body: string;
  htmlUrl: string | null;
  /** null when the payload had no reactions summary. 0 means the summary was present and empty. */
  eyes: number | null;
}
export interface CodexReaction {
  commentId: number;
  at: string;
  userLogin: string;
  userType: string;
  content: string;
}
export interface CodexReview {
  id: number;
  at: string;
  userLogin: string;
  userType: string;
  commitSha: string;
  body: string;
  state: string;
  htmlUrl: string | null;
}
export interface CodexReviewComment {
  id: number;
  reviewId: number | null;
  at: string;
  userLogin: string;
  userType: string;
  body: string;
  commitSha: string;
  htmlUrl: string | null;
  /** null when thread resolution was not in the payload (this gather does not call GraphQL). */
  resolved: boolean | null;
}
export interface CodexCommit {
  sha: string;
  at: string;
  message: string;
  authorLogin: string | null;
  htmlUrl: string | null;
}
export interface CodexLink {
  kind: 'branch' | 'pr' | 'commit';
  at: string;
  ref: string;
  url: string | null;
  source: string;
}

/**
 * null on a collection means that read did not happen.
 * An array, or a key inside a record, means the read happened (an empty result is empty, not unknown).
 * A missing key means that number was not read.
 */
export interface CodexSnapshot {
  now: string;
  issues: CodexIssue[] | null;
  prs: CodexPull[] | null;
  comments: Record<number, CodexComment[]> | null;
  reactions: CodexReaction[] | null;
  reviews: Record<number, CodexReview[]> | null;
  reviewComments: Record<number, CodexReviewComment[]> | null;
  commits: Record<number, CodexCommit[]> | null;
  links: Record<number, CodexLink[]> | null;
  /**
   * Issues whose bodies were searched for a Local Codex owner line.
   * null means that search did not happen. The Codex Cloud `issues` list is not this search.
   */
  localIssues: CodexIssue[] | null;
}

export interface CodexLane {
  id: CodexLaneId;
  name: string;
  state: CodexLaneState;
  reason: string;
  assignments: CodexAssignment[];
  activity: CodexActivity | null | CodexUnknown;
  blockers: string[] | CodexUnknown;
  evidence: CodexEvidence[] | CodexUnknown;
  unsupported: CodexUnsupported[];
}
export interface CodexStation {
  rollup: CodexLaneState;
  lanes: CodexLane[];
}

const OPEN_GRACE_MS = 2 * 60_000;
const unk = (reason: string): CodexUnknown => ({ unknown: true, reason });
const bot = (login: string, type: string) => login === CODEX_BOT && type === 'Bot';
const ms = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
};
const fresh = (iso: string, now: number) => {
  const t = ms(iso);
  return Number.isFinite(t) && now - t <= WORKING_WINDOW_MS && t <= now;
};
const safeUrl = (u: string | null | undefined): string | null => {
  if (!u) return null;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.toString() : null;
  } catch { return null; }
};
const clip = (s: string, n = 180) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function isCloudIssue(issue: { title: string; labels: string[] }): boolean {
  return /\[codex cloud\]/i.test(issue.title) || issue.labels.some((l) => l.toLowerCase() === CLOUD_LABEL);
}
export function isCloudPull(p: { headRef: string; authorLogin: string; authorType: string }): boolean {
  return p.headRef.startsWith('codex/') || bot(p.authorLogin, p.authorType);
}
export function issueMentions(text: string | null | undefined): number[] {
  if (!text) return [];
  return [...new Set([...text.matchAll(/#(\d{1,6})\b/g)].map((m) => Number(m[1])))];
}
function usageLimit(body: string): boolean {
  return /usage limit/i.test(body) || /hit your (usage|rate) limit/i.test(body);
}
function notConnected(body: string): boolean {
  return /create a Codex account and connect/i.test(body);
}
function reviewRequest(body: string): boolean {
  return /(?:^|[^A-Za-z0-9_])@codex(?:\s+security)?\s+review\b/i.test(body);
}
function reviewStarted(body: string): boolean {
  return /review started/i.test(body);
}
function localAssignment(text: string | null | undefined): boolean {
  if (!text) return false;
  return /(?:^|\n)\s*(?:\*\*)?owner(?:\*\*)?\s*:\s*(?:\*\*)?local codex\b/i.test(text) || /assigned to local codex/i.test(text);
}

const MARKER = /<!--\s*codex-review-state:v1\s+(\{[\s\S]*?\})\s*-->/g;
interface ReviewMarker { status: string; sha: string | null; unresolved: boolean | null }
function reviewMarker(body: string): ReviewMarker | 'invalid' | null {
  const all = [...body.matchAll(MARKER)];
  if (!all.length) return null;
  if (all.length !== 1) return 'invalid';
  try {
    const j = JSON.parse(all[0]![1]!) as { code_review?: { status?: unknown; commit_sha?: unknown; has_unresolved_findings?: unknown } };
    const cr = j.code_review;
    if (!cr || typeof cr.status !== 'string') return 'invalid';
    return { status: cr.status, sha: typeof cr.commit_sha === 'string' ? cr.commit_sha : null, unresolved: typeof cr.has_unresolved_findings === 'boolean' ? cr.has_unresolved_findings : null };
  } catch { return 'invalid'; }
}
function severities(body: string): Array<'P0' | 'P1' | 'P2'> {
  return [...new Set([...body.matchAll(/\b(P[012])\b/g)].map((m) => m[1] as 'P0' | 'P1' | 'P2'))];
}

/** Timeline rows from GET /issues/{n}/timeline, the same events a webhook would have delivered. */
export function linksFromTimeline(events: unknown[]): CodexLink[] {
  if (!Array.isArray(events)) return [];
  const out: CodexLink[] = [];
  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    const at = typeof e.created_at === 'string' ? e.created_at : '';
    if (!at) continue;
    const name = String(e.event ?? '');
    if (name === 'cross-referenced') {
      const issue = (e.source as { issue?: { number?: number; html_url?: string; pull_request?: unknown } } | undefined)?.issue;
      if (issue?.pull_request != null && typeof issue.number === 'number') out.push({ kind: 'pr', at, ref: String(issue.number), url: safeUrl(issue.html_url), source: 'timeline:cross-referenced' });
    } else if ((name === 'referenced' || name === 'committed') && typeof e.commit_id === 'string') {
      out.push({ kind: 'commit', at, ref: e.commit_id, url: safeUrl(typeof e.commit_url === 'string' ? e.commit_url : null), source: `timeline:${name}` });
    } else if (name === 'connected' || name === 'head_ref_restored' || name === 'head_ref_force_pushed') {
      const ref = typeof e.ref === 'string' ? e.ref.replace(/^refs\/heads\//, '') : '';
      out.push({ kind: 'branch', at, ref: ref || name, url: null, source: `timeline:${name}` });
    }
  }
  return out;
}

function latest(items: CodexActivity[]): CodexActivity | null {
  let best: CodexActivity | null = null;
  let bestMs = -Infinity;
  for (const a of items) {
    const t = ms(a.at);
    if (Number.isFinite(t) && t >= bestMs) { bestMs = t; best = a; }
  }
  return best;
}
function dedupeEvidence(rows: CodexEvidence[]): CodexEvidence[] {
  const seen = new Set<string>();
  const out: CodexEvidence[] = [];
  for (const e of rows) {
    const k = `${e.kind}:${e.ref}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}

const RANK: Record<CodexLaneState, number> = { blocked: 5, working: 4, assigned: 3, inactive: 2, unknown: 1 };

function blankLane(id: CodexLaneId, name: string, reason: string, unsupported: CodexUnsupported[]): CodexLane {
  return { id, name, state: 'unknown', reason, assignments: [], activity: unk(reason), blockers: unk(reason), evidence: unk(reason), unsupported };
}

interface Bag {
  assignments: CodexAssignment[];
  activities: CodexActivity[];
  evidence: CodexEvidence[];
  blockers: string[];
  activityUnread: string | null;
  evidenceUnread: string | null;
  blockersUnread: boolean;
  sawAssignment: boolean;
  sawCompletion: boolean;
  /** Latest completion timestamp. A later activity can still mean the lane is working. */
  completionMs: number;
}

function emptyBag(): Bag {
  return { assignments: [], activities: [], evidence: [], blockers: [], activityUnread: null, evidenceUnread: null, blockersUnread: false, sawAssignment: false, sawCompletion: false, completionMs: NaN };
}

function finish(id: CodexLaneId, name: string, bag: Bag, unsupported: CodexUnsupported[], now: number, noneReason: string): CodexLane {
  const activity = latest(bag.activities);
  const activityAt = activity ? ms(activity.at) : NaN;
  const doneAt = bag.completionMs;
  const blocked = bag.blockers.length > 0;
  // An activity at or before completion is the completion itself, not in-progress work.
  const working = !!activity && fresh(activity.at, now) && !(Number.isFinite(doneAt) && activityAt <= doneAt);
  let state: CodexLaneState = 'unknown';
  if (!bag.sawAssignment && !activity && !bag.sawCompletion && !blocked) state = 'unknown';
  else if (blocked) state = 'blocked';
  else if (working) state = 'working';
  else if (bag.sawCompletion) state = bag.assignments.length ? 'assigned' : 'inactive';
  else if (activity) state = bag.assignments.length ? 'assigned' : 'inactive';
  else if (bag.sawAssignment) state = 'assigned';
  const evidence: CodexEvidence[] | CodexUnknown = bag.evidence.length ? dedupeEvidence(bag.evidence) : bag.evidenceUnread ? unk(bag.evidenceUnread) : [];
  const blockers: string[] | CodexUnknown = bag.blockers.length ? [...new Set(bag.blockers)] : bag.blockersUnread ? unk('blocker sources were not read') : [];
  const activityField: CodexActivity | null | CodexUnknown = activity ?? (bag.activityUnread ? unk(bag.activityUnread) : null);
  const reason = state === 'unknown' ? noneReason
    : state === 'blocked' ? `Blocked. ${bag.blockers[0]}`
    : state === 'working' && activity ? `Confirmed activity: ${activity.source}`
    : state === 'assigned' && activityField && typeof activityField === 'object' && 'unknown' in activityField ? `Assigned. Activity is unknown. ${activityField.reason}`
    : state === 'assigned' && bag.sawCompletion ? 'Assigned. Completion evidence is on the lane. This is not in-progress work.'
    : state === 'assigned' && activity ? `Assigned. Last confirmed activity is older than ${WORKING_WINDOW_MS / 60_000} minutes: ${activity.source}`
    : state === 'assigned' ? 'Assigned. No confirmed activity event yet.'
    : state === 'inactive' && bag.sawCompletion ? 'No active assignment. Completion evidence is on the lane. This is not in-progress work.'
    : state === 'inactive' && activity ? `No active assignment. Last confirmed activity is older than ${WORKING_WINDOW_MS / 60_000} minutes: ${activity.source}`
    : noneReason;
  return { id, name, state, reason, assignments: bag.assignments, activity: activityField, blockers, evidence, unsupported };
}

function markCompletion(bag: Bag, at: string) {
  bag.sawCompletion = true;
  const t = ms(at);
  if (Number.isFinite(t) && !(t < bag.completionMs)) bag.completionMs = t;
}

function note(bag: Bag, field: string | null) {
  if (field && !bag.activityUnread) bag.activityUnread = field;
}

function findings(bag: Bag, body: string, id: number, resolved: boolean | null, evidence: boolean) {
  if (resolved === true) return;
  const res = resolved === null ? ' (resolution not read)' : '';
  for (const sev of severities(body)) {
    if (sev === 'P0' || sev === 'P1') bag.blockers.push(`${sev} on review comment ${id}${res}`);
    else if (evidence) bag.evidence.push({ kind: 'review', ref: `${sev} comment ${id}`, url: null });
  }
}

function commentBlockers(bag: Bag, c: CodexComment) {
  if (!bot(c.userLogin, c.userType)) return;
  if (usageLimit(c.body)) bag.blockers.push(`usage limit reply on comment ${c.id}`);
  else if (notConnected(c.body)) bag.blockers.push(`Codex connector is not connected (comment ${c.id})`);
}

function verifyEvidence(p: CodexPull): CodexEvidence[] {
  const rows: CodexEvidence[] = [
    { kind: 'pr', ref: `#${p.number} ${p.merged ? 'merged' : 'closed'}`, url: safeUrl(p.htmlUrl) },
    { kind: 'commit', ref: p.headSha, url: null },
  ];
  if (p.verifyRun) rows.push({ kind: 'check', ref: `verify ${p.verifyRun.id}`, url: safeUrl(p.verifyRun.htmlUrl) });
  else rows.push({ kind: 'check', ref: 'verify success', url: null });
  return rows;
}

function cloudLane(snap: CodexSnapshot, now: number): CodexLane {
  const unsupported: CodexUnsupported[] = [{ field: 'cloud_task_progress', reason: 'Codex Cloud internal task progress has no GitHub event' }];
  const bag = emptyBag();
  const issues = snap.issues;
  const prs = snap.prs;
  if (issues === null) unsupported.push({ field: 'issues', reason: 'The GitHub issue list was not read, so a [Codex Cloud] issue or codex-cloud label would be unknown' });
  const cloudIssues = (issues ?? []).filter(isCloudIssue);
  const cloudNums = new Set(cloudIssues.map((i) => i.number));
  for (const issue of cloudIssues) {
    if (issue.state === 'open') bag.assignments.push({ kind: 'issue', number: issue.number, title: clip(issue.title), url: safeUrl(issue.htmlUrl) });
  }
  const referenced = new Set<number>();
  if (prs) {
    for (const p of prs) {
      const ids = [...issueMentions(p.title), ...issueMentions(p.body)];
      if (ids.some((id) => cloudNums.has(id))) referenced.add(p.number);
    }
  } else unsupported.push({ field: 'pull_requests', reason: 'Pull requests were not read' });

  if (prs) {
    for (const p of prs) {
      if (!isCloudPull(p) || referenced.has(p.number)) continue;
      if (p.state === 'open' && !p.merged) bag.assignments.push({ kind: 'pr', number: p.number, title: clip(p.title), url: safeUrl(p.htmlUrl) });
    }
  }
  bag.sawAssignment = bag.assignments.length > 0;

  const touchActivity = (p: CodexPull, hitsIssue: boolean) => {
    if (hitsIssue) bag.activities.push({ at: p.createdAt, source: `pull_request #${p.number}${p.headRef ? ` branch ${p.headRef}` : ''} references the Codex Cloud issue` });
    const commits = snap.commits === null ? null : snap.commits[p.number];
    if (snap.commits === null || commits == null) note(bag, `commits on #${p.number} were not read`);
    else {
      for (const c of commits) {
        const opened = ms(p.createdAt);
        const t = ms(c.at);
        if (!hitsIssue && Number.isFinite(opened) && Number.isFinite(t) && t <= opened + OPEN_GRACE_MS) continue;
        bag.activities.push({ at: c.at, source: `commit ${c.sha} on #${p.number}` });
      }
    }
    const comments = snap.comments === null ? null : snap.comments[p.number];
    if (snap.comments === null || comments == null) note(bag, `comments on #${p.number} were not read`);
    else {
      for (const c of comments) {
        if (!bot(c.userLogin, c.userType) || reviewRequest(c.body)) continue;
        bag.activities.push({ at: c.at, source: `issue_comment ${c.id} by ${CODEX_BOT}` });
        commentBlockers(bag, c);
        findings(bag, c.body, c.id, null, false);
      }
    }
    const closed = p.merged || p.state === 'closed' || !!p.closedAt;
    if (p.verify === 'failure') bag.blockers.push(`verify failed on #${p.number}`);
    if (closed && p.verify === 'success') {
      markCompletion(bag, p.closedAt || p.updatedAt || p.createdAt);
      bag.evidence.push(...verifyEvidence(p));
    } else if (closed && (p.verify === 'unread' || p.verify === 'unknown')) {
      bag.evidenceUnread = `verify on #${p.number} was not read, so a ${p.merged ? 'merged' : 'closed'} pull request is not completion evidence`;
    }
    const inline = snap.reviewComments === null ? null : snap.reviewComments[p.number];
    if (inline == null) unsupported.push({ field: 'inline_findings', reason: `Inline review comments on #${p.number} were not read, so a P0 or P1 there is unknown` });
    else for (const c of inline) if (bot(c.userLogin, c.userType)) findings(bag, c.body, c.id, c.resolved, false);
  };

  for (const issue of cloudIssues) {
    const comments = snap.comments === null ? null : snap.comments[issue.number];
    if (snap.comments === null || comments == null) note(bag, `comments on issue #${issue.number} were not read`);
    else for (const c of comments) {
      if (!bot(c.userLogin, c.userType) || reviewRequest(c.body)) continue;
      bag.activities.push({ at: c.at, source: `issue_comment ${c.id} by ${CODEX_BOT}` });
      commentBlockers(bag, c);
    }
    const links = snap.links === null ? null : snap.links[issue.number];
    if (snap.links === null || links == null) note(bag, `linked branches for issue #${issue.number} were not read`);
    else for (const l of links) bag.activities.push({ at: l.at, source: `${l.source} ${l.kind} ${l.ref}` });
  }
  if (prs) for (const p of prs) {
    const hits = [...issueMentions(p.title), ...issueMentions(p.body)].some((id) => cloudNums.has(id));
    if (hits || isCloudPull(p)) touchActivity(p, hits);
  }
  if (snap.comments === null && snap.reviewComments === null && (prs === null || prs.every((p) => p.verify === 'unread'))) bag.blockersUnread = bag.blockers.length === 0;
  const none = issues === null && prs === null
    ? 'Codex Cloud issues and pull requests were not read'
    : issues === null && !bag.sawAssignment
      ? 'The GitHub issue list was not read, so Codex Cloud assignments are unknown'
      : 'No Codex Cloud issue, codex-cloud label, or Codex Cloud pull request in the GitHub read';
  return finish('cloud', 'Codex Cloud engineering', bag, dedupeUnsupported(unsupported), now, none);
}

function reviewLane(snap: CodexSnapshot, now: number): CodexLane {
  const unsupported: CodexUnsupported[] = [];
  const bag = emptyBag();
  if (snap.comments === null && snap.reviews === null) {
    return blankLane('review', 'Codex reviews', 'Review comments and reviews were not read', unsupported);
  }
  if (snap.reactions === null) unsupported.push({ field: 'eyes_reaction', reason: 'Reaction events were not read, so an eyes reaction cannot confirm that a review is running' });
  if (snap.reviewComments === null) unsupported.push({ field: 'inline_findings', reason: 'Inline review comments were not read, so P0, P1, and P2 findings are unknown' });
  const requests = new Map<number, CodexComment>();
  if (snap.comments) {
    for (const [num, list] of Object.entries(snap.comments)) {
      for (const c of list) {
        if (bot(c.userLogin, c.userType) || !reviewRequest(c.body)) continue;
        const prev = requests.get(Number(num));
        if (!prev || ms(c.at) >= ms(prev.at)) requests.set(Number(num), c);
      }
    }
  }
  const titleFor = (n: number): CodexAssignment => {
    const issue = snap.issues?.find((i) => i.number === n);
    const pr = snap.prs?.find((p) => p.number === n);
    if (pr) return { kind: 'pr', number: n, title: clip(pr.title), url: safeUrl(pr.htmlUrl) };
    if (issue) return { kind: 'issue', number: n, title: clip(issue.title), url: safeUrl(issue.htmlUrl) };
    return { kind: 'pr', number: n, title: `GitHub #${n}`, url: null };
  };
  for (const [num, req] of requests) {
    bag.assignments.push(titleFor(num));
    bag.sawAssignment = true;
    const after = (at: string) => { const t = ms(at); const r = ms(req.at); return Number.isFinite(t) && Number.isFinite(r) && t >= r; };
    if (snap.reactions === null) {
      if (req.eyes != null && req.eyes > 0) note(bag, `eyes count on comment ${req.id} has no actor, so it is not a confirmed Codex reaction`);
    } else {
      const eyes = snap.reactions.find((r) => r.commentId === req.id && r.content === 'eyes' && bot(r.userLogin, r.userType) && after(r.at));
      if (eyes) bag.activities.push({ at: eyes.at, source: `reaction eyes on comment ${req.id}` });
    }
    const list = snap.comments?.[num] ?? [];
    for (const c of list) {
      if (!bot(c.userLogin, c.userType) || !after(c.at) || c.id === req.id) continue;
      commentBlockers(bag, c);
      if (reviewStarted(c.body)) bag.activities.push({ at: c.at, source: `issue_comment ${c.id} review started` });
      const marker = reviewMarker(c.body);
      if (marker && marker !== 'invalid' && (marker.status === 'running' || marker.status === 'in_progress')) bag.activities.push({ at: c.at, source: `issue_comment ${c.id} review ${marker.status}` });
      if (marker && marker !== 'invalid' && marker.status === 'completed') {
        markCompletion(bag, c.at);
        bag.evidence.push({ kind: 'review', ref: `comment ${c.id}`, url: safeUrl(c.htmlUrl) });
        if (marker.sha) bag.evidence.push({ kind: 'commit', ref: marker.sha, url: null });
      }
      findings(bag, c.body, c.id, null, true);
    }
    const reviews = snap.reviews === null ? null : snap.reviews[num];
    if (snap.reviews === null) unsupported.push({ field: 'review_id', reason: `Pull request reviews were not read for #${num}, so a review id is unknown unless the summary comment is enough` });
    else if (reviews) for (const r of reviews) {
      if (!bot(r.userLogin, r.userType) || !after(r.at)) continue;
      const marker = reviewMarker(r.body);
      if (marker && marker !== 'invalid' && (marker.status === 'running' || marker.status === 'in_progress')) bag.activities.push({ at: r.at, source: `pull_request_review ${r.id} ${marker.status}` });
      if ((marker && marker !== 'invalid' && marker.status === 'completed') || /review completed/i.test(r.body)) {
        markCompletion(bag, r.at);
        bag.evidence.push({ kind: 'review', ref: `review ${r.id}`, url: safeUrl(r.htmlUrl) });
        const sha = marker && marker !== 'invalid' && marker.sha ? marker.sha : r.commitSha;
        if (sha) bag.evidence.push({ kind: 'commit', ref: sha, url: null });
      }
      findings(bag, r.body, r.id, null, true);
    }
    const inline = snap.reviewComments === null ? null : snap.reviewComments[num];
    if (inline) for (const c of inline) {
      if (!bot(c.userLogin, c.userType) || !after(c.at)) continue;
      findings(bag, c.body, c.id, c.resolved, true);
    }
    const pr = snap.prs?.find((p) => p.number === num);
    if (pr?.verify === 'failure') bag.blockers.push(`verify failed on #${num}`);
  }
  if (snap.comments === null) bag.blockersUnread = true;
  const none = snap.comments === null ? 'Review comments were not read' : 'No @codex review request in the comments that were read';
  return finish('review', 'Codex reviews', bag, dedupeUnsupported(unsupported), now, none);
}

const LOCAL_IGNORE = new Set([CODEX_BOT, 'vercel[bot]', 'github-actions[bot]']);

function localLane(snap: CodexSnapshot, now: number): CodexLane {
  const unsupported: CodexUnsupported[] = [{ field: 'in_progress', reason: 'Local Codex in-progress state has no GitHub event. Only a later commit, push, or comment on the assigned PR is visible, and the actor login is not a separate Codex identity.' }];
  const bag = emptyBag();
  if (snap.issues === null && snap.prs === null && snap.comments === null) {
    return blankLane('local', 'Local Codex', 'Local Codex assignments were not read', unsupported);
  }
  const assignedAt = new Map<number, number>();
  const consider = (kind: 'issue' | 'pr', number: number, title: string, url: string | null, body: string | null, at: string) => {
    if (!localAssignment(body)) return;
    bag.assignments.push({ kind, number, title: clip(title), url: safeUrl(url) });
    const t = ms(at);
    const prev = assignedAt.get(number) ?? Infinity;
    if (Number.isFinite(t) && t < prev) assignedAt.set(number, t);
    bag.sawAssignment = true;
  };
  if (snap.localIssues === null) unsupported.push({ field: 'issue_bodies', reason: 'Issue bodies were not searched for a Local Codex owner line. The Codex Cloud issue list is not that search.' });
  else for (const i of snap.localIssues) consider('issue', i.number, i.title, i.htmlUrl, i.body, i.createdAt);
  if (snap.prs === null) unsupported.push({ field: 'pull_requests', reason: 'Pull request bodies were not read for a Local Codex owner line' });
  else for (const p of snap.prs) consider('pr', p.number, p.title, p.htmlUrl, p.body, p.createdAt);
  if (snap.comments) for (const [num, list] of Object.entries(snap.comments)) {
    for (const c of list) if (localAssignment(c.body)) {
      consider(snap.prs?.some((p) => p.number === Number(num)) ? 'pr' : 'issue', Number(num), `GitHub #${num}`, c.htmlUrl, c.body, c.at);
    }
  } else unsupported.push({ field: 'comments', reason: 'Comments were not read for a Local Codex assignment' });

  // One assignment per number (body and a later comment can both match).
  const seen = new Set<string>();
  bag.assignments = bag.assignments.filter((a) => { const k = `${a.kind}:${a.number}`; if (seen.has(k)) return false; seen.add(k); return true; });

  for (const a of bag.assignments) {
    const since = assignedAt.get(a.number) ?? -Infinity;
    const comments = snap.comments === null ? null : snap.comments[a.number];
    if (snap.comments === null || comments == null) note(bag, `comments on #${a.number} were not read`);
    else for (const c of comments) {
      if (ms(c.at) <= since) continue;
      if (localAssignment(c.body) && ms(c.at) === since) continue;
      // Usage-limit replies from the connector are blockers. LOCAL_IGNORE must not drop them.
      if (usageLimit(c.body) && (bot(c.userLogin, c.userType) || c.userLogin === 'cursor[bot]')) {
        bag.blockers.push(`usage limit reply on comment ${c.id}`);
        continue;
      }
      if (reviewRequest(c.body) || LOCAL_IGNORE.has(c.userLogin)) continue;
      bag.activities.push({ at: c.at, source: `issue_comment ${c.id} by ${c.userLogin || 'unknown actor'}` });
      const sha = c.body.match(/\b([0-9a-f]{40})\b/i)?.[1];
      if (sha) bag.evidence.push({ kind: 'commit', ref: sha, url: safeUrl(c.htmlUrl) });
    }
    const commits = snap.commits === null ? null : snap.commits[a.number];
    if (snap.commits === null || commits == null) note(bag, `commits on #${a.number} were not read`);
    else for (const c of commits) if (ms(c.at) > since) {
      bag.activities.push({ at: c.at, source: `commit ${c.sha} on #${a.number}${c.authorLogin ? ` by ${c.authorLogin}` : ''}` });
      bag.evidence.push({ kind: 'commit', ref: c.sha, url: safeUrl(c.htmlUrl) });
    }
    const links = snap.links === null ? null : snap.links[a.number];
    if (links) for (const l of links) if (ms(l.at) > since) bag.activities.push({ at: l.at, source: `${l.source} ${l.kind} ${l.ref}` });
    const pr = snap.prs?.find((p) => p.number === a.number);
    if (pr?.verify === 'failure') bag.blockers.push(`verify failed on #${a.number}`);
    if (pr?.verify === 'success' && pr.verifyRun) bag.evidence.push({ kind: 'check', ref: `verify ${pr.verifyRun.id}`, url: safeUrl(pr.verifyRun.htmlUrl) });
    else if (pr && (pr.verify === 'unread' || pr.verify === 'unknown')) bag.evidenceUnread = bag.evidence.length ? null : `verify on #${a.number} was not read`;
  }
  const none = snap.localIssues === null
    ? 'Issue bodies were not searched for Local Codex. A Codex Cloud issue list is not that scan.'
    : 'No Local Codex assignment (Owner: Local Codex, or assigned to local Codex) in the GitHub text that was read';
  return finish('local', 'Local Codex', bag, dedupeUnsupported(unsupported), now, bag.sawAssignment ? 'Assigned. No confirmed activity event yet.' : none);
}

function dedupeUnsupported(rows: CodexUnsupported[]): CodexUnsupported[] {
  const seen = new Set<string>();
  return rows.filter((r) => { if (seen.has(r.field + r.reason)) return false; seen.add(r.field + r.reason); return true; });
}

export function deriveCodexLanes(snap: CodexSnapshot | null, unreadReason = 'Codex events were not read'): CodexStation {
  if (!snap) {
    const lanes = [
      blankLane('cloud', 'Codex Cloud engineering', unreadReason, [{ field: 'cloud_task_progress', reason: 'Codex Cloud internal task progress has no GitHub event' }]),
      blankLane('review', 'Codex reviews', unreadReason, []),
      blankLane('local', 'Local Codex', unreadReason, [{ field: 'in_progress', reason: 'Local Codex in-progress state has no GitHub event' }]),
    ];
    return { rollup: 'unknown', lanes };
  }
  const now = ms(snap.now);
  const lanes = [cloudLane(snap, now), reviewLane(snap, now), localLane(snap, now)];
  const rollup = lanes.reduce<CodexLaneState>((best, lane) => (RANK[lane.state] > RANK[best] ? lane.state : best), 'unknown');
  return { rollup, lanes };
}

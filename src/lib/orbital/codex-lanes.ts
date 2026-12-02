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
  /**
   * Numbers whose comment, commit, or review list was cut off by the page cap.
   * Those items stay unknown. A partial first page is not a state.
   */
  incomplete?: { comments: number[]; commits: number[]; reviews?: number[]; reviewComments?: number[] };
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
function reviewSubject(requestBody: string): 'code_review' | 'security_review' {
  return reviewRequest(requestBody) && /\bsecurity\s+review\b/i.test(requestBody) ? 'security_review' : 'code_review';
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
/** A connector review summary is review-lane traffic, not Cloud engineering activity. */
function reviewReply(body: string): boolean {
  return reviewMarker(body) != null || reviewStarted(body) || /review completed/i.test(body);
}
function reviewMarker(body: string, subject: 'code_review' | 'security_review' = 'code_review'): ReviewMarker | 'invalid' | null {
  const all = [...body.matchAll(MARKER)];
  if (!all.length) return null;
  if (all.length !== 1) return 'invalid';
  try {
    const j = JSON.parse(all[0]![1]!) as { code_review?: { status?: unknown; commit_sha?: unknown; has_unresolved_findings?: unknown }; security_review?: { status?: unknown; commit_sha?: unknown; has_unresolved_findings?: unknown } };
    const cr = j[subject];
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

/** One assignment, or a closed item that can only contribute evidence. Completion does not leak onto another item. */
interface Item {
  assignment: CodexAssignment | null;
  open: boolean;
  activities: CodexActivity[];
  completionMs: number;
  evidence: CodexEvidence[];
  blockers: string[];
  activityUnread: string | null;
  evidenceUnread: string | null;
}

function newItem(assignment: CodexAssignment | null, open: boolean): Item {
  return { assignment: open ? assignment : null, open, activities: [], completionMs: NaN, evidence: [], blockers: [], activityUnread: null, evidenceUnread: null };
}

function completeItem(item: Item, at: string) {
  const t = ms(at);
  if (Number.isFinite(t) && !(t < item.completionMs)) item.completionMs = t;
}

function noteItem(item: Item, field: string | null) {
  if (field && !item.activityUnread) item.activityUnread = field;
}

function prIsOpen(p: { state: string; merged: boolean; closedAt: string | null }): boolean {
  return p.state === 'open' && !p.merged && !p.closedAt;
}

/** One GitHub list page. Issue comments are newest-first. 100 is the API maximum. */
export const GITHUB_LIST_PAGE = 100;
export function newestCommentQuery(): string {
  return `per_page=${GITHUB_LIST_PAGE}&sort=created&direction=desc`;
}
/** Oldest-first GitHub list page. 100 is the API maximum. Commits, reviews, and inline comments share it. */
function oldestFirstListQuery(): string {
  return `per_page=${GITHUB_LIST_PAGE}`;
}
export function commitListQuery(): string {
  return oldestFirstListQuery();
}
export function reviewListQuery(): string {
  return oldestFirstListQuery();
}
export function reviewCommentListQuery(): string {
  return oldestFirstListQuery();
}
/** True when the next page is also the last page, so one more request covers the list. */
export function nextPageIsLast(link: string | null | undefined): boolean {
  if (!link) return false;
  const next = link.match(/<([^>]+)>;\s*rel="next"/i)?.[1];
  const last = link.match(/<([^>]+)>;\s*rel="last"/i)?.[1];
  return !!next && next === last;
}
/** A `rel="next"` link means this page is not the whole collection. */
export function pageIsComplete(link: string | null | undefined): boolean {
  if (!link) return true;
  return !/rel="next"/i.test(link);
}
/** Path from a Link header `rel="last"` (the newest commit page when order is oldest-first). */
export function lastPagePath(link: string | null | undefined): string | null {
  if (!link) return null;
  const m = link.match(/<([^>]+)>;\s*rel="last"/i);
  if (!m) return null;
  try {
    const u = new URL(m[1]!);
    return `${u.pathname.replace(/^\//, '')}${u.search}`;
  } catch { return null; }
}
function readCutOff(snap: CodexSnapshot, n: number): boolean {
  const inc = snap.incomplete;
  if (!inc) return false;
  return inc.comments.includes(n) || inc.commits.includes(n);
}
function reviewListCutOff(snap: CodexSnapshot, n: number): boolean {
  return !!snap.incomplete?.reviews?.includes(n);
}
function inlineListCutOff(snap: CodexSnapshot, n: number): boolean {
  return !!snap.incomplete?.reviewComments?.includes(n);
}

/** Pull requests whose commits, reviews, and inline comments the gather should read. Local Codex assignments are included, or their later commits never reach the lane. */
export function detailPullNumbers(pulls: Array<Pick<CodexPull, 'number' | 'body' | 'headRef' | 'authorLogin' | 'authorType' | 'title' | 'updatedAt'>>, comments: Record<number, Array<{ body: string }>> | null, cloudIssueNumbers: Iterable<number>, cap: number): number[] {
  const cloud = new Set(cloudIssueNumbers);
  const ranked = [...pulls].sort((a, b) => Number(isCloudPull(b)) - Number(isCloudPull(a)) || b.updatedAt.localeCompare(a.updatedAt));
  const detail: number[] = [];
  const add = (n: number) => { if (pulls.some((p) => p.number === n) && !detail.includes(n) && detail.length < cap) detail.push(n); };
  for (const p of ranked) if (localAssignment(p.body)) add(p.number);
  if (comments) for (const p of ranked) if (comments[p.number]?.some((c) => localAssignment(c.body))) add(p.number);
  for (const p of ranked) if (isCloudPull(p)) add(p.number);
  if (comments) for (const [n, list] of Object.entries(comments)) if (list.some((c) => reviewRequest(c.body))) add(Number(n));
  for (const p of ranked) if (issueMentions(`${p.title}\n${p.body ?? ''}`).some((id) => cloud.has(id))) add(p.number);
  return detail;
}

function openItemState(item: Item, now: number): 'working' | 'assigned' | 'blocked' | 'unknown' {
  if (!item.open || !item.assignment) return 'unknown';
  if (item.blockers.length) return 'blocked';
  const activity = latest(item.activities);
  const at = activity ? ms(activity.at) : NaN;
  // Only this assignment's completion can suppress its own activity.
  const working = !!activity && fresh(activity.at, now) && !(Number.isFinite(item.completionMs) && at <= item.completionMs);
  if (working) return 'working';
  return 'assigned';
}

const OPEN_RANK = { blocked: 4, working: 3, assigned: 2, unknown: 1 } as const;

function rollupLane(id: CodexLaneId, name: string, items: Item[], unsupported: CodexUnsupported[], now: number, noneReason: string, blockersUnread: boolean, blockerReason = 'blocker sources were not read'): CodexLane {
  const evidenceRows = dedupeEvidence(items.flatMap((i) => i.evidence));
  const evidenceUnread = items.map((i) => i.evidenceUnread).find((r) => r) ?? null;
  const open = items.filter((i) => i.open && i.assignment);
  const ranked = open.map((i) => ({ i, s: openItemState(i, now) }));
  const best = ranked.reduce<(typeof ranked)[number] | null>((b, x) => (!b || OPEN_RANK[x.s] > OPEN_RANK[b.s] ? x : b), null);
  const completed = items.some((i) => Number.isFinite(i.completionMs) || i.evidence.length);
  let state: CodexLaneState = 'unknown';
  if (best && best.s !== 'unknown') state = best.s;
  else if (completed) state = 'inactive';
  const blockers = [...new Set(open.flatMap((i) => i.blockers))];
  const focus = ranked.filter((x) => x.s === state);
  const activity = latest(focus.flatMap((x) => x.i.activities));
  const activityUnread = open.find((i) => i.activityUnread && !i.activities.length)?.activityUnread ?? null;
  const activityField: CodexActivity | null | CodexUnknown = activity ?? (state === 'assigned' && activityUnread ? unk(activityUnread) : null);
  const evidence: CodexEvidence[] | CodexUnknown = evidenceRows.length ? evidenceRows : evidenceUnread ? unk(evidenceUnread) : [];
  const blockerField: string[] | CodexUnknown = blockers.length ? blockers : blockersUnread ? unk(blockerReason) : [];
  const reason = state === 'unknown' ? noneReason
    : state === 'blocked' ? `Blocked. ${blockers[0]}`
    : state === 'working' && activity ? `Confirmed activity: ${activity.source}`
    : state === 'assigned' && activityField && typeof activityField === 'object' && 'unknown' in activityField ? `Assigned. Activity is unknown. ${activityField.reason}`
    : state === 'assigned' && open.some((i) => Number.isFinite(i.completionMs)) ? 'Assigned. Completion evidence is on the lane. This is not in-progress work.'
    : state === 'assigned' && activity ? `Assigned. Last confirmed activity is older than ${WORKING_WINDOW_MS / 60_000} minutes: ${activity.source}`
    : state === 'assigned' ? 'Assigned. No confirmed activity event yet.'
    : state === 'inactive' ? 'No active assignment. Completion evidence is on the lane. This is not in-progress work.'
    : noneReason;
  return { id, name, state, reason, assignments: open.map((i) => i.assignment!), activity: activityField, blockers: blockerField, evidence, unsupported };
}

function findings(item: Item, body: string, id: number, resolved: boolean | null, evidence: boolean) {
  if (!item.open) return;
  if (resolved === true) return;
  const res = resolved === null ? ' (resolution not read)' : '';
  for (const sev of severities(body)) {
    if (sev === 'P0' || sev === 'P1') item.blockers.push(`${sev} on review comment ${id}${res}`);
    else if (evidence) item.evidence.push({ kind: 'review', ref: `${sev} comment ${id}`, url: null });
  }
}

function commentBlockers(item: Item, c: CodexComment) {
  if (!item.open || !bot(c.userLogin, c.userType)) return;
  if (usageLimit(c.body)) item.blockers.push(`usage limit reply on comment ${c.id}`);
  else if (notConnected(c.body)) item.blockers.push(`Codex connector is not connected (comment ${c.id})`);
}
/** Every blocker a pull request can put on an open Cloud issue. Closed pull requests contribute none of them. */
function openPullBlockers(item: Item, p: CodexPull, comments: CodexComment[] | null, inline: CodexReviewComment[] | null) {
  if (!prIsOpen(p) || !item.open) return;
  if (p.verify === 'failure') item.blockers.push(`verify failed on #${p.number}`);
  if (comments) for (const c of comments) {
    if (!bot(c.userLogin, c.userType) || reviewRequest(c.body) || reviewReply(c.body)) continue;
    commentBlockers(item, c);
    findings(item, c.body, c.id, null, false);
  }
  if (inline) for (const c of inline) if (bot(c.userLogin, c.userType)) findings(item, c.body, c.id, c.resolved, false);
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
  const items = new Map<string, Item>();
  const issues = snap.issues;
  const prs = snap.prs;
  if (issues === null) unsupported.push({ field: 'issues', reason: 'The GitHub issue list was not read, so a [Codex Cloud] issue or codex-cloud label would be unknown' });
  const cloudIssues = (issues ?? []).filter(isCloudIssue);
  const cloudNums = new Set(cloudIssues.map((i) => i.number));
  const issueItem = (issue: CodexIssue): Item => {
    const key = `issue:${issue.number}`;
    let item = items.get(key);
    if (!item) {
      const open = issue.state === 'open';
      item = newItem(open ? { kind: 'issue', number: issue.number, title: clip(issue.title), url: safeUrl(issue.htmlUrl) } : null, open);
      items.set(key, item);
    }
    return item;
  };
  const prItem = (p: CodexPull): Item => {
    const key = `pr:${p.number}`;
    let item = items.get(key);
    if (!item) {
      item = newItem(prIsOpen(p) ? { kind: 'pr', number: p.number, title: clip(p.title), url: safeUrl(p.htmlUrl) } : null, prIsOpen(p));
      items.set(key, item);
    }
    return item;
  };
  for (const issue of cloudIssues) if (issue.state === 'open') issueItem(issue);
  const referenced = new Set<number>();
  if (prs) {
    for (const p of prs) {
      const mentioned = issueMentions(`${p.title}\n${p.body ?? ''}`).filter((id) => cloudNums.has(id));
      if (mentioned.some((id) => cloudIssues.find((i) => i.number === id)?.state === 'open')) referenced.add(p.number);
    }
  } else unsupported.push({ field: 'pull_requests', reason: 'Pull requests were not read' });
  if (prs) for (const p of prs) if (isCloudPull(p) && !referenced.has(p.number)) prItem(p);

  const targetsFor = (p: CodexPull, hitsOpenIssue: boolean): Item[] => {
    const ids = issueMentions(`${p.title}\n${p.body ?? ''}`).filter((id) => cloudNums.has(id));
    const found = ids.map((id) => cloudIssues.find((i) => i.number === id)).filter((i): i is CodexIssue => !!i);
    const openFound = found.filter((i) => i.state === 'open');
    if (hitsOpenIssue && openFound.length) return openFound.map(issueItem);
    // An open Cloud pull request stays current work even when every issue it names is closed.
    if (prIsOpen(p) && isCloudPull(p)) return [prItem(p)];
    const closedFound = found.filter((i) => i.state !== 'open');
    return closedFound.length ? closedFound.map(issueItem) : [prItem(p)];
  };
  const sawComplete = new Set<Item>();
  let findingsUnread = false;
  const dropUnread = (item: Item) => {
    item.open = false;
    item.assignment = null;
    item.blockers = [];
    item.activities = [];
    item.evidence = [];
    item.completionMs = NaN;
    item.activityUnread = null;
    item.evidenceUnread = null;
  };
  const touch = (p: CodexPull, hitsIssue: boolean) => {
    const targets = targetsFor(p, hitsIssue);
    // A cut-off list drops only this pull request. A shared issue stays until no complete read remains.
    if (readCutOff(snap, p.number)) return;
    for (const item of targets) sawComplete.add(item);
    const comments = snap.comments === null ? null : snap.comments[p.number];
    if (prIsOpen(p)) {
      if (hitsIssue) for (const item of targets) item.activities.push({ at: p.createdAt, source: `pull_request #${p.number}${p.headRef ? ` branch ${p.headRef}` : ''} references the Codex Cloud issue` });
      const commits = snap.commits === null ? null : snap.commits[p.number];
      if (snap.commits === null || commits == null) for (const item of targets) noteItem(item, `commits on #${p.number} were not read`);
      else for (const c of commits) {
        const opened = ms(p.createdAt);
        const t = ms(c.at);
        if (!hitsIssue && Number.isFinite(opened) && Number.isFinite(t) && t <= opened + OPEN_GRACE_MS) continue;
        for (const item of targets) item.activities.push({ at: c.at, source: `commit ${c.sha} on #${p.number}` });
      }
      if (snap.comments === null || comments == null) for (const item of targets) noteItem(item, `comments on #${p.number} were not read`);
      else for (const c of comments) {
        if (!bot(c.userLogin, c.userType) || reviewRequest(c.body) || reviewReply(c.body)) continue;
        for (const item of targets) item.activities.push({ at: c.at, source: `issue_comment ${c.id} by ${CODEX_BOT}` });
      }
    }
    const closed = p.merged || p.state === 'closed' || !!p.closedAt;
    for (const item of targets) {
      if (closed && p.verify === 'success') {
        completeItem(item, p.closedAt || p.updatedAt || p.createdAt);
        item.evidence.push(...verifyEvidence(p));
      } else if (closed && (p.verify === 'unread' || p.verify === 'unknown')) item.evidenceUnread = `verify on #${p.number} was not read, so a ${p.merged ? 'merged' : 'closed'} pull request is not completion evidence`;
    }
    const inlineCut = prIsOpen(p) && inlineListCutOff(snap, p.number);
    if (inlineCut) findingsUnread = true;
    const inline = inlineCut || snap.reviewComments === null ? null : snap.reviewComments[p.number];
    if (!inlineCut && inline == null) unsupported.push({ field: 'inline_findings', reason: `Inline review comments on #${p.number} were not read, so a P0 or P1 there is unknown` });
    for (const item of targets) openPullBlockers(item, p, comments, inline);
  };
  for (const issue of cloudIssues) {
    if (issue.state !== 'open') continue;
    const item = issueItem(issue);
    if (readCutOff(snap, issue.number)) continue;
    sawComplete.add(item);
    const comments = snap.comments === null ? null : snap.comments[issue.number];
    if (snap.comments === null || comments == null) noteItem(item, `comments on issue #${issue.number} were not read`);
    else for (const c of comments) {
      if (!bot(c.userLogin, c.userType) || reviewRequest(c.body) || reviewReply(c.body)) continue;
      item.activities.push({ at: c.at, source: `issue_comment ${c.id} by ${CODEX_BOT}` });
      commentBlockers(item, c);
    }
    const links = snap.links === null ? null : snap.links[issue.number];
    if (snap.links === null || links == null) noteItem(item, `linked branches for issue #${issue.number} were not read`);
    else for (const l of links) item.activities.push({ at: l.at, source: `${l.source} ${l.kind} ${l.ref}` });
  }
  if (prs) for (const p of prs) {
    const mentioned = issueMentions(`${p.title}\n${p.body ?? ''}`).filter((id) => cloudNums.has(id));
    const hitsOpen = mentioned.some((id) => cloudIssues.find((i) => i.number === id)?.state === 'open');
    if (hitsOpen || isCloudPull(p) || mentioned.length) touch(p, hitsOpen);
  }
  for (const item of items.values()) if (!sawComplete.has(item)) dropUnread(item);
  const blockersUnread = findingsUnread || (snap.comments === null && snap.reviewComments === null && (prs === null || prs.every((p) => p.verify === 'unread')));
  const openCount = [...items.values()].filter((i) => i.open && i.assignment).length;
  const none = issues === null && prs === null
    ? 'Codex Cloud issues and pull requests were not read'
    : issues === null && !openCount
      ? 'The GitHub issue list was not read, so Codex Cloud assignments are unknown'
      : 'No Codex Cloud issue, codex-cloud label, or Codex Cloud pull request in the GitHub read';
  return rollupLane('cloud', 'Codex Cloud engineering', [...items.values()], dedupeUnsupported(unsupported), now, none, blockersUnread, findingsUnread ? 'Inline review comments were cut off, so a P0 or P1 is unknown' : 'blocker sources were not read');
}

function reviewLane(snap: CodexSnapshot, now: number): CodexLane {
  const unsupported: CodexUnsupported[] = [];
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
  const items: Item[] = [];
  let reviewsCutOff = false;
  let inlineUnread = false;
  for (const [num, req] of requests) {
    if (readCutOff(snap, num)) { items.push(newItem(null, false)); continue; }
    if (reviewListCutOff(snap, num)) {
      reviewsCutOff = true;
      const pr = snap.prs?.find((p) => p.number === num);
      const issue = snap.issues?.find((i) => i.number === num);
      const open = pr ? prIsOpen(pr) : issue ? issue.state === 'open' : true;
      const item = newItem(titleFor(num), open);
      const after = (at: string) => { const t = ms(at); const r = ms(req.at); return Number.isFinite(t) && Number.isFinite(r) && t >= r; };
      for (const c of snap.comments?.[num] ?? []) {
        if (!bot(c.userLogin, c.userType) || !after(c.at) || c.id === req.id) continue;
        commentBlockers(item, c);
        const marker = reviewMarker(c.body, reviewSubject(req.body));
        if (marker && marker !== 'invalid' && marker.status === 'completed') {
          completeItem(item, c.at);
          item.evidence.push({ kind: 'review', ref: `comment ${c.id}`, url: safeUrl(c.htmlUrl) });
          if (marker.sha) item.evidence.push({ kind: 'commit', ref: marker.sha, url: null });
        }
        findings(item, c.body, c.id, null, true);
      }
      if (pr?.verify === 'failure' && item.open) item.blockers.push(`verify failed on #${num}`);
      const seen = Number.isFinite(item.completionMs) || item.blockers.length > 0 || item.evidence.length > 0;
      items.push(seen ? item : newItem(null, false));
      continue;
    }
    const pr = snap.prs?.find((p) => p.number === num);
    const issue = snap.issues?.find((i) => i.number === num);
    const open = pr ? prIsOpen(pr) : issue ? issue.state === 'open' : true;
    const item = newItem(titleFor(num), open);
    items.push(item);
    const after = (at: string) => { const t = ms(at); const r = ms(req.at); return Number.isFinite(t) && Number.isFinite(r) && t >= r; };
    if (snap.reactions === null) {
      if (req.eyes != null && req.eyes > 0) noteItem(item, `eyes count on comment ${req.id} has no actor, so it is not a confirmed Codex reaction`);
    } else {
      const eyes = snap.reactions.find((r) => r.commentId === req.id && r.content === 'eyes' && bot(r.userLogin, r.userType) && after(r.at));
      if (eyes) item.activities.push({ at: eyes.at, source: `reaction eyes on comment ${req.id}` });
    }
    const list = snap.comments?.[num] ?? [];
    for (const c of list) {
      if (!bot(c.userLogin, c.userType) || !after(c.at) || c.id === req.id) continue;
      commentBlockers(item, c);
      if (reviewStarted(c.body)) item.activities.push({ at: c.at, source: `issue_comment ${c.id} review started` });
      const marker = reviewMarker(c.body, reviewSubject(req.body));
      if (marker && marker !== 'invalid' && (marker.status === 'running' || marker.status === 'in_progress')) item.activities.push({ at: c.at, source: `issue_comment ${c.id} review ${marker.status}` });
      if (marker && marker !== 'invalid' && marker.status === 'completed') {
        completeItem(item, c.at);
        item.evidence.push({ kind: 'review', ref: `comment ${c.id}`, url: safeUrl(c.htmlUrl) });
        if (marker.sha) item.evidence.push({ kind: 'commit', ref: marker.sha, url: null });
      }
      findings(item, c.body, c.id, null, true);
    }
    const reviews = snap.reviews === null ? null : snap.reviews[num];
    if (snap.reviews === null) unsupported.push({ field: 'review_id', reason: `Pull request reviews were not read for #${num}, so a review id is unknown unless the summary comment is enough` });
    else if (reviews) for (const r of reviews) {
      if (!bot(r.userLogin, r.userType) || !after(r.at)) continue;
      const marker = reviewMarker(r.body, reviewSubject(req.body));
      if (marker && marker !== 'invalid' && (marker.status === 'running' || marker.status === 'in_progress')) item.activities.push({ at: r.at, source: `pull_request_review ${r.id} ${marker.status}` });
      if ((marker && marker !== 'invalid' && marker.status === 'completed') || /review completed/i.test(r.body)) {
        completeItem(item, r.at);
        item.evidence.push({ kind: 'review', ref: `review ${r.id}`, url: safeUrl(r.htmlUrl) });
        const sha = marker && marker !== 'invalid' && marker.sha ? marker.sha : r.commitSha;
        if (sha) item.evidence.push({ kind: 'commit', ref: sha, url: null });
      }
      findings(item, r.body, r.id, null, true);
    }
    const inlineCut = inlineListCutOff(snap, num);
    if (inlineCut && open) inlineUnread = true;
    const inline = inlineCut || snap.reviewComments === null ? null : snap.reviewComments[num];
    if (inline) for (const c of inline) {
      if (!bot(c.userLogin, c.userType) || !after(c.at)) continue;
      findings(item, c.body, c.id, c.resolved, true);
    }
    if (pr?.verify === 'failure' && item.open) item.blockers.push(`verify failed on #${num}`);
  }
  const none = snap.comments === null ? 'Review comments were not read'
    : reviewsCutOff ? 'Pull request reviews were cut off, so the review lane is unknown'
    : 'No @codex review request in the comments that were read';
  return rollupLane('review', 'Codex reviews', items, dedupeUnsupported(unsupported), now, none, snap.comments === null || inlineUnread, inlineUnread ? 'Inline review comments were cut off, so a P0 or P1 is unknown' : 'blocker sources were not read');
}

const LOCAL_IGNORE = new Set([CODEX_BOT, 'vercel[bot]', 'github-actions[bot]']);

function localLane(snap: CodexSnapshot, now: number): CodexLane {
  const unsupported: CodexUnsupported[] = [{ field: 'in_progress', reason: 'Local Codex in-progress state has no GitHub event. Only a later commit, push, or comment on the assigned PR is visible, and the actor login is not a separate Codex identity.' }];
  if (snap.issues === null && snap.prs === null && snap.comments === null && snap.localIssues === null) {
    return blankLane('local', 'Local Codex', 'Local Codex assignments were not read', unsupported);
  }
  const items = new Map<string, Item>();
  const closedEvidence = (p: CodexPull) => {
    if (prIsOpen(p)) return;
    const key = `closed:${p.number}`;
    if (items.has(key)) return;
    const item = newItem(null, false);
    if ((p.merged || p.state === 'closed' || p.closedAt) && p.verify === 'success') {
      completeItem(item, p.closedAt || p.updatedAt || p.createdAt);
      item.evidence.push(...verifyEvidence(p));
    }
    items.set(key, item);
  };
  const consider = (kind: 'issue' | 'pr', number: number, title: string, url: string | null, body: string | null, at: string) => {
    if (!localAssignment(body)) return;
    if (kind === 'pr') {
      const p = snap.prs?.find((x) => x.number === number);
      if (p && !prIsOpen(p)) { closedEvidence(p); return; }
    }
    if (readCutOff(snap, number)) return;
    if (kind === 'issue') {
      const issue = snap.localIssues?.find((x) => x.number === number) ?? snap.issues?.find((x) => x.number === number);
      if (issue && issue.state !== 'open') return;
    }
    const key = `${kind}:${number}`;
    const prev = items.get(key);
    const t = ms(at);
    if (prev) return;
    const item = newItem({ kind, number, title: clip(title), url: safeUrl(url) }, true);
    items.set(key, item);
    const since = t;
    const comments = snap.comments === null ? null : snap.comments[number];
    if (snap.comments === null || comments == null) noteItem(item, `comments on #${number} were not read`);
    else for (const c of comments) {
      if (ms(c.at) <= since) continue;
      if (localAssignment(c.body) && ms(c.at) === since) continue;
      if (usageLimit(c.body) && (bot(c.userLogin, c.userType) || c.userLogin === 'cursor[bot]')) {
        item.blockers.push(`usage limit reply on comment ${c.id}`);
        continue;
      }
      if (reviewRequest(c.body) || LOCAL_IGNORE.has(c.userLogin)) continue;
      item.activities.push({ at: c.at, source: `issue_comment ${c.id} by ${c.userLogin || 'unknown actor'}` });
      const sha = c.body.match(/\b([0-9a-f]{40})\b/i)?.[1];
      if (sha) item.evidence.push({ kind: 'commit', ref: sha, url: safeUrl(c.htmlUrl) });
    }
    const commits = snap.commits === null ? null : snap.commits[number];
    if (snap.commits === null || commits == null) noteItem(item, `commits on #${number} were not read`);
    else for (const c of commits) if (ms(c.at) > since) {
      item.activities.push({ at: c.at, source: `commit ${c.sha} on #${number}${c.authorLogin ? ` by ${c.authorLogin}` : ''}` });
      item.evidence.push({ kind: 'commit', ref: c.sha, url: safeUrl(c.htmlUrl) });
    }
    const links = snap.links === null ? null : snap.links[number];
    if (links) for (const l of links) if (ms(l.at) > since) item.activities.push({ at: l.at, source: `${l.source} ${l.kind} ${l.ref}` });
    const pr = snap.prs?.find((p) => p.number === number);
    if (pr?.verify === 'failure') item.blockers.push(`verify failed on #${number}`);
    if (pr?.verify === 'success' && pr.verifyRun) item.evidence.push({ kind: 'check', ref: `verify ${pr.verifyRun.id}`, url: safeUrl(pr.verifyRun.htmlUrl) });
    else if (pr && (pr.verify === 'unread' || pr.verify === 'unknown')) item.evidenceUnread = item.evidence.length ? null : `verify on #${number} was not read`;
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
  const none = snap.localIssues === null
    ? 'Issue bodies were not searched for Local Codex. A Codex Cloud issue list is not that scan.'
    : 'No Local Codex assignment (Owner: Local Codex, or assigned to local Codex) in the GitHub text that was read';
  return rollupLane('local', 'Local Codex', [...items.values()], dedupeUnsupported(unsupported), now, none, false);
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

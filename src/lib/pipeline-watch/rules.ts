/**
 * Pipeline watcher: the rules. Pure and unit-tested; scripts/pipeline-watch/watch.ts wires gh to them.
 *
 * The watcher looks only at the gaps BETWEEN agents, where work stalls without anyone noticing:
 *   ready-unreviewed      a PR in a reviewer lane has had no review at its current head for too long
 *   no-lane-label         a ready PR has no `lane:*` label, so no reviewer is expected to pick it up
 *   required-change-open  a review asked for changes and neither a push nor a new handoff has answered it
 *   codex-unresolved      Codex Cloud reviewed the CURRENT head, reports unresolved findings, and nothing has answered them
 * Production serving main and stale-PR triage already have their own monitors (#2891). Nothing here calls a model.
 *
 * Only PRs that have entered the pipeline are watched: not a draft, updated recently, no `no-watch` label, and either
 * carrying a lane label or a "Max —" handoff comment. The old backlog is deliberately out of scope.
 *
 * Every agent writes as one GitHub account, so a review is recognised by what it says, not who wrote it: a comment
 * containing "Independent review" and the first 8 characters of the head SHA.
 */

export interface WatchComment {
  id: number;
  createdAt: string;
  /** Codex edits its summary comment in place, so its time is updatedAt when present. */
  updatedAt?: string;
  /** GitHub login of the commenter. Every agent shares `ecoffie`; only the Codex connector bot is told apart. */
  author?: string;
  body: string;
}

export interface WatchPr {
  number: number;
  title: string;
  draft: boolean;
  headSha: string;
  labels: string[];
  updatedAt: string;
  comments: WatchComment[];
}

export type Rule = 'ready-unreviewed' | 'no-lane-label' | 'required-change-open' | 'codex-unresolved' | 'approved-not-advanced';

export interface Finding {
  rule: Rule;
  pr: number;
  title: string;
  head: string;
  ageHours: number;
  lane: string | null;
  who: string;
  detail: string;
}

export const THRESHOLDS = {
  unreviewedHours: 1,
  noLaneHours: 1,
  requiredChangeHours: 1,
  approvedHours: 2,
  codexUnresolvedHours: 4,
  nudgeEveryHours: 6,
  maxNudgesPerKey: 3,
  recentDays: 7,
  maxNudgesPerRun: 5,
} as const;

export const NO_WATCH_LABEL = 'no-watch';
export const CODEX_BOT = 'chatgpt-codex-connector[bot]';
export const SUMMARY_TITLE = 'Pipeline watch';

const LANES: Record<string, string> = {
  'lane:data': 'Reviewer B',
  'lane:mrr-ask': 'Grok MRR',
  'lane:app-design': 'Reviewer A',
};

export function laneOf(labels: string[]): string | null {
  return labels.find((l) => l.startsWith('lane:')) ?? null;
}

export function reviewerFor(lane: string | null): string {
  return lane ? (LANES[lane] ?? 'the lane reviewer') : 'Max';
}

const hours = (from: string, now: Date): number => (now.getTime() - new Date(from).getTime()) / 3_600_000;

/** A "Max —" handoff: the builder's completion comment, addressed to the release controller. */
export function isHandoff(c: WatchComment): boolean {
  // The watcher's own nudge opens with "Max —" too; it carries a hidden marker and is never a builder's handoff.
  if (c.body.includes('<!-- pipeline-watch:')) return false;
  return /^\s*max\s*[—–-]/i.test(c.body);
}

export function handoffTime(pr: WatchPr): string | null {
  const hs = pr.comments.filter(isHandoff).map((c) => c.createdAt).sort();
  return hs.length ? hs[hs.length - 1] : null;
}

function shortSha(sha: string): string {
  return sha.slice(0, 8).toLowerCase();
}

/** A review opens with a heading: "## Independent review (...)" or Max's "## Max: ...". An assignment or handoff that merely quotes the words and the SHA is not one. */
const REVIEW_HEADING = /^\s*#{1,3}\s*(?:independent review|max:)/i;

export function isReviewAtHead(c: WatchComment, headSha: string): boolean {
  return REVIEW_HEADING.test(c.body) && c.body.toLowerCase().includes(shortSha(headSha));
}

export function latestReviewAtHead(pr: WatchPr): WatchComment | null {
  const rs = pr.comments.filter((c) => isReviewAtHead(c, pr.headSha)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return rs.length ? rs[rs.length - 1] : null;
}

// A request for changes is an explicit verdict: a Verdict line, a heading that contains "verdict", or Max's "## Max:" heading.
// A heading that merely mentions the word elsewhere ("Merge blocked until the base lands", "## Blocked: none") is not one.
const CHANGES_VERDICT = /(?:^|\n)\s*(?:#{1,3}\s*(?:max:|[^\n]*verdict)[^\n]*?|[*_]*verdict[*_]*\s*:?\s*[*_]*\s*[^\n]*?)(?<!\bnot\s)(?<!\bno\s)\b(?:needs changes|needs work|changes requested|blocked)\b/i;

/** True only for an explicit verdict (a heading or a Verdict line saying needs changes / blocked), never for "no required changes". */
export function asksForChanges(c: WatchComment): boolean {
  return CHANGES_VERDICT.test(c.body);
}

/** Every review posted at the CURRENT head, oldest first. Several reviewers can disagree; the continuity rules look at all of them. */
export function reviewsAtHead(pr: WatchPr): WatchComment[] {
  return pr.comments.filter((c) => isReviewAtHead(c, pr.headSha)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

const APPROVING_VERDICT = /(?:^|\n)\s*[*_]*verdict[*_]*\s*:?\s*[*_]*\s*(?:approved?|pass|no blocking)\b/i;

/** An explicit approving verdict that does not also carry a required change ("PASS WITH REQUIRED CHANGE" is not an approval). */
export function approves(c: WatchComment): boolean {
  return APPROVING_VERDICT.test(c.body) && !asksForChanges(c) && !/verdict[^\n]*required change/i.test(c.body);
}

export interface CodexState {
  commitSha: string;
  hasUnresolved: boolean | null;
  status: string;
  at: string;
}

/** The newest Codex Cloud review summary: a machine-readable state comment posted by the connector bot. */
export function latestCodexState(pr: WatchPr): CodexState | null {
  const re = /"code_review":\s*(?:&#123;|\{)\s*"commit_sha":"([0-9a-f]{7,40})","has_any_findings":(true|false|null),"has_unresolved_findings":(true|false|null),"status":"([a-z_]+)"/;
  const states = pr.comments
    .filter((c) => c.author === CODEX_BOT && c.body.includes('codex-review-state'))
    .map((c) => ({ c, m: re.exec(c.body) }))
    .filter((x): x is { c: WatchComment; m: RegExpExecArray } => x.m !== null)
    .sort((a, b) => (a.c.updatedAt ?? a.c.createdAt).localeCompare(b.c.updatedAt ?? b.c.createdAt));
  if (!states.length) return null;
  const { c, m } = states[states.length - 1];
  return { commitSha: m[1].toLowerCase(), hasUnresolved: m[3] === 'null' ? null : m[3] === 'true', status: m[4], at: c.updatedAt ?? c.createdAt };
}

/** A builder answers Codex by posting a newer handoff that mentions Codex (it fixed or rebutted each finding). */
export function codexAnswered(pr: WatchPr, since: string): boolean {
  return pr.comments.some((c) => isHandoff(c) && c.createdAt > since && /codex/i.test(c.body));
}

export function inPipeline(pr: WatchPr, now: Date): boolean {
  if (pr.draft) return false;
  if (pr.labels.includes(NO_WATCH_LABEL)) return false;
  if (hours(pr.updatedAt, now) > THRESHOLDS.recentDays * 24) return false;
  return laneOf(pr.labels) !== null || handoffTime(pr) !== null;
}

export function evaluate(pr: WatchPr, now: Date): Finding[] {
  if (!inPipeline(pr, now)) return [];
  const out: Finding[] = [];
  const lane = laneOf(pr.labels);
  const since = handoffTime(pr) ?? pr.updatedAt;
  const head = shortSha(pr.headSha);
  const review = latestReviewAtHead(pr);
  const base = { pr: pr.number, title: pr.title, head, lane };

  if (lane === null) {
    const age = hours(since, now);
    if (age >= THRESHOLDS.noLaneHours) {
      out.push({ ...base, rule: 'no-lane-label', ageHours: age, who: 'Max', detail: 'ready with no `lane:*` label, so no reviewer is expected to pick it up. Label it or say it is yours to review.' });
    }
  } else if (!review) {
    const age = hours(since, now);
    if (age >= THRESHOLDS.unreviewedHours) {
      out.push({ ...base, rule: 'ready-unreviewed', ageHours: age, who: reviewerFor(lane), detail: `no review at head ${head} for ${Math.floor(age)}h; expected from ${reviewerFor(lane)}. Message them directly or reassign.` });
    }
  }

  // Table row "NEEDS CHANGES -> wake the responsible builder": any review at this head that asked for changes, with no
  // builder handoff after it, is a dead end. The nudge goes to Max, who owns waking the builder (comments cannot).
  const asking = reviewsAtHead(pr).filter(asksForChanges);
  const firstAsk = asking[0];
  if (firstAsk) {
    const age = hours(firstAsk.createdAt, now);
    const answered = pr.comments.some((c) => isHandoff(c) && c.createdAt > firstAsk.createdAt);
    if (age >= THRESHOLDS.requiredChangeHours && !answered) {
      out.push({ ...base, rule: 'required-change-open', ageHours: age, who: 'Max (wake the builder)', detail: `a review at head ${head} asked for changes ${Math.floor(age)}h ago with no new handoff since. Wake the responsible builder with the numbered findings (send_message to its session; a PR comment does not reach it).` });
    }
  }

  // Table row "PASS -> advance toward release": an approval at this head, no request for changes at it, and nothing
  // posted since, is a dead end. LOW/MEDIUM go to the train; HIGH needs its second review and the owner's OK on the exact SHA.
  const approvals = reviewsAtHead(pr).filter(approves);
  const lastApproval = approvals[approvals.length - 1];
  if (lastApproval && asking.length === 0) {
    const age = hours(lastApproval.createdAt, now);
    const moved = pr.comments.some((c) => c.createdAt > lastApproval.createdAt && !c.body.includes('<!-- pipeline-watch:') && !(c.author ?? '').endsWith('[bot]'));
    if (age >= THRESHOLDS.approvedHours && !moved) {
      out.push({ ...base, rule: 'approved-not-advanced', ageHours: age, who: 'Max', detail: `approved at head ${head} ${Math.floor(age)}h ago and nothing has happened since. LOW/MEDIUM: put it on the train. HIGH: confirm a second independent review, then surface it for the owner's OK on this exact SHA.` });
    }
  }

  const cx = latestCodexState(pr);
  if (cx && cx.status === 'completed' && cx.hasUnresolved === true && head.startsWith(cx.commitSha.slice(0, 8))) {
    const age = hours(cx.at, now);
    if (age >= THRESHOLDS.codexUnresolvedHours && !codexAnswered(pr, cx.at)) {
      out.push({ ...base, rule: 'codex-unresolved', ageHours: age, who: 'the builder', detail: `Codex Cloud reported unresolved findings at head ${head} ${Math.floor(age)}h ago and no newer handoff answers them. Builder: fix or rebut each finding in a new "Max —" handoff that names Codex.` });
    }
  }
  return out;
}

export interface NudgeState { [key: string]: { last: string; count: number } }

export function nudgeKey(f: Finding): string {
  return `${f.rule}:${f.pr}:${f.head}`;
}

/** A nudge repeats at most every 6 hours and at most 3 times per (rule, PR, head); after that it stays in the summary. */
export function shouldNudge(f: Finding, state: NudgeState, now: Date): boolean {
  const s = state[nudgeKey(f)];
  if (!s) return true;
  if (s.count >= THRESHOLDS.maxNudgesPerKey) return false;
  return hours(s.last, now) >= THRESHOLDS.nudgeEveryHours;
}

export function recordNudge(f: Finding, state: NudgeState, now: Date): NudgeState {
  const k = nudgeKey(f);
  return { ...state, [k]: { last: now.toISOString(), count: (state[k]?.count ?? 0) + 1 } };
}

/** Hidden marker in a nudge so a lost state file cannot cause a repeat inside the window. */
export function marker(f: Finding): string {
  return `<!-- pipeline-watch:${nudgeKey(f)} -->`;
}

export function recentlyNudged(pr: WatchPr, f: Finding, now: Date): boolean {
  const m = marker(f);
  return pr.comments.some((c) => c.body.includes(m) && hours(c.createdAt, now) < THRESHOLDS.nudgeEveryHours);
}

/** One comment per PR per run, addressed to the lane reviewer when a review is owed, otherwise to the release controller. No model, no at-signs. */
/** A PR title is untrusted text. Remove every at-sign so a title can never carry the Codex trigger (or any mention) into a nudge or the summary. */
export function safeTitle(t: string): string {
  return t.replace(/@/g, '').replace(/\s+/g, ' ').trim();
}

export function formatNudge(findings: Finding[]): string {
  const f0 = findings[0];
  const lines = findings.map((f) => `- **${f.rule}**: ${f.detail}`);
  // A reviewer who owes a review is addressed in the exact form Grok sessions accept: "Assignment for <reviewer> —".
  const owed = findings.find((f) => f.rule === 'ready-unreviewed' && /^(Grok (datacore|MRR)|Reviewer [AB])$/.test(f.who));
  const opener = owed
    ? `Assignment for ${owed.who} — independent review of #${f0.pr} (${safeTitle(f0.title)}) at its current head ${owed.head}. It has waited ${Math.floor(owed.ageHours)}h with no review at this head. Post "## Independent review (${owed.who})" naming the full head SHA, or say on the PR why you cannot:`
    : `Max — pipeline watch on #${f0.pr} (${safeTitle(f0.title)}):`;
  return [
    opener,
    '',
    ...lines,
    '',
    'This is an automatic nudge from a deterministic check (no model). It repeats at most every 6 hours, 3 times.',
    ...findings.map(marker),
  ].join('\n');
}

export function formatSummary(findings: Finding[], now: Date, queueStuck: number[]): string {
  const stamp = `Checked ${now.toISOString().slice(0, 16)}Z`;
  if (findings.length === 0 && queueStuck.length === 0) {
    return `${stamp}. Nothing stale: every ready PR in a lane has a review at its head or is within its time limit.`;
  }
  const rows = findings
    .sort((a, b) => b.ageHours - a.ageHours)
    .map((f) => `| #${f.pr} | ${f.rule} | ${f.who} | ${Math.floor(f.ageHours)}h | ${safeTitle(f.title).replace(/\|/g, '/').slice(0, 70)} |`);
  const table = rows.length ? ['| PR | Rule | Waiting on | Age | Title |', '|---|---|---|---|---|', ...rows].join('\n') : '';
  const q = queueStuck.length ? `\n\nCodex Local pull-queue jobs stuck in running: ${queueStuck.map((n) => `#${n}`).join(', ')}.` : '';
  return `${stamp}. Limits: unreviewed ${THRESHOLDS.unreviewedHours}h, no lane ${THRESHOLDS.noLaneHours}h, open change ${THRESHOLDS.requiredChangeHours}h.\n\n${table}${q}`;
}

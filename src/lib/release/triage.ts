/**
 * Deterministic open-PR triage. No model calls. A PR can be in more than one class.
 * customer-facing is priority: the report lists those first.
 */

export type TriageClass = 'conflicting' | 'stale' | 'superseded' | 'draft' | 'customer';

export const STALE_MS = 30 * 86_400_000;
export const CUSTOMER_WINDOW_MS = 14 * 86_400_000;

/** Pages and components a customer can open. Admin and API routes are not in this set. */
export const CUSTOMER_FACING = /^(src\/app\/(?!admin\/|api\/)|src\/components\/|public\/)/;

export interface TriageInput {
  number: number;
  title: string;
  draft: boolean;
  /** ISO time of the head commit. "Head unchanged" uses this, not the last comment. */
  headDate: string;
  /** ISO time of the last PR update. The customer-facing window uses this. */
  updatedAt: string;
  /** false = conflicting with main. null = GitHub has not computed it. */
  mergeable: boolean | null;
  files: string[];
  /**
   * Every changed file already has the same blob on main (or a removal is already gone).
   * This is content identity, not a three-dot diff: a squash that landed the same bytes still counts.
   */
  identicalOnMain: boolean;
  /** Issues (never pull requests) this PR references with Fixes/Closes/Resolves. */
  referencedIssues: Array<{ number: number; state: 'open' | 'closed' }>;
}

export interface TriageRow { number: number; title: string; classes: TriageClass[] }

export function classifyOpenPr(p: TriageInput, nowMs: number): TriageRow {
  const classes: TriageClass[] = [];
  if (p.draft) classes.push('draft');
  if (p.mergeable === false) classes.push('conflicting');
  const head = Date.parse(p.headDate);
  if (Number.isFinite(head) && nowMs - head > STALE_MS) classes.push('stale');
  if (p.identicalOnMain || p.referencedIssues.some((i) => i.state === 'closed')) classes.push('superseded');
  const updated = Date.parse(p.updatedAt);
  if (Number.isFinite(updated) && nowMs - updated <= CUSTOMER_WINDOW_MS && p.files.some((f) => CUSTOMER_FACING.test(f))) classes.push('customer');
  return { number: p.number, title: p.title, classes };
}

/** Customer-facing rows first, then by PR number. */
export function orderTriage(rows: TriageRow[]): TriageRow[] {
  return [...rows].sort((a, b) => Number(b.classes.includes('customer')) - Number(a.classes.includes('customer')) || a.number - b.number);
}

/** The list endpoint omits mergeable. Only a per-PR payload counts, and null is not a conflict. */
export function mergeableFromDetail(detail: { mergeable?: boolean | null } | null | undefined): boolean | null {
  if (!detail || detail.mergeable === undefined || detail.mergeable === null) return null;
  return detail.mergeable;
}

/** A blob sha on main, null when that path is confirmed absent, or unknown when the read failed. */
export type MainBlob = string | null | 'unknown';

/**
 * Content already on main: each head blob matches main, a removal is confirmed absent,
 * and a rename's new path matches while the old path is confirmed absent.
 * unknown is not "not on main": an API error does not count as identical.
 * An empty file list (the PR changes nothing) is identical.
 */
export function filesAlreadyOnMain(files: Array<{ status: string; headSha: string; mainSha: MainBlob; previousSha?: MainBlob }>): boolean {
  if (files.length === 0) return true;
  return files.every((f) => {
    if (f.mainSha === 'unknown' || f.previousSha === 'unknown') return false;
    if (f.status === 'removed') return f.mainSha === null;
    if (f.status === 'renamed') return f.mainSha === f.headSha && f.previousSha === null;
    return f.mainSha !== null && f.mainSha === f.headSha;
  });
}

/**
 * Numbers after a GitHub closing keyword (fix/fixes/fixed, close/closes/closed, resolve/resolves/resolved), anywhere in
 * the body, the same rule GitHub uses to link them. So prose such as "this fixed #123" counts too. A number may be a
 * pull request; the caller drops those with referencedIssueState, so a closed PR never marks this one superseded.
 */
export function issueRefs(body: string | null): number[] {
  if (!body) return [];
  const ids = new Set<number>();
  for (const m of body.matchAll(/\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+#(\d+)\b/gi)) ids.add(Number(m[1]));
  return [...ids];
}

/**
 * State of a referenced number for the superseded rule. GitHub's issues endpoint also returns pull requests (with a
 * `pull_request` key); those are not issues and return null, so a closed referenced PR never marks a PR superseded.
 */
export function referencedIssueState(payload: { state?: string; pull_request?: unknown } | null | undefined): 'open' | 'closed' | null {
  if (!payload || payload.pull_request !== undefined) return null;
  return payload.state === 'closed' ? 'closed' : 'open';
}

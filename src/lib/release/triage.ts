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
  /** Every changed file is already identical on main. */
  identicalOnMain: boolean;
  /** Issues this PR references with Fixes/Closes/Resolves. */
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

export function issueRefs(body: string | null): number[] {
  if (!body) return [];
  const ids = new Set<number>();
  for (const m of body.matchAll(/\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+#(\d+)\b/gi)) ids.add(Number(m[1]));
  return [...ids];
}

/**
 * Competing-PR check (Eric, 2026-12-22, after #3609 and #3611 fixed the same merge-gate readers in parallel: "On every
 * PR open, list the files in the diff. Search open PRs for any other PR that touches one of those files. If one exists,
 * exit 1 and comment with that PR number. The second PR cannot be marked ready.").
 *
 * A search at the start of a session is not this check: #3611 was opened eight minutes after #3609's branch was cut.
 * The check runs when a PR is opened, reopened, pushed to or marked ready (.github/workflows/pr-overlap.yml), against
 * the open PRs GitHub lists at that moment.
 *
 * "Second" means opened later. An open PR (draft or not) opened BEFORE this one that changes any of the same paths
 * blocks this one; a PR opened after this one does not, so the first PR is never blocked by the duplicate that
 * followed it. A rename counts under both its old and new path.
 */

export interface PrFiles {
  number: number;
  /** ISO time GitHub created the PR. */
  createdAt: string;
  draft: boolean;
  title: string;
  /** Every path the PR's diff touches, including the previous path of a rename. */
  files: string[];
}

export interface Overlap { number: number; title: string; draft: boolean; shared: string[] }

/** True when `other` was opened before `self` (creation time, then PR number for a tie). */
export function openedBefore(other: Pick<PrFiles, 'number' | 'createdAt'>, self: Pick<PrFiles, 'number' | 'createdAt'>): boolean {
  const a = Date.parse(other.createdAt);
  const b = Date.parse(self.createdAt);
  if (Number.isNaN(a) || Number.isNaN(b)) throw new Error(`unreadable createdAt on #${other.number} or #${self.number}`);
  return a < b || (a === b && other.number < self.number);
}

/** The open PRs opened before `self` that touch at least one of its files, oldest first, each with the shared paths. */
export function findOverlaps(self: PrFiles, open: PrFiles[]): Overlap[] {
  const mine = new Set(self.files);
  return open
    .filter((o) => o.number !== self.number && openedBefore(o, self))
    .map((o) => ({ number: o.number, title: o.title, draft: o.draft, createdAt: o.createdAt, shared: [...new Set(o.files)].filter((f) => mine.has(f)).sort() }))
    .filter((o) => o.shared.length > 0)
    .sort((x, y) => Date.parse(x.createdAt) - Date.parse(y.createdAt) || x.number - y.number)
    .map(({ number, title, draft, shared }) => ({ number, title, draft, shared }));
}

/** Marks the one comment this check keeps on a PR, edited in place on every run. */
export const OVERLAP_MARKER = '<!-- pr-overlap-check -->';

const MAX_PATHS = 10;

export function renderOverlapComment(self: number, overlaps: Overlap[], convertedToDraft: boolean): string {
  if (!overlaps.length) {
    return `${OVERLAP_MARKER}\n**pr-overlap: clear.** No open PR opened before #${self} touches the same files now.`;
  }
  const rows = overlaps.map((o) => {
    const paths = o.shared.slice(0, MAX_PATHS).map((p) => `\`${p}\``).join(', ');
    const more = o.shared.length > MAX_PATHS ? ` and ${o.shared.length - MAX_PATHS} more` : '';
    return `- #${o.number}${o.draft ? ' (draft)' : ''}: ${paths}${more}`;
  });
  return [
    OVERLAP_MARKER,
    `**pr-overlap: blocked.** ${overlaps.length === 1 ? 'An open PR opened earlier touches' : `${overlaps.length} open PRs opened earlier touch`} the same files as #${self}:`,
    '',
    ...rows,
    '',
    'Only one PR should change these files at a time (docs/agents/principles.md: no duplicate implementations or competing PRs). Close this PR, or wait for the earlier one to merge or close, then push or reopen to re-run the check.',
    convertedToDraft ? '\nThis PR was converted back to a draft: it cannot be marked ready while the overlap stands.' : '',
  ].join('\n').trimEnd();
}

/**
 * Verdict freshness by `git patch-id` (adapted from pstack, MIT © 2026 Lauren Tan; see docs/agents/pstack-practices.md).
 *
 * A review verdict covers a PATCH, not a commit. Merging main in or rebasing gives the PR a new head without changing
 * its patch, so the verdict still describes the code. The question is never "did the SHA move" but "did the patch
 * move, and where":
 *   same_patch       every file's patch is identical (rebase / main merged in): the verdict stands
 *   docs_test_drift  only Markdown docs changed (not release-authority docs) or test files were ADDED: the verdict
 *                    stands; the drift itself still gets a look. Changed or removed tests, test setup, allowlists,
 *                    fixtures, templates and non-Markdown docs (some are read by production, e.g.
 *                    docs/ops/published-urls.txt) are code drift.
 *   code_drift       any other file's patch changed, or a file entered/left the PR: re-review at the new head
 *
 * Patch-ids are computed per file over the PR's own diff (merge-base with main → the SHA), with
 * `git patch-id --verbatim`: whitespace counts (an indentation change in YAML is a real change); base drift does not.
 */

export type Freshness = 'same_patch' | 'docs_test_drift' | 'code_drift';

export interface FreshnessResult {
  state: Freshness;
  /** Files whose patch differs, appeared, or disappeared between the reviewed SHA and the head. */
  drifted: Array<{ file: string; kind: 'changed' | 'added' | 'removed'; docsOrTest: boolean }>;
  verdictStands: boolean;
  summary: string;
}

const AUTHORITY_DOC = /^(\.github\/.*|CLAUDE\.md|docs\/agents\/(release-and-worktrees|release-trains|nightly-team|pstack-practices)\.md)$/;
const COLOCATED_TEST = /\.(unit\.)?(test|spec)\.[cm]?[jt]sx?$/;
const NOT_A_PLAIN_TEST = /(^|\/)(src\/test|__fixtures__|fixtures)\/|\.setup\.[cm]?[jt]s$|allowlist/i;

/** Drift that does not invalidate a verdict: a Markdown doc (not a release-authority doc), or a newly ADDED test file. */
export function isVerdictSafeDrift(file: string, kind: 'changed' | 'added' | 'removed'): boolean {
  if (/\.md$/i.test(file) && !AUTHORITY_DOC.test(file)) return true;
  return kind === 'added' && COLOCATED_TEST.test(file) && !NOT_A_PLAIN_TEST.test(file);
}

/** @deprecated kept for callers: true for a Markdown doc that is not release authority, or a plain test file path. */
export function isDocsOrTest(file: string): boolean {
  return isVerdictSafeDrift(file, 'added');
}

/** `reviewed` and `head` map each changed file to its patch-id. */
export function verdictFreshness(reviewed: Map<string, string>, head: Map<string, string>): FreshnessResult {
  const drifted: FreshnessResult['drifted'] = [];
  for (const [file, id] of head) {
    const before = reviewed.get(file);
    if (before === undefined) drifted.push({ file, kind: 'added', docsOrTest: isVerdictSafeDrift(file, 'added') });
    else if (before !== id) drifted.push({ file, kind: 'changed', docsOrTest: isVerdictSafeDrift(file, 'changed') });
  }
  for (const file of reviewed.keys()) if (!head.has(file)) drifted.push({ file, kind: 'removed', docsOrTest: isVerdictSafeDrift(file, 'removed') });
  drifted.sort((a, b) => a.file.localeCompare(b.file));

  if (drifted.length === 0) return { state: 'same_patch', drifted, verdictStands: true, summary: 'Same patch as the reviewed SHA: the verdict stands.' };
  const code = drifted.filter((d) => !d.docsOrTest);
  if (code.length === 0) {
    return { state: 'docs_test_drift', drifted, verdictStands: true, summary: `Only Markdown docs or added tests drifted (${drifted.map((d) => d.file).join(', ')}): the verdict stands; review the drift itself.` };
  }
  return { state: 'code_drift', drifted, verdictStands: false, summary: `Code drifted since the verdict (${code.map((d) => `${d.file} ${d.kind}`).join(', ')}): re-review at the new head.` };
}

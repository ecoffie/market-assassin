/**
 * Verdict freshness by `git patch-id` (adapted from pstack, MIT © 2026 Lauren Tan; see docs/agents/pstack-practices.md).
 *
 * A review verdict covers a PATCH, not a commit. Merging main in or rebasing gives the PR a new head without changing
 * its patch, so the verdict still describes the code. The question is never "did the SHA move" but "did the patch
 * move, and where":
 *   same_patch       every file's patch is identical (rebase / main merged in): the verdict stands
 *   docs_test_drift  only docs or test files' patches changed: the verdict stands; the drift itself still gets a look
 *   code_drift       any other file's patch changed, or a file entered/left the PR: re-review at the new head
 *
 * Patch-ids are computed per file over the PR's own diff (merge-base with main → the SHA), with
 * `git patch-id --stable`, so whitespace-insensitive line moves and base drift do not count.
 */

export type Freshness = 'same_patch' | 'docs_test_drift' | 'code_drift';

export interface FreshnessResult {
  state: Freshness;
  /** Files whose patch differs, appeared, or disappeared between the reviewed SHA and the head. */
  drifted: Array<{ file: string; kind: 'changed' | 'added' | 'removed'; docsOrTest: boolean }>;
  verdictStands: boolean;
  summary: string;
}

const DOCS_OR_TEST = /^(docs|tasks)\/|\.md$|(^|\/)(__tests__|__fixtures__|fixtures)\/|\.(unit\.)?(test|spec)\.[cm]?[jt]sx?$|(^|\/)tests?\//i;

export function isDocsOrTest(file: string): boolean {
  return DOCS_OR_TEST.test(file) && file !== 'CLAUDE.md';
}

/** `reviewed` and `head` map each changed file to its patch-id. */
export function verdictFreshness(reviewed: Map<string, string>, head: Map<string, string>): FreshnessResult {
  const drifted: FreshnessResult['drifted'] = [];
  for (const [file, id] of head) {
    const before = reviewed.get(file);
    if (before === undefined) drifted.push({ file, kind: 'added', docsOrTest: isDocsOrTest(file) });
    else if (before !== id) drifted.push({ file, kind: 'changed', docsOrTest: isDocsOrTest(file) });
  }
  for (const file of reviewed.keys()) if (!head.has(file)) drifted.push({ file, kind: 'removed', docsOrTest: isDocsOrTest(file) });
  drifted.sort((a, b) => a.file.localeCompare(b.file));

  if (drifted.length === 0) return { state: 'same_patch', drifted, verdictStands: true, summary: 'Same patch as the reviewed SHA: the verdict stands.' };
  const code = drifted.filter((d) => !d.docsOrTest);
  if (code.length === 0) {
    return { state: 'docs_test_drift', drifted, verdictStands: true, summary: `Only docs/tests drifted (${drifted.map((d) => d.file).join(', ')}): the verdict stands; review the drift itself.` };
  }
  return { state: 'code_drift', drifted, verdictStands: false, summary: `Code drifted since the verdict (${code.map((d) => `${d.file} ${d.kind}`).join(', ')}): re-review at the new head.` };
}

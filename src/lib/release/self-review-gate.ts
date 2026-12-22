/**
 * Principle 10 (Proof and Self-review regenerated on this head), merge-gate check. docs/agents/known-traps.md and
 * CLAUDE.md rule 10.
 *
 * The `## Self-review` section must (1) carry a `Head: <40-hex>` stamp equal to the PR head (every stamp in it: a
 * section pasted from an older commit keeps its old stamp and fails), (2) answer EVERY trap the PR diff touches, by the
 * trap list in scripts/self-check.mjs run over the PR's own patches (one list, no second implementation), with a real
 * `Answer:` (blank or placeholder fails), and (3) name every file that adds decision branches (`branchAudit`).
 * A diff that touches no trap and adds no branches must say so, with the line `selfReviewBlock` prints.
 *
 * The Proof half of this principle is in proof-gate.ts (same stamp rule).
 */
import { addedLines, branchAudit, scanTraps } from '../../../scripts/self-check.mjs';
import { findStamps, proseLines, sectionsNamed } from './pr-body';

export const NO_TRAP_LINE = 'No known trap matched this diff';

export interface ReviewFile { filename: string; status?: string; patch?: string; additions?: number }

export interface SelfReviewInput {
  body: string;
  headSha: string;
  files: ReviewFile[];
  /** The head file's text, for a file whose patch GitHub omitted (very large): every line then counts as added, which can only ask for more answers. */
  readFile?(path: string): Promise<string | null>;
}

/** The added lines per file, as `scripts/self-check.mjs` reads them from `git diff -U0`. */
export async function addedLinesOfPr(files: ReviewFile[], readFile?: SelfReviewInput['readFile']): Promise<Record<string, string[]>> {
  const diff: string[] = [];
  for (const f of files) {
    if (f.status === 'removed') continue;
    // No patch and no added lines: a pure rename, a mode change or an empty file. `git diff -U0` shows no added line for it, so neither do we.
    if (f.patch === undefined && f.additions === 0) continue;
    let patch = f.patch;
    if (patch === undefined && readFile) {
      const text = await readFile(f.filename);
      if (text !== null) patch = `@@ -0,0 +1 @@\n${text.split('\n').map((l) => `+${l}`).join('\n')}`;
    }
    if (patch !== undefined) diff.push(`+++ b/${f.filename}\n${patch}`);
  }
  return addedLines(diff.join('\n'));
}

const PLACEHOLDER_ANSWER = /^(?:todo|tbd|n\/?a|none|fill in|\.{2,}|…|-+|_+)\.?$/i;

/** The answer text under a trap's list item: what follows `Answer:` plus its continuation lines, up to the next top-level item. */
function answerOf(section: string, code: string): { found: boolean; answer: string } {
  const lines = proseLines(section).map((l) => l.line);
  const start = lines.findIndex((l) => new RegExp(`^\\s*[-*]\\s+\\**${code}\\b`).test(l));
  if (start < 0) return { found: false, answer: '' };
  const block: string[] = [lines[start]!];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s{0,1}[-*]\s+\S/.test(lines[i]!) || /^#{1,6}\s/.test(lines[i]!)) break;
    // A blank line followed by an unindented line ends the item: the next paragraph is not part of its Answer.
    if (lines[i]!.trim() === '' && i + 1 < lines.length && /^\S/.test(lines[i + 1]!)) break;
    block.push(lines[i]!);
  }
  const joined = block.join('\n');
  const m = /(?:^|\n)[ \t]*(?:[-*][ \t]+)?\**answer\**[ \t]*:/i.exec(joined);
  if (!m) return { found: true, answer: '' };
  const answer = joined.slice(m.index + m[0].length).replace(/\s+/g, ' ').trim();
  return { found: true, answer };
}

export async function selfReviewProblems(input: SelfReviewInput): Promise<string[]> {
  const sections = sectionsNamed(input.body, 'Self-review');
  if (sections.length === 0) return ['Self-review: the PR body has no `## Self-review` section (run `node scripts/self-check.mjs` on this commit and paste its block)'];
  if (sections.length > 1) return ['Self-review: more than one `## Self-review` section; keep exactly one, regenerated on this commit'];
  const text = sections[0]!.text;
  const head = input.headSha.toLowerCase();
  const problems: string[] = [];

  const { shas, malformed } = findStamps(text);
  if (malformed.length) problems.push(`Self-review: Head stamp is not a full 40-character sha (${malformed.map((m) => `"${m}"`).join(', ')}); commit first, then run scripts/self-check.mjs`);
  else if (!shas.length) problems.push(`Self-review: no \`Head: <40-character sha>\` stamp; regenerate it with scripts/self-check.mjs on ${head.slice(0, 9)}`);
  const stale = [...new Set(shas.filter((s) => s !== head))];
  if (stale.length) problems.push(`Self-review: stamped ${stale.map((s) => s.slice(0, 9)).join(', ')}, not the head ${head.slice(0, 9)}: it was copied from an older commit; regenerate it on this one`);

  const added = await addedLinesOfPr(input.files, input.readFile);
  const { touched } = scanTraps(added);
  const { branches } = branchAudit(added);
  for (const trap of touched) {
    const code = trap.id.split(' ')[0]!;
    const { found, answer } = answerOf(text, code);
    if (!found) problems.push(`Self-review: the diff touches ${trap.id} but the section does not list it`);
    else if (answer.replace(/[*_`]/g, '').length < 10 || PLACEHOLDER_ANSWER.test(answer.replace(/[*_`]/g, '').trim())) problems.push(`Self-review: ${trap.id} has a blank or placeholder Answer`);
  }
  const prose = proseLines(text).map((l) => l.line).join('\n');
  for (const b of branches) {
    if (!prose.includes(b.file)) problems.push(`Self-review: \`${b.file}\` adds decision branches (${b.count}) but the section does not name it`);
  }
  if (!touched.length && !branches.length && !prose.includes(NO_TRAP_LINE)) problems.push(`Self-review: the diff touches no trap and adds no branches, but the section does not say "${NO_TRAP_LINE}" (paste the scripts/self-check.mjs block)`);
  return problems;
}

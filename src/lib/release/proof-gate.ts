/**
 * Principle 2 (fresh proof on HEAD), merge-gate check. docs/agents/principles.md, "Proof".
 *
 * A `## Proof` section passes only when it carries (1) a `Head: <40-hex>` stamp equal to the PR head and (2) at least
 * one command run with its output, in the form `scripts/proof-block.mjs` prints:
 *
 *     Head: <sha>
 *     ```text
 *     $ npx vitest run path/to.test.ts
 *     <verbatim output>
 *     # exit 0
 *     ```
 *
 * A section with prose, a checklist or an empty command is "no fresh output" and fails. Proof may instead sit in a file
 * the section names (`Proof file: \`path\``), and that file may be stamped with an EARLIER sha only when every commit
 * since touched nothing but that file (a file cannot name the commit that adds it).
 *
 * What this cannot prove: that the output really came from running the command. The stamp and the shape are a tripwire
 * against stale, missing or placeholder proof; the independent reviewer still reads the output (AGENTS.md).
 */
import { fencedBlocks, findStamps, sectionsNamed, proseLines, stripHtmlComments } from './pr-body';

export interface ProofRun { command: string; output: string[]; exit: number | null }

const EXIT_MARKER = /^#\s*exit\s+(-?\d+)\s*$/i;
const PLACEHOLDER_LINE = /^(?:\.{3}|…|<[^>]*>|\[[^\]]*\]|\([^)]*\)|todo|tbd|n\/a|none|omitted)$/i;
const PLACEHOLDER_COMMAND = /^(?:cmd|command|<[^>]*>|\.{2,}|…|todo|tbd|xxx+)$/i;

/** Command runs in the fenced blocks of `text`: a line starting `$ ` opens a run, the lines after it (up to the next `$ ` line) are its output. */
export function proofRuns(text: string): ProofRun[] {
  const runs: ProofRun[] = [];
  for (const block of fencedBlocks(text)) {
    let cur: ProofRun | null = null;
    for (const raw of block.lines) {
      const cmd = raw.match(/^\$ (.+)$/);
      if (cmd) { if (cur) runs.push(cur); cur = { command: cmd[1]!.trim(), output: [], exit: null }; continue; }
      if (!cur) continue;
      const exit = raw.trim().match(EXIT_MARKER);
      if (exit) { cur.exit = Number(exit[1]); continue; }
      cur.output.push(raw);
    }
    if (cur) runs.push(cur);
  }
  return runs;
}

/** A run counts as evidence only with a plausible executable and at least one real (non-placeholder, non-blank) output line. */
export function runProblem(run: ProofRun): string | null {
  const first = run.command.split(/\s+/)[0] ?? '';
  if (!/^[A-Za-z0-9_./~-]+$/.test(first) || /^[./~-]+$/.test(first) || PLACEHOLDER_COMMAND.test(first)) return `\`${run.command.slice(0, 60)}\` is not an executable command`;
  const real = run.output.filter((l) => l.trim() !== '' && !PLACEHOLDER_LINE.test(l.trim()));
  if (!real.length) return `\`${run.command.slice(0, 60)}\` has no output`;
  return null;
}

/** `git rev-parse HEAD` run in the proof must print the head the proof is stamped for: a copied block from an older commit prints another sha. */
function revParseMismatch(runs: ProofRun[], head: string): string | null {
  for (const r of runs) {
    if (!/^git\s+rev-parse\s+(?:--verify\s+)?HEAD$/.test(r.command)) continue;
    const printed = r.output.map((l) => l.trim().toLowerCase()).find((l) => /^[0-9a-f]{40}$/.test(l));
    if (printed && printed !== head.toLowerCase()) return `\`git rev-parse HEAD\` in the proof printed ${printed.slice(0, 9)}, not the head ${head.slice(0, 9)}`;
  }
  return null;
}

/**
 * GitHub's compare of `older...head` has a meaningful file list only when `older` is an ancestor of the head: `behind`
 * returns no files and `diverged` only the merge-base diff, and either reads as "nothing else changed".
 */
export function compareIsAncestor(status: string | undefined): boolean {
  return status === 'ahead' || status === 'identical';
}

export interface ProofDeps {
  readFile(path: string): Promise<string | null>;
  /** Files changed between two commits, or null when the older commit is unknown to the repository. */
  changedBetween(older: string, head: string): Promise<string[] | null>;
}

export interface ProofInput {
  body: string;
  headSha: string;
  changedFiles: Array<{ filename: string; status?: string }>;
}

async function evidenceProblems(text: string, headSha: string, label: string, opts: { allowEarlier?: { file: string; deps: ProofDeps } } = {}): Promise<string[]> {
  const head = headSha.toLowerCase();
  const problems: string[] = [];
  const { shas, malformed } = findStamps(text);
  if (malformed.length) problems.push(`${label}: Head stamp is not a full 40-character sha (${malformed.map((m) => `"${m}"`).join(', ')})`);
  if (!shas.length && !malformed.length) problems.push(`${label}: no \`Head: <40-character sha>\` stamp, so the output cannot be tied to ${head.slice(0, 9)}`);
  const runs = proofRuns(text);
  if (!runs.length) problems.push(`${label}: no command with its output (a fenced block with a \`$ <command>\` line, then the output); a checklist or prose is not proof`);
  for (const r of runs) { const p = runProblem(r); if (p) problems.push(`${label}: ${p}`); }
  if (runs.length && !runs.some((r) => r.exit === 0 && runProblem(r) === null)) problems.push(`${label}: no run ends with \`# exit 0\` (print it with scripts/proof-block.mjs)`);
  const stale = [...new Set(shas.filter((s) => s !== head))];
  const earlier = opts.allowEarlier;
  const staleProblems: string[] = [];
  if (stale.length && !earlier) return [...problems, `${label}: stamped ${stale.map((s) => s.slice(0, 9)).join(', ')}, not the head ${head.slice(0, 9)}: regenerate it on this commit`];
  for (const sha of stale) {
    const changed = await earlier!.deps.changedBetween(sha, head);
    if (changed === null) staleProblems.push(`${label}: stamped ${sha.slice(0, 9)}, which is not an ancestor commit of the head`);
    else if (changed.some((f) => f !== earlier!.file)) staleProblems.push(`${label}: stamped ${sha.slice(0, 9)} but ${changed.filter((f) => f !== earlier!.file).slice(0, 3).join(', ')} changed since: regenerate it on ${head.slice(0, 9)}`);
  }
  // A proof file stamped with an accepted earlier sha prints that sha from `git rev-parse HEAD`, not the head that added the file.
  const expected = stale.length === 1 && !staleProblems.length ? stale[0]! : head;
  const rev = revParseMismatch(runs, expected);
  if (rev) problems.push(`${label}: ${rev}`);
  return [...problems, ...staleProblems];
}

export async function proofProblems(input: ProofInput, deps: ProofDeps): Promise<string[]> {
  const sections = sectionsNamed(input.body, 'Proof');
  if (sections.length === 0) return ['Proof: the PR body has no `## Proof` section with a command and its output from this commit (scripts/proof-block.mjs prints one)'];
  if (sections.length > 1) return ['Proof: more than one `## Proof` section; keep exactly one, regenerated on this commit (a leftover older copy hides stale proof)'];
  const text = sections[0]!.text;
  const named = [...proseLines(text).map((l) => l.line).join('\n').matchAll(/proof file\s*[:=]\s*`([^`\n]+)`/gi)].map((m) => m[1]!.trim());
  if (!named.length) return await evidenceProblems(text, input.headSha, 'Proof');
  const problems: string[] = [];
  for (const path of named) {
    const inPr = input.changedFiles.find((f) => f.filename === path && f.status !== 'removed');
    if (!inPr) { problems.push(`Proof: the named proof file \`${path}\` is not a file this PR adds or changes`); continue; }
    const content = await deps.readFile(path);
    if (content === null) { problems.push(`Proof: the named proof file \`${path}\` cannot be read at ${input.headSha.slice(0, 9)}`); continue; }
    problems.push(...await evidenceProblems(stripHtmlComments(content), input.headSha, `Proof file ${path}`, { allowEarlier: { file: path, deps } }));
  }
  return problems;
}

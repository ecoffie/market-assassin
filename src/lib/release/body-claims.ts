/**
 * Principle 8 (every factual claim about a named file is checked against that file), merge-gate check.
 *
 * Three checks over the PR body, each read against the files at the PR head:
 *
 * 1. EXISTENCE. A backticked repo path (`src/...`, `scripts/...`, `docs/...`, `.github/...`) must exist at the head, or be
 *    a file this PR removes or renames. A line marked `(planned)` is exempt, as in scripts/audit-doc-paths.mjs.
 * 2. STRUCTURED CLAIMS, run exactly. A line in this grammar is executed against the file's text:
 *      `path` mentions `a`, `b`            the text contains each symbol (comments included)
 *      `path` does not mention `a`         the text contains none of them
 *      `path` uses `a`                     a symbol appears in code (comment lines and block comments removed)
 *      `path` does not use `a`             it appears in no code line
 *      `path` exports `a`                  `export` declares or re-exports it
 *    A claim about a file that is missing at the head fails.
 * 3. PROSE ABSENCE CLAIMS. A clause that names a file and asserts an absence about it ("`x.ts` (reads the DB only, no award
 *    lookup)", "not fed by", "never calls") is a factual claim a reader will rely on. It must be backed by a structured
 *    `does not mention|use` claim about the same file. This is a heuristic for the claim shape that shipped wrong on
 *    #3630 (`find-opportunities.ts` "no award lookup", while line 2057 passes `usaspendingCompetitionLookup`); it cannot
 *    read arbitrary prose, so a prose claim it does not recognise is still the reviewer's to check.
 *
 * Fenced code is not read. A claim the author picks a weak symbol for is still a weak claim; the gate checks that what
 * was asserted is true of the file, not that the assertion was the right one.
 */
import { proseLines, stripHtmlComments } from './pr-body';

export interface ClaimDeps {
  /** The file's text at the PR head, or null when it does not exist there. A read failure rejects (the gate reports it, never passes). */
  readFile(path: string): Promise<string | null>;
}

export type ClaimVerb = 'mentions' | 'does not mention' | 'uses' | 'does not use' | 'exports';
export interface StructuredClaim { path: string; verb: ClaimVerb; symbols: string[]; line: string }

const REPO_ROOTS = 'src|scripts|docs|tests|tasks|supabase|migrations|evals|public|\\.github|\\.githooks|\\.cursor|\\.claude';
const PATH_TOKEN = new RegExp(`^(?:${REPO_ROOTS})/[\\w@.()\\[\\]\\-/]+\\.[A-Za-z0-9]{1,5}$`);
const FILE_EXT = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|json|md|sql|ya?ml|sh|py)$/;
const MAX_PATHS = 60;

/** `file.ts:12`, `file.ts:12-20` and `file.ts#L12` name the file. */
const stripLocation = (token: string): string => token.replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, '');

/** Backticked tokens of a line, with the quote marks removed. */
function codeSpans(line: string): string[] {
  return [...line.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!.trim());
}

const VERBS: Record<string, ClaimVerb> = {
  'does not mention': 'does not mention',
  'does not use': 'does not use',
  mentions: 'mentions',
  uses: 'uses',
  exports: 'exports',
};
const CLAIM_LINE = /`([^`\n]+)`\s+(does\s+not\s+mention|does\s+not\s+use|mentions|uses|exports)\s+((?:`[^`\n]+`(?:\s*(?:,|and|or)\s*)?)+)/gi;

export function structuredClaims(body: string): StructuredClaim[] {
  const out: StructuredClaim[] = [];
  for (const { line } of proseLines(stripHtmlComments(body))) {
    for (const m of line.matchAll(CLAIM_LINE)) {
      const path = stripLocation(m[1]!.trim());
      if (!FILE_EXT.test(path)) continue;
      const verb = VERBS[m[2]!.toLowerCase().replace(/\s+/g, ' ')];
      if (!verb) continue;
      out.push({ path, verb, symbols: codeSpans(m[3]!), line: line.trim().slice(0, 160) });
    }
  }
  return out;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordIn = (text: string, symbol: string): boolean => new RegExp(`(?<![\\w$])${escapeRe(symbol)}(?![\\w$])`).test(text);

/** The text with line comments, block comments and `#` comment lines removed, so `uses` reads code only. */
export function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((l) => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1').replace(/^\s*#(?!!).*$/, ''))
    .join('\n');
}

/** Names an `export { a, b as c, type d }` list makes visible: the alias when there is one, not the original name. */
function exportListNames(code: string): string[] {
  const names: string[] = [];
  for (const m of code.matchAll(/export\s*(?:type\s*)?\{([^}]*)\}/g)) {
    for (const part of m[1]!.split(',')) {
      const item = part.trim().replace(/^type\s+/, '');
      if (!item) continue;
      const alias = /\bas\s+([\w$]+)\s*$/.exec(item);
      names.push(alias ? alias[1]! : item);
    }
  }
  return names;
}

/** Run over code only: an `export` inside a comment or an example string in a comment is not an export. */
function exportsSymbol(text: string, symbol: string): boolean {
  const code = codeOnly(text);
  const s = escapeRe(symbol);
  return new RegExp(`export\\s+(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|type|interface|enum)\\s+${s}(?![\\w$])`).test(code)
    || exportListNames(code).includes(symbol);
}

/** Why one structured claim is false of `text`, or null when it holds. */
export function claimFailure(claim: StructuredClaim, text: string): string | null {
  if (!claim.symbols.length) return `\`${claim.path}\` ${claim.verb}: no symbol named`;
  const code = claim.verb === 'uses' || claim.verb === 'does not use' ? codeOnly(text) : text;
  for (const symbol of claim.symbols) {
    if (symbol.length < 3) return `\`${symbol}\` is too short to be a claim about \`${claim.path}\``;
    const present = claim.verb === 'exports' ? exportsSymbol(text, symbol) : wordIn(code, symbol);
    if (claim.verb === 'does not mention' && present) return `claims \`${claim.path}\` does not mention \`${symbol}\`, but it does`;
    if (claim.verb === 'does not use' && present) return `claims \`${claim.path}\` does not use \`${symbol}\`, but its code does`;
    if ((claim.verb === 'mentions' || claim.verb === 'uses') && !present) return `claims \`${claim.path}\` ${claim.verb} \`${symbol}\`, but it does not`;
    if (claim.verb === 'exports' && !present) return `claims \`${claim.path}\` exports \`${symbol}\`, but it does not`;
  }
  return null;
}

const ABSENCE = new RegExp([
  String.raw`\b(?:does(?:n't| not)|do(?:n't| not)|will not|won't|cannot|can't|never|is not|isn't|not)\s+(?:\w+\s+){0,2}(?:call|use|read|write|reference|import|query|fetch|look\s*up|touch|produce|emit|mention|contain|export|depend|include|apply|run|reach|feed|fed|touched|used|called|wired|imported|produced|reached|read|written)s?\b`,
  String.raw`\bno\s+(?:[\w-]+\s+){0,2}(?:lookups?|calls?|reads?|writes?|fetch(?:es)?|quer(?:y|ies)|producers?|consumers?|callers?|references?|usages?|paths?|imports?)\b`,
  String.raw`\b(?:reads?|uses?|calls?|queries|writes?)\b[^.;\n]{0,40}\bonly\b`,
  String.raw`\bonly\s+(?:\w+\s+){0,2}(?:reads?|uses?|calls?|queries|writes?)\b`,
  String.raw`\bnone\s+of\b`,
  String.raw`\bwithout\s+(?:\w+\s+){0,2}(?:call|lookup|query|read|fetch)`,
].join('|'), 'i');

export interface ProseClaim { path: string; clause: string }

/** Items of a prose line: split where a comma or semicolon is followed by the next backticked item, so each file keeps its own parenthetical. */
function items(line: string): string[] {
  return line.split(/(?<=[)\w`])\s*[;,]\s*(?=`)/);
}

/** Path-like backticked tokens (a file name, with or without a directory) in a prose item. */
function fileTokens(item: string): string[] {
  return codeSpans(item).map(stripLocation).filter((t) => FILE_EXT.test(t) && !/[\s*<>{}]/.test(t) && !/^(?:https?:|\/\/)/.test(t));
}

/** "is not touched by this PR" says what the PR did, not what the file does. */
const PR_SCOPE = /\b(?:is|are|was|were|being)?\s*(?:not|n't)\s+(?:touched|changed|modified|edited|updated)\b(?:\s+(?:by|in|here|this)\b[^.;\n]*)?/gi;
/** Past tense describes the bug before this fix (`## Problem`, `## Root cause`), not what the file does at the head. */
const PAST_TENSE = /\b(?:did|was|were)(?:n't| not)\s+(?:\w+\s+){0,2}\w+/gi;
/** A `**Not verified:**` line is the author disclaiming a claim, not making one. */
const NOT_VERIFIED_LINE = /^\s*(?:[-*]\s+)?\**not verified\b/i;

/**
 * A structured claim is checked on its own, so it leaves the prose it sits in: a negative claim becomes an inert `~` item (so the clause after it is not read as about the previous file), a positive
 * one (`mentions`, `uses`, `exports`) leaves its path so a trailing "(reads the DB only, no award lookup)" still attaches to the file.
 */
function withoutStructuredClaims(sentence: string): string {
  return sentence.replace(CLAIM_LINE, (match, path: string, verb: string) => (/^does\s+not/i.test(verb) ? '`~` ' : `\`${path}\` `));
}

/** Prose clauses that name a file and assert an absence about it. Structured negative claims are not prose. */
export function proseAbsenceClaims(body: string): ProseClaim[] {
  const out: ProseClaim[] = [];
  for (const { line } of proseLines(stripHtmlComments(body))) {
    if (/^\s*>/.test(line) || NOT_VERIFIED_LINE.test(line)) continue;
    const sentences = line.split(/(?<=[.!?])\s+(?=[A-Z`*(])/);
    for (const sentence of sentences) {
      for (const item of items(withoutStructuredClaims(sentence))) {
        const names = fileTokens(item);
        if (!names.length) continue;
        const prose = item.replace(/`[^`\n]*`/g, ' ').replace(PR_SCOPE, ' ').replace(PAST_TENSE, ' ');
        if (!ABSENCE.test(prose)) continue;
        for (const path of names) out.push({ path, clause: item.trim().slice(0, 200) });
      }
    }
  }
  return out;
}

/**
 * scripts/self-check.mjs prints one `- \`file\` (N branch lines): \`sample\` · ...` line per file, with each sample cut at a
 * fixed width, so its backticks are unbalanced and its code text would read as prose. Those lines are tool output, not
 * claims; the exemption is that exact shape and nothing else in the section.
 */
const BRANCH_SAMPLE_LINE = /^\s*[-*]\s+`[^`\n]+`\s+\(\d+ branch lines?\):/;
export const withoutBranchSamples = (body: string): string => body.split('\n').filter((l) => !BRANCH_SAMPLE_LINE.test(l)).join('\n');

const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

export interface ClaimInput {
  body: string;
  headSha: string;
  /** Files this PR removes or renames away from: naming them is not naming a missing file. */
  goneFiles?: string[];
}

export async function bodyClaimProblems(input: ClaimInput, deps: ClaimDeps): Promise<string[]> {
  const problems: string[] = [];
  const short = input.headSha.slice(0, 9);
  const gone = new Set(input.goneFiles ?? []);
  const cache = new Map<string, Promise<string | null>>();
  const read = (path: string): Promise<string | null> => {
    if (!cache.has(path)) cache.set(path, deps.readFile(path));
    return cache.get(path)!;
  };

  // 1. Existence of named repo paths.
  const named = new Set<string>();
  for (const { line } of proseLines(stripHtmlComments(input.body))) {
    if (/\(planned\)/i.test(line)) continue;
    for (const span of codeSpans(line)) {
      const path = stripLocation(span);
      if (PATH_TOKEN.test(path) && FILE_EXT.test(path)) named.add(path);
    }
  }
  const toCheck = [...named].filter((p) => !gone.has(p));
  if (toCheck.length > MAX_PATHS) problems.push(`Claims: the body names ${toCheck.length} repo paths (limit ${MAX_PATHS}); cut it to the files the reader needs`);
  for (const path of toCheck.slice(0, MAX_PATHS)) {
    const text = await read(path);
    if (text === null) problems.push(`Claims: the body names \`${path}\`, which does not exist at ${short}`);
  }

  // 2. Structured claims, executed.
  const claims = structuredClaims(input.body);
  const backed = new Map<string, number>();
  for (const claim of claims) {
    if (!claim.path.includes('/')) { problems.push(`Claims: "${claim.line}": name the full repo path of \`${claim.path}\` (a bare file name can be two files)`); continue; }
    const text = await read(claim.path);
    if (text === null) { problems.push(`Claims: "${claim.line}": \`${claim.path}\` does not exist at ${short}`); continue; }
    const failure = claimFailure(claim, text);
    if (failure) problems.push(`Claims: ${failure} (at ${short})`);
    else if (claim.verb === 'does not mention' || claim.verb === 'does not use') backed.set(claim.path, (backed.get(claim.path) ?? 0) + 1);
  }

  // 3. Prose absence claims need a true structured claim about the same file.
  const backedPaths = [...backed.keys()];
  const seen = new Set<string>();
  for (const prose of proseAbsenceClaims(withoutBranchSamples(input.body))) {
    const hasBacking = prose.path.includes('/') ? backed.has(prose.path) : backedPaths.some((p) => baseName(p) === prose.path);
    const key = `${prose.path}|${prose.clause}`;
    if (hasBacking || seen.has(key)) continue;
    seen.add(key);
    problems.push(`Claims: "${prose.clause.slice(0, 120)}" asserts an absence about \`${prose.path}\` without a checked claim; add a line like \`<full/path/${baseName(prose.path)}>\` does not mention \`<symbol>\` (the gate runs it against the file at ${short}), or remove the claim`);
  }
  return problems;
}

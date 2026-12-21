#!/usr/bin/env node
/**
 * Pre-review self-check: run this before asking Codex (or any reviewer) to look at a PR.
 * Why and what each trap means: docs/agents/known-traps.md.
 *
 *   node scripts/self-check.mjs              # gate + eslint + trap scan; exit 1 on any failure or trap finding
 *   node scripts/self-check.mjs --traps-only # trap scan only (seconds)
 *   node scripts/self-check.mjs --self-test
 *   node scripts/self-check.mjs --repo-scan   # every trap pattern over the whole repo (hit counts + samples)
 *
 * Steps:
 *   1. the pre-push gate (`.githooks/pre-push`): tsc, every static audit, the changed-scope unit tests. CI `verify`
 *      runs tsc and the full suite, so a green gate here is what a green push needs;
 *   2. eslint on the changed .ts/.tsx/.js/.mjs/.mts files (CI does not lint; reviewers read lint-level mistakes);
 *   3. the trap scan: which known traps this diff touches (by path and added text), with every ADDED line that
 *      matches a narrow trap pattern (a failure turned into an empty result, a string sort of numbers). It prints a
 *      `## Self-review` block for the PR body with the questions to answer.
 *
 * The diff is `git diff <merge-base with origin/main>` plus uncommitted tracked edits, like the gate's scope.
 * An inline `// trap-ok: <why, 10+ chars>` (or `# trap-ok:` in Python) on the line accepts a pattern hit.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Each trap: id (matches a `## <id>` heading in docs/agents/known-traps.md), when it applies (paths or added text),
 * the question to answer, and optional line patterns that are findings on their own.
 */
// Where code matches tool-result rows to the customer's place (harness, chat, evals). Contractor-HQ searches in the data
// layer (bigquery/recipients.ts) read recipient_state on purpose and are not place-of-work logic.
const PLACE_LOGIC = /^(?:src\/lib\/(?:ask-mindy|chat|evals|harness)\/|src\/lib\/records\/(?!place-of-work)|scripts\/eval\/).*\.(?:ts|mts|mjs|js)$/;

export const TRAPS = [
  {
    id: 'T1 exemption-too-broad',
    paths: [/harness\/name-filters|harness\/grounding|harness\/checks|claim-guard|chat\/eval\/|src\/lib\/evals\//],
    // Any added code in a grounding/grading filter: 20 of 26 findings were in one such file (#3489).
    text: [/\S/],
    ask: 'Name the nearest input on which each new exemption must NOT fire, and the test that proves it does not.',
  },
  {
    id: 'T2 wrong-population',
    paths: [/\/api\/|\/cron\/|growth-agents|funnel|metrics|briefings|alerts/],
    text: [/\.limit\(|\.range\(|\blimit\b\s*[:=]|\.slice\(0,|top_?n\b|\bcount\b/i],
    ask: 'State the population of every count in one sentence. Is any filter applied after a limit, page or top-N? Does place logic read where the WORK is done (placeOfWork in src/lib/records/place-of-work.ts), never the company or office address?',
    lines: [
      // #3544 (Codex): a Florida company working in Alabama was a "Florida lead"; get_buying_offices top_places[] missed.
      { re: /^(?!\s*(?:\/\/|\*|\/\*))(?=.*\b(?:(?:recipient|vendor|company|incumbent|contractor|office|awardee)_?(?:[Ss]tate|[Cc]ity|[Ll]ocation|_state|_city|_location)\b(?![(:])|(?:recipient|vendor|company|incumbent|contractor|office|awardee)_?[Aa]ddress\??\.(?:state|city)\b))(?=.*(?:\bstates\b|\bplaces?\b|\bregion|\bfocus\b|\bwant|\.includes\(|\.has\(|===|\.test\())/, paths: PLACE_LOGIC, why: 'place logic reads the company or office address: match where the work is done with placeOfWork()/workIsIn() (src/lib/records/place-of-work.ts)' },
      { re: /\/\^?\((?:\?:)?[^/\n)]*(?:\bcity\b[^/\n)]*\|[^/\n)]*\bstate\b|\bstate\b[^/\n)]*\|[^/\n)]*\bcity\b)[^/\n]*\/[gimsuy]*/, paths: PLACE_LOGIC, why: 'a field-name pattern for place keys (city|state…) also matches recipientState / office_state: read named work-place fields with placeOfWork()' },
    ],
  },
  {
    id: 'T3 resume-and-cache',
    paths: [/^scripts\/eval\/|src\/lib\/evals\//],
    text: [/cost_usd|--resume|\bresume|existsSync\(|cache|fingerprint|\.r\d+\.json/i],
    ask: 'If this run dies and restarts with other flags, what is reused and is it still valid? Are earlier attempt costs carried (alreadySpent/carryAttempts)?',
  },
  {
    id: 'T4 record-identity',
    paths: [/harness\/|coverage|record|dedupe|award|notice|recompete/],
    text: [/notice_id|solicitation_number|\bpiid\b|awardId|generated(?:Internal)?Id|contract_id|\buei\b|candidates/i],
    ask: 'Can one record produce two keys, or a nested object (parent, successor, status check) add one? Use recordKeys() (src/lib/records/record-keys.ts).',
  },
  {
    id: 'T5 parsing-edge-cases',
    paths: [/args\.ts|parse|extract|regex|names\.ts/],
    text: [/new RegExp\(|\.match(?:All)?\(\/|\.replace\(\/|\/[^/\n]*\\d[^/\n]*\/[gimsuy]*/],
    ask: 'Does the test table cover case, trailing punctuation, each delimiter, shortest/longest form, compact vs hyphenated, and a neighbouring marker?',
    lines: [
      // Whole numeric names only (mods, amounts, fiscalYears, mod_numbers); not modules/endpoints/models, and not dates
      // (ISO strings sort correctly as strings).
      // A whole lower-case word or a snake_case suffix (mods, mod_numbers), or a camelCase suffix (fiscalYears): not
      // accounts/conversions/enums, where the numeric name is only the tail of another word.
      { re: /(?:\b|_)(?:mods|modifications|nums|numbers|amounts|versions|counts|years)\.sort\(\s*\)|[a-z](?:Mods|Modifications|Nums|Numbers|Amounts|Versions|Counts|Years)\.sort\(\s*\)/, why: 'sort() with no comparator sorts numbers as strings ("10" before "9")' },
    ],
  },
  {
    id: 'T6 failure-read-as-none',
    paths: [/./],
    text: [/\bcatch\b|\bexcept\b|\btruncat(?:ed|ion|es)\b|\btruncate\(|timeout|status\s*===?\s*['"]unavailable/i],
    ask: 'What does the caller see when this call throws, times out or returns a cut excerpt? Is it different from a real empty result?',
    lines: [
      { re: /catch\s*(?:\([^)]*\))?\s*\{\s*return\s*(?:\[\]|0|false|''|""|\{\}|new (?:Set|Map)\(\))\s*;?\s*\}/, why: 'a failure returns an empty/zero value: the caller cannot tell it from a real "none"' },
      // null is allowed: it is the documented "unknown" (known-traps.md T6), e.g. res.json().catch(() => null).
      { re: /\.catch\(\s*(?:\([^)]*\)|\w+)?\s*=>\s*(?:\[\]|0|false|''|""|\(\{\}\))\s*\)/, why: '.catch(() => empty): a failure becomes "none"' },
      { re: /^\s*except\b[^:]*:\s*(?:return\s*(?:\[\]|0|\{\}|False|set\(\)|""|'')|pass)\s*(?:#.*)?$/, why: 'except → empty/pass: a failure becomes "none"' },
      { re: /^\s*except\b[^:]*:\s*\w+\s*=\s*(?:\[\]|None|0|\{\})\s*(?:#.*)?$/, why: 'except → empty value: check the caller treats it as unknown, not "not found"' },
    ],
    // The same on two lines: `} catch {` / `except X:` followed by `return []` (the usual formatting).
    pairs: [
      { first: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/, next: /^\s*return\s*(?:\[\]|0|false|''|""|\{\}|new (?:Set|Map)\(\))\s*;?\s*$/, why: 'a failure returns an empty/zero value: the caller cannot tell it from a real "none"' },
      { first: /^\s*except\b[^:]*:\s*(?:#.*)?$/, next: /^\s*(?:return\s*(?:\[\]|0|\{\}|False|set\(\)|""|'')|pass)\s*(?:#.*)?$/, why: 'except → empty/pass: a failure becomes "none"' },
    ],
  },
  {
    id: 'T7 incomplete-guard',
    paths: [/\.github\/|stripe|webhook|release\/|merge|auth|consolidation|cron\//],
    text: [/timeout|retry|fallback|kill.?switch|conclusion|AbortSignal/i],
    ask: 'List every path that reaches the guarded action (fallback, retry, resume, second workflow). Is each one checked and tested?',
    lines: [
      { re: /select\(\s*\.status\s*==\s*"completed"/, why: 'filtering to completed runs before picking the newest can read a stale success while a newer run is queued (#3517)' },
    ],
  },
  {
    id: 'T8 twin-drift',
    paths: [/replay|grade|grader|report\.mts|mirror|parity|scripts\/eval\//],
    text: [/same as|mirror|replay|copied from|keep in sync|twin/i],
    ask: 'Is there a second implementation of this rule (route vs replay, app vs MCP, checker vs grader)? Does one import the other, or is there a parity test?',
  },
  {
    id: 'T9 summary-claims-unchecked',
    paths: [/scripts\/eval\/|src\/lib\/evals\/|docs\/research\/|docs\/benchmarks\/|forensic|coverage|report/],
    text: [/never[_ ](?:found|retrieved)|retrieved|omitted|missed|summary|totals?\b/i],
    // Code lint, eval code only: the two counting bugs behind the 2026-12-20 reports.
    lines: [
      { re: /(?:never_retrieved|retrieved_not_(?:used|written))['"]?\]?\s*(?:\+\+|\+=)|totals\[\w+\.fate\]\s*(?:\+\+|\+=)/, paths: /scripts\/eval\/|src\/lib\/evals\//, why: 'adds up per-run fate labels: one record counts once per run. Count per record across runs (missForensics in src/lib/evals/miss-forensics.ts)' },
      { re: /const\s+\w*ID\w*\s*=\s*\/.*\[A-Z0-9/, paths: /scripts\/eval\/|src\/lib\/evals\//, why: 'a private record-id regex: use recordIds() from src/lib/evals/miss-forensics.ts (drops reports, and pair it with entityIds() for UEIs)' },
    ],
    ask: 'Does every claim in the summary survive the per-run rows? Per record across runs, not per run pair (assertNeverFound() for "never found")? Excluded ids (UEI, dates, codes) counted? Largest share named? What does the data NOT justify building?',
  },
];

const TRAP_OK = /(?:\/\/|#)\s*trap-ok:\s*\S.{9,}/;

/** { file: [added lines] } from a unified diff (git diff -U0). */
/** Marks a hunk boundary inside a file's added lines: lines on either side are not adjacent in the source. */
export const HUNK_BREAK = '\u0000hunk';

export function addedLines(diff) {
  const out = {};
  let file = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { file = line.startsWith('+++ b/') ? line.slice(6) : null; if (file) out[file] ??= []; continue; }
    // A new hunk (or an unchanged/removed line between additions) breaks adjacency for the two-line patterns.
    if (file && (line.startsWith('@@') || line.startsWith(' ') || line.startsWith('-')) && out[file].length && out[file].at(-1) !== HUNK_BREAK) {
      out[file].push(HUNK_BREAK);
      continue;
    }
    if (file && line.startsWith('+') && !line.startsWith('+++')) out[file].push(line.slice(1));
  }
  return out;
}

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|py|sql|ya?ml|sh)$/;
const IS_TEST = /(\.test\.|\.spec\.|__fixtures__|\/fixtures\/|(?:^|\/)test_[^/]*\.py$|_test\.py$)/;

/** The next non-blank line after i, by index (no copy: the repo scan reads 100k-line files). */
function nextNonBlank(lines, i) {
  for (let j = i + 1; j < lines.length; j++) if (lines[j].trim() !== '') return lines[j];
  return undefined;
}

/** Indexes where a two-line pattern matches: the next non-blank line, never across a hunk break; trap-ok on either line accepts it. */
function pairHits(pr, lines) {
  const out = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i];
    if (!pr.first.test(a)) continue; // cheap test first: most lines never start a pair
    const b = nextNonBlank(lines, i);
    if (b === undefined || b === HUNK_BREAK || !pr.next.test(b) || TRAP_OK.test(a) || TRAP_OK.test(b)) continue;
    out.push(i);
  }
  return out;
}

/** Which traps a diff touches, and the added lines that match a trap pattern. Tests and docs are not scanned. */
export function scanTraps(files) {
  const touched = [];
  const findings = [];
  for (const trap of TRAPS) {
    let hit = false;
    for (const [file, lines] of Object.entries(files)) {
      if (!CODE.test(file) || IS_TEST.test(file)) continue;
      const body = lines.join('\n');
      if (trap.paths.some((p) => p.test(file)) && trap.text.some((t) => t.test(body))) hit = true;
      for (const l of trap.lines ?? []) {
        for (const line of lines) {
          if ((!l.paths || l.paths.test(file)) && l.re.test(line) && !TRAP_OK.test(line)) { findings.push({ trap: trap.id, file, line: line.trim().slice(0, 160), why: l.why }); hit = true; }
        }
      }
      for (const pr of trap.pairs ?? []) {
        for (const i of pairHits(pr, lines)) {
          const b = nextNonBlank(lines, i);
          findings.push({ trap: trap.id, file, line: `${lines[i].trim()} ${b.trim()}`.slice(0, 160), why: pr.why }); hit = true;
        }
      }
    }
    if (hit) touched.push(trap);
  }
  return { touched, findings };
}

/**
 * Rule S1 (known-traps.md, "Tool-output state matrix"): code that reads tool output (`_meta`, `result_state`,
 * `ignored_args`, `recordKeys(`) ships with tests for every state a tool can return. The heuristic floor: the test
 * files in the same diff must show each state at least once. Waive with a `// state-matrix-ok: <why>` comment in that file.
 */
// READS only: a property read or a comparison, never a producer writing `_meta: {` (src/mcp/tools/ is the producer side).
export const TOOL_OUTPUT_READER =
  /\??\._meta\b(?!\s*[:=](?!=))|\[['"]_meta['"]\]|\.get\(\s*['"](?:_meta|result_state)['"]|\bresult_state\s*[!=]==?|\.result_state\b(?!\s*[:=](?!=))|\.ignored_args\b|\brecordKeys\(/;
const PRODUCER = /^src\/mcp\/tools\//;
const Q = `['"]`;
const key = (k) => `${Q}?${k}${Q}?\\s*:\\s*`;
export const TOOL_STATES = [
  // Keys bare or quoted, values in single or double quotes (TS objects and JSON fixtures alike).
  { state: 'ok (rows returned)', re: new RegExp(`${key('result_state')}${Q}results${Q}|${key('status')}${Q}grounded${Q}|${key('ok')}true\\b`) },
  { state: 'empty (verified none)', re: new RegExp(`${key('result_state')}${Q}none_found${Q}|${key('status')}${Q}empty${Q}`) },
  { state: 'error (ok:false / error)', re: new RegExp(`${key('ok')}false\\b|${key('error')}${Q}`) },
  { state: 'partial / dropped argument', re: new RegExp(`${key('ignored_args')}\\[\\s*[{'"]|${key('result_state')}${Q}(?:partial|filter_not_applied)${Q}|${key('coverage')}${Q}partial${Q}`) },
  // A tool timeout, not a test-runner option: statement_timeout, narrowed_search, degraded true, or 'unavailable'.
  { state: 'timeout / unavailable / narrowed', re: new RegExp(`statement_timeout|narrowed_search|${key('degraded')}true|${Q}unavailable${Q}`) },
];
/**
 * A waiver is a COMMENT in the file it waives (`// state-matrix-ok: <why>`, `# fixtures-ok: <why>`), about that file
 * only (Neon on #3547: a test's string literal naming the waivers waived S1/R1/R2 for the whole diff). Never in a test,
 * in this script (its help text names every waiver) or in the docs. `readSource(f)` adds the file's text on disk, so a
 * later one-line edit keeps the waiver written earlier.
 */
const waiver = (name) => new RegExp(`(?:\\/\\/|#|\\/\\*|^\\s*\\*)\\s*${name}:\\s*\\S.{9,}`);
const STATE_MATRIX_OK = waiver('state-matrix-ok');
const waivedFile = (files, f, re, readSource = null) => {
  if (f === 'scripts/self-check.mjs' || f.startsWith('docs/') || IS_TEST.test(f)) return false;
  return [...(files[f] ?? []), ...(readSource ? readSource(f) : [])].some((l) => re.test(l));
};

/** The file's current text on disk, for waivers written in an earlier commit. */
export function sourceOnDisk(root) {
  return (file) => { const p = join(root, file); return existsSync(p) ? readFileSync(p, 'utf8').split('\n') : []; };
}

/** A reader's sibling tests on disk: `x.ts` → `x.test.ts`, `x.unit.test.ts`, `x.spec.ts` in the same folder. */
export function siblingTests(root) {
  return (file) => {
    const m = file.match(/^(.*\/)?([^/]+?)\.(m?[jt]sx?|cts|py)$/);
    if (!m) return [];
    const [, dir = '', base, ext] = m;
    const names = ext === 'py' ? [`test_${base}.py`, `${base}_test.py`] : ['test', 'unit.test', 'spec'].map((k) => `${base}.${k}.${ext}`);
    return names.map((n) => join(root, dir, n)).filter((p) => existsSync(p)).flatMap((p) => readFileSync(p, 'utf8').split('\n'));
  };
}

export function stateMatrixGaps(files, readTests = null, readSource = null) {
  const readers = Object.entries(files).filter(([f, lines]) =>
    CODE.test(f) && !IS_TEST.test(f) && !PRODUCER.test(f) && f !== 'scripts/self-check.mjs' &&
    lines.some((l) => TOOL_OUTPUT_READER.test(l))).map(([f]) => f)
    .filter((f) => !waivedFile(files, f, STATE_MATRIX_OK, readSource)); // waived per file, never diff-wide
  if (!readers.length) return { readers, missing: [] };
  // The tests in the diff PLUS each reader's existing sibling tests: a one-line fix to an already-tested reader passes.
  const tests = [
    ...Object.entries(files).filter(([f]) => IS_TEST.test(f)).flatMap(([, lines]) => lines),
    ...readers.flatMap((f) => (readTests ? readTests(f) : [])),
  ].join('\n');
  return { readers, missing: TOOL_STATES.filter((s) => !s.re.test(tests)).map((s) => s.state) };
}

/**
 * Rule R1 (known-traps.md, "R1 Motivating-case fixtures"): a NEW check, lint, guard, classifier or matcher ships the
 * real examples that prompted it, verbatim, plus cases that must not fire. Floor: its tests (in the diff or beside it)
 * name a `motivating` case set and both `shouldFire` and `shouldNotFire` cases. Waive with a `// fixtures-ok: <why>` comment in that file.
 */
export const RULE_FILE = /^(?:src|scripts)\/(?:.*\/)?[^/]*(?:lint|check|guard|classif|detect|matcher|filter|rule|audit)[^/]*\.(?:m?[jt]s|mts|py)$/i;
const FIXTURES_OK = waiver('fixtures-ok');
export function ruleFixtureGaps(files, newFiles, readTests = null, readSource = null) {
  const rules = newFiles.filter((f) => RULE_FILE.test(f) && !IS_TEST.test(f) && !/\.fixtures\./.test(f) &&
    !waivedFile(files, f, FIXTURES_OK, readSource));
  if (!rules.length) return [];
  const diffTests = Object.entries(files).filter(([f]) => IS_TEST.test(f) || /\.fixtures\./.test(f));
  return rules.filter((f) => {
    const base = f.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
    const text = [
      ...diffTests.filter(([t]) => t.includes(base)).flatMap(([, l]) => l),
      ...(readTests ? readTests(f) : []),
    ].join('\n');
    return !(/\bmotivating\b/i.test(text) && /\bshouldFire\b/.test(text) && /\bshouldNotFire\b/.test(text));
  });
}

/**
 * Rule R2 (known-traps.md, "R2 Unknown-matrix tests"): a function that can answer "unknown" (returns `boolean | null`,
 * or a value union with null/'unknown') ships tests that expect the unknown answer for missing fields, partial detail
 * and unknown values. Floor: some test of it expects null / 'unknown'. Waive with a `// unknown-matrix-ok: <why>` comment in that file.
 */
export const TRISTATE_DECL = /\)\s*:\s*(?:boolean\s*\|\s*null|null\s*\|\s*boolean)\b|=>\s*(?:boolean\s*\|\s*null|null\s*\|\s*boolean)\b/;
const UNKNOWN_OK = waiver('unknown-matrix-ok');
const EXPECTS_UNKNOWN = /\.toBeNull\(\)|\.to(?:Strict)?(?:Equal|Be)\(\s*(?:null|['"`]unknown['"`])\s*\)/;
export function unknownMatrixGaps(files, readTests = null, readSource = null) {
  const readers = Object.entries(files).filter(([f, lines]) =>
    CODE.test(f) && !IS_TEST.test(f) && f !== 'scripts/self-check.mjs' && lines.some((l) => TRISTATE_DECL.test(l))).map(([f]) => f)
    .filter((f) => !waivedFile(files, f, UNKNOWN_OK, readSource));
  if (!readers.length) return [];
  const diffTests = Object.entries(files).filter(([f]) => IS_TEST.test(f));
  return readers.filter((f) => {
    const base = f.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
    const text = [...diffTests.filter(([t]) => t.includes(base)).flatMap(([, l]) => l), ...(readTests ? readTests(f) : [])].join('\n');
    return !EXPECTS_UNKNOWN.test(text);
  });
}

/**
 * Rule S2 (known-traps.md, "New checks: measure the whole repo first"): every line pattern run over every tracked
 * code file, with its hit count and samples. A pattern that fires hundreds of times on code nobody calls a bug is a
 * false-positive generator; the count goes in the PR body so the reviewer sees it before review.
 */
export function repoScan(listFiles, read) {
  const files = listFiles().filter((f) => CODE.test(f) && !IS_TEST.test(f) && !f.startsWith('docs/'));
  const out = [];
  for (const trap of TRAPS) {
    for (const l of [...(trap.lines ?? []).map((x) => ({ ...x, kind: 'line' })), ...(trap.pairs ?? []).map((x) => ({ ...x, kind: 'pair' }))]) {
      let hits = 0;
      const samples = [];
      for (const f of files) {
        let lines;
        try { lines = read(f).split('\n'); } catch { continue; } // trap-ok: unreadable file (deleted in the work tree) is skipped, not counted
        // The same matching as scanTraps (one rule, T8): line patterns per line, pairs via pairHits.
        if (l.paths && !l.paths.test(f)) continue;
        const idx = l.kind === 'line' ? lines.flatMap((a, i) => (l.re.test(a) && !TRAP_OK.test(a) ? [i] : [])) : pairHits(l, lines);
        for (const i of idx) { hits++; if (samples.length < 3) samples.push(`${f}:${i + 1}`); }
      }
      out.push({ trap: trap.id, why: l.why, hits, samples });
    }
  }
  return out;
}

export function repoScanBlock(rows) {
  return ['## New-rule repo scan', '', '| Trap | Pattern | Hits in repo | Samples |', '|---|---|---:|---|',
    ...rows.map((r) => `| ${r.trap.split(' ')[0]} | ${r.why} | ${r.hits} | ${r.samples.join(', ')} |`), '',
    'Read the samples: hits on code that is not a bug are false positives. Narrow the pattern or say why the count is expected.'].join('\n');
}

/** The block to paste into the PR body. */
// R3 (known-traps.md, "R3 Break-it pass"): every PR body lists the probes its author tried against its own diff.
const BREAK_IT = '- **R3 break-it pass**: Ran `/code-review` at high effort on this diff and fixed what it found? List the inputs you tried to break it with (real motivating case, paraphrase, negation, two items in one sentence, multi-line, missing field, partial detail, unknown value).\n  - Probes: ';
export function selfReviewBlock(touched) {
  if (!touched.length) return `## Self-review\n\nNo known trap matched this diff (docs/agents/known-traps.md).\n\n${BREAK_IT}`;
  return ['## Self-review', '', 'Known traps this diff touches (docs/agents/known-traps.md):', '',
    ...touched.map((t) => `- **${t.id}**: ${t.ask}\n  - Answer: `), BREAK_IT].join('\n');
}

function git(args) { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }); }

function diffText() {
  let base;
  try { base = git(['merge-base', 'origin/main', 'HEAD']).trim(); } catch { throw new Error('origin/main is unknown: run `git fetch origin main` first'); }
  // Untracked files are new code too: the whole file counts as added.
  const untracked = git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  // Linked worktrees inside the checkout (.worktrees/, .claude/worktrees/) and dependencies are other trees, not this diff.
  const OTHER_TREE = /^(?:\.worktrees|\.claude\/worktrees)\/|(?:^|\/)node_modules\//;
  const extra = untracked.filter((f) => CODE.test(f) && !OTHER_TREE.test(f)).map((f) =>
    `+++ b/${f}\n${readFileSync(join(ROOT, f), 'utf8').split('\n').map((l) => `+${l}`).join('\n')}`);
  return [git(['diff', '-U0', base]), ...extra].join('\n');
}

/** Files this branch ADDS (R1 applies to new checks; an edit to an old one is covered by S2 and review). */
function newFilesInDiff() {
  let base;
  try { base = git(['merge-base', 'origin/main', 'HEAD']).trim(); } catch { return []; } // trap-ok: no base means diffText() already failed loudly
  const added = git(['diff', '--name-only', '--diff-filter=A', base]).split('\n').filter(Boolean);
  const untracked = git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  return [...new Set([...added, ...untracked])];
}

function run(label, cmd, args) {
  console.log(`\n▶ ${label}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  const ok = r.status === 0;
  console.log(ok ? `✓ ${label}` : `✗ ${label} (exit ${r.status})`);
  return ok;
}

function selfTest() {
  const diff = [
    '+++ b/scripts/x.py',
    '+    except Exception: return []', // trap-ok: sample diff for the self-test
    '+    except Exception: return []  # trap-ok: cache miss, caller refetches', // trap-ok: sample diff for the self-test
    '+++ b/src/lib/a.ts',
    '+  try { x() } catch { return []; }', // trap-ok: sample diff for the self-test
    '+  const ids = mods.sort();', // trap-ok: sample diff for the self-test
    '+  return fetch(u).catch(() => []);', // trap-ok: sample diff for the self-test
    '+  const body = await res.json().catch(() => null);', // null is the documented unknown: not a finding
    '+++ b/src/lib/a.unit.test.ts',
    '+  try { x() } catch { return []; }', // trap-ok: sample diff for the self-test
  ].join('\n');
  const { findings, touched } = scanTraps(addedLines(diff));
  const want = [['scripts/x.py', 'T6'], ['src/lib/a.ts', 'T6'], ['src/lib/a.ts', 'T5'], ['src/lib/a.ts', 'T6']];
  const got = findings.map((f) => [f.file, f.trap.slice(0, 2)]).sort();
  const ok = JSON.stringify(got) === JSON.stringify(want.sort()) && touched.some((t) => t.id.startsWith('T6'));
  const doc = readFileSync(join(ROOT, 'docs/agents/known-traps.md'), 'utf8');
  const missing = TRAPS.filter((t) => !doc.includes(`## ${t.id}\n`)).map((t) => t.id);
  if (!ok || missing.length) { console.error('✗ self-check self-test', { got, want, missing }); return 1; }
  console.log('✓ self-check self-test');
  return 0;
}

function main(argv) {
  if (argv.includes('--self-test')) return selfTest();
  if (argv.includes('--repo-scan')) {
    // Standalone: the whole-repo table only (no gate, no eslint, no diff), so it runs anywhere, even without node_modules.
    console.log(repoScanBlock(repoScan(() => git(['ls-files']).split('\n').filter(Boolean), (f) => readFileSync(join(ROOT, f), 'utf8'))));
    return 0;
  }
  const files = addedLines(diffText());
  let ok = true;
  if (!argv.includes('--traps-only')) {
    ok = run('pre-push gate (tsc, audits, changed-scope unit tests)', 'bash', ['.githooks/pre-push']) && ok;
    const lintable = Object.keys(files).filter((f) => /\.(ts|tsx|js|mjs|mts)$/.test(f) && !f.startsWith('docs/'));
    const existing = lintable.filter((f) => existsSync(join(ROOT, f)));
    if (existing.length) ok = run(`eslint (${existing.length} changed files)`, 'npx', ['eslint', '--no-warn-ignored', ...existing]) && ok;
  }
  const { touched, findings } = scanTraps(files);
  console.log('\n▶ known-trap scan (docs/agents/known-traps.md)');
  for (const f of findings) console.log(`  ✗ ${f.trap}  ${f.file}: ${f.line}\n      ${f.why} (accept with "trap-ok: <why>")`);
  if (findings.length) ok = false;
  const sm = stateMatrixGaps(files, siblingTests(ROOT), sourceOnDisk(ROOT));
  if (sm.missing.length) {
    console.log(`\n▶ tool-output state matrix (S1): ${sm.readers.join(', ')} read tool output; no test in this diff covers:`);
    for (const m of sm.missing) console.log(`  ✗ ${m}`);
    console.log('  Add a test per state using the real payload shape from the tool source, or waive with a "// state-matrix-ok: <why>" comment in that file.');
    ok = false;
  }
  const newFiles = newFilesInDiff();
  const r1 = ruleFixtureGaps(files, newFiles, siblingTests(ROOT), sourceOnDisk(ROOT));
  if (r1.length) {
    console.log('\n▶ motivating-case fixtures (R1): new check / lint / guard / classifier without fixtures:');
    for (const f of r1) console.log(`  ✗ ${f}`);
    console.log('  Add tests with a `motivating` set (the real cases, verbatim), `shouldFire` and `shouldNotFire` cases (paraphrase, negation, two items in one sentence, multi-line), or waive with a "// fixtures-ok: <why>" comment in that file.');
    ok = false;
  }
  const r2 = unknownMatrixGaps(files, siblingTests(ROOT), sourceOnDisk(ROOT));
  if (r2.length) {
    console.log('\n▶ unknown-matrix tests (R2): these return true / false / null, but no test expects the unknown (null):');
    for (const f of r2) console.log(`  ✗ ${f}`);
    console.log('  Test missing fields, partial detail (state only, city only, country only) and unknown values; they must come back null, never false. Or waive with a "// unknown-matrix-ok: <why>" comment in that file.');
    ok = false;
  }
  // S2: a change to a check measures its patterns over the whole repo before review.
  const checkChanged = Object.keys(files).some((f) => f === 'scripts/self-check.mjs' || /^scripts\/audit-[^/]+\.mjs$/.test(f));
  if (checkChanged) {
    const rows = repoScan(() => git(['ls-files']).split('\n').filter(Boolean), (f) => readFileSync(join(ROOT, f), 'utf8'));
    console.log(`\n${repoScanBlock(rows)}\n`);
    if (Object.keys(files).some((f) => /^scripts\/audit-[^/]+\.mjs$/.test(f))) {
      console.log('  An audit script changed: also run it against the whole repo and put its finding count in the PR body.');
    }
  }
  console.log(`\n${selfReviewBlock(touched)}\n`);
  console.log(ok ? '✓ self-check passed. Paste the Self-review block into the PR body, answer it, then request review.'
    : '✗ self-check found problems. Fix them before requesting review.');
  return ok ? 0 : 1;
}

// realpath both sides: a symlinked path to the script (macOS /tmp → /private/tmp) must still run it.
function isEntry() {
  const self = fileURLToPath(import.meta.url);
  if (!process.argv[1]) return false;
  // An unresolvable path falls back to the plain comparison rather than silently not running.
  try { return realpathSync(self) === realpathSync(process.argv[1]); } catch { return self === process.argv[1]; }
}
if (isEntry()) process.exit(main(process.argv.slice(2)));

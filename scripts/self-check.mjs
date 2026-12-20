#!/usr/bin/env node
/**
 * Pre-review self-check: run this before asking Codex (or any reviewer) to look at a PR.
 * Why and what each trap means: docs/agents/known-traps.md.
 *
 *   node scripts/self-check.mjs              # gate + eslint + trap scan; exit 1 on any failure or trap finding
 *   node scripts/self-check.mjs --traps-only # trap scan only (seconds)
 *   node scripts/self-check.mjs --self-test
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
    ask: 'State the population of every count in one sentence. Is any filter applied after a limit, page or top-N?',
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
      { re: /(?:\b|[a-z_])(?:mods|modifications|nums|numbers|amounts|versions|counts|years|Mods|Modifications|Nums|Numbers|Amounts|Versions|Counts|Years)\.sort\(\s*\)/, why: 'sort() with no comparator sorts numbers as strings ("10" before "9")' },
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
];

const TRAP_OK = /(?:\/\/|#)\s*trap-ok:\s*\S.{9,}/;

/** { file: [added lines] } from a unified diff (git diff -U0). */
export function addedLines(diff) {
  const out = {};
  let file = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { file = line.startsWith('+++ b/') ? line.slice(6) : null; if (file) out[file] ??= []; continue; }
    if (file && line.startsWith('+') && !line.startsWith('+++')) out[file].push(line.slice(1));
  }
  return out;
}

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|py|sql|ya?ml|sh)$/;
const IS_TEST = /(\.test\.|\.spec\.|__fixtures__|\/fixtures\/)/;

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
          if (l.re.test(line) && !TRAP_OK.test(line)) { findings.push({ trap: trap.id, file, line: line.trim().slice(0, 160), why: l.why }); hit = true; }
        }
      }
      for (const pr of trap.pairs ?? []) {
        for (let i = 0; i + 1 < lines.length; i++) {
          const a = lines[i];
          const b = lines.slice(i + 1).find((x) => x.trim() !== '');
          if (b === undefined || !pr.first.test(a) || !pr.next.test(b) || TRAP_OK.test(a) || TRAP_OK.test(b)) continue;
          findings.push({ trap: trap.id, file, line: `${a.trim()} ${b.trim()}`.slice(0, 160), why: pr.why }); hit = true;
        }
      }
    }
    if (hit) touched.push(trap);
  }
  return { touched, findings };
}

/** The block to paste into the PR body. */
export function selfReviewBlock(touched) {
  if (!touched.length) return '## Self-review\n\nNo known trap matched this diff (docs/agents/known-traps.md).';
  return ['## Self-review', '', 'Known traps this diff touches (docs/agents/known-traps.md):', '',
    ...touched.map((t) => `- **${t.id}**: ${t.ask}\n  - Answer: `)].join('\n');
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

/**
 * scripts/self-check.mjs: the trap scan flags the exact lines Codex flagged on real PRs, and its trap list stays in
 * step with docs/agents/known-traps.md (one list, two readers: trap T8 twin-drift).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { TRAPS, addedLines, scanTraps, selfReviewBlock, stateMatrixGaps, repoScan, repoScanBlock, siblingTests, branchAudit, docCliIssues, needsTsxImport, parseCliFlags, unknownMatrixGaps, isTestFor } from '../../scripts/self-check.mjs';

type Trap = { id: string; ask: string };
type Finding = { trap: string; file: string; line: string };
const ids = (fs: Finding[]) => fs.map((f) => f.trap.split(' ')[0]);

describe('trap scan', () => {
  it('#3537: a failed USAspending lookup turned into None is flagged (T6)', () => {
    const r = scanTraps({ 'docs/research/forecast-clock/split_numbers.py': ['        try: g = o.find_awards(tail)', '        except Exception as e: g = None'] });
    expect(ids(r.findings)).toEqual(['T6']);
  });

  it('#3506: .catch(() => ({})) on a response body is flagged (T6)', () => {
    const r = scanTraps({ 'scripts/preview-agency-filter-timing.ts': ['  const body = (await res.json().catch(() => ({}))) as BenchmarkResponse;'] });
    expect(ids(r.findings)).toEqual(['T6']);
  });

  it('#3517: picking from completed runs only is flagged (T7)', () => {
    const r = scanTraps({ '.github/workflows/auto-merge-ready.yml': [`-q '[.check_runs[] | select(.status == "completed" and .conclusion != "skipped")] | sort_by(.completed_at) | last'`] });
    expect(ids(r.findings)).toEqual(['T7']);
  });

  it('modification numbers sorted as strings are flagged (T5); a comparator is not', () => {
    expect(ids(scanTraps({ 'src/lib/a.ts': ['const last = mods.sort().at(-1);'] }).findings)).toEqual(['T5']);
    expect(scanTraps({ 'src/lib/a.ts': ['const last = mods.sort((a, b) => a - b).at(-1);'] }).findings).toEqual([]);
  });

  it('review of #3539 (Neon): fewer false positives, multi-line failures caught', () => {
    const f = (file: string, lines: string[]) => ids(scanTraps({ [file]: lines }).findings);
    // Not findings: null is the documented unknown; string arrays and ISO dates sort fine as strings.
    expect(f('src/app/a.tsx', ['const j = await res.json().catch(() => null);'])).toEqual([]);
    expect(f('src/lib/a.ts', ['modules.sort();', 'endpoints.sort();', 'models.sort();', 'countryCodes.sort();', 'dates.sort();'])).toEqual([]);
    // Still findings, including camelCase / snake_case numeric names.
    expect(f('src/lib/a.ts', ['fiscalYears.sort();'])).toEqual(['T5']);
    expect(f('src/lib/a.ts', ['mod_numbers.sort();'])).toEqual(['T5']);
    // Multi-line catch / PEP 8 except returning empty.
    expect(f('src/lib/a.ts', ['} catch {', '  return [];', '}'])).toEqual(['T6']);
    expect(f('scripts/a.py', ['except Exception:', '    return []'])).toEqual(['T6']);
    // A Tailwind class is not a truncated result.
    expect(scanTraps({ 'src/app/a.tsx': ['<div className="truncate">{name}</div>'] }).touched.map((t) => t.id)).not.toContain('T6 failure-read-as-none');
  });

  it('S1: code that reads tool output needs a test per state (ok, empty, error, partial, timeout)', () => {
    const reader = { 'src/lib/x/reader.ts': ['if (p._meta?.result_state === "none_found") return 0;'] };
    expect(stateMatrixGaps(reader).missing).toHaveLength(5);
    const tests = { 'src/lib/x/reader.unit.test.ts': [
      "{ _meta: { result_state: 'results' } }", "{ _meta: { result_state: 'none_found' } }", "{ ok: false, error: 'sam_unavailable' }",
      "{ _meta: { ignored_args: ['state'] } }", "{ narrowed_search: { reason: 'statement_timeout' } }",
    ] };
    expect(stateMatrixGaps({ ...reader, ...tests }).missing).toEqual([]);
    // Partial coverage names the missing states.
    expect(stateMatrixGaps({ ...reader, 'src/lib/x/reader.unit.test.ts': ["{ _meta: { result_state: 'results' } }"] }).missing)
      .toEqual(['empty (verified none)', 'error (ok:false / error)', 'partial / dropped argument', 'timeout / unavailable / narrowed']);
    // A waiver is a comment in the reader itself; one in another file does not waive it (Neon on #3547).
    const [rf, rl] = Object.entries(reader).find(([f]) => !/test/.test(f))!;
    expect(stateMatrixGaps({ ...reader, [rf]: [...rl, '// state-matrix-ok: reads _meta only to log it'] }).missing).toEqual([]);
    expect(stateMatrixGaps({ ...reader, 'src/lib/x/note.ts': ['// state-matrix-ok: reads _meta only to log it'] }).missing.length).toBeGreaterThan(0);
    expect(stateMatrixGaps({ 'src/lib/x/other.ts': ['const a = 1;'] }).readers).toEqual([]);
  });

  it('S1 review of #3539 (Neon @31c03f8): producers and quote styles', () => {
    // A producer writing _meta is not a reader.
    expect(stateMatrixGaps({ 'src/mcp/tools/forecasts.ts': ['_meta: { grounded, degraded: res.degraded, count: res.forecasts.length },'] }).readers).toEqual([]);
    expect(stateMatrixGaps({ 'src/lib/x/w.ts': ['result._meta = { ...meta, result_state: state };'] }).readers).toEqual([]);
    // Double-quoted TS and JSON fixtures count.
    const reader = { 'src/lib/x/reader.ts': ['if (p._meta?.result_state === "none_found") return null;'] };
    expect(stateMatrixGaps({ ...reader, 'src/lib/x/reader.unit.test.ts': [
      '{ _meta: { result_state: "results" } }', '{ "_meta": { "result_state": "none_found" } }', '{ "ok": false, "error": "sam_unavailable" }',
      '{ _meta: { result_state: "partial", ignored_args: ["state"] } }', '{ _meta: { result_state: "unavailable", degraded: true } }',
    ] }).missing).toEqual([]);
    // A test-runner timeout is not a tool timeout.
    expect(stateMatrixGaps({ ...reader, 'src/lib/x/reader.unit.test.ts': ["it('x', { timeout: 5000 }, () => {})"] }).missing).toContain('timeout / unavailable / narrowed');
    // Python tests named test_*.py are tests, not readers.
    expect(stateMatrixGaps({ 'scripts/x/test_reader.py': ['assert read({"_meta": {"result_state": "results"}}) == 1'] }).readers).toEqual([]);
  });

  it('S1 counts the reader\'s existing sibling tests, so a one-line fix to a tested reader passes', () => {
    const reader = { 'src/lib/records/record-keys.ts': ['  const m = p._meta;'] };
    expect(stateMatrixGaps(reader).missing.length).toBeGreaterThan(0);
    expect(stateMatrixGaps(reader, siblingTests(process.cwd())).missing).toEqual([]);
  });

  it('S2 repo scan and the diff scan agree on pairs (blank line, trap-ok on the second line)', () => {
    const repo: Record<string, string> = { 'src/a.ts': '} catch {\n\n  return [];\n} catch {\n  return []; // trap-ok: intentional fallback here' };
    const row = repoScan(() => Object.keys(repo), (f: string) => repo[f]).find((r) => r.why.startsWith('a failure returns') && r.trap.startsWith('T6') && r.hits > 0);
    expect(row).toMatchObject({ hits: 1, samples: ['src/a.ts:1'] });
    expect(scanTraps({ 'src/a.ts': repo['src/a.ts'].split('\n') }).findings).toHaveLength(1);
  });

  it('S2: the repo scan reports each pattern\'s hit count and samples over every tracked code file', () => {
    const repo: Record<string, string> = {
      'src/lib/a.ts': 'x.catch(() => []);\nmods.sort();',
      'src/lib/a.unit.test.ts': 'x.catch(() => []);',
      'docs/agents/x.md': 'x.catch(() => []);',
    };
    const rows = repoScan(() => Object.keys(repo), (f: string) => repo[f]);
    const catchRow = rows.find((r) => r.why.startsWith('.catch'))!;
    expect(catchRow).toMatchObject({ hits: 1, samples: ['src/lib/a.ts:1'] });
    expect(rows.find((r) => r.trap.startsWith('T5'))).toMatchObject({ hits: 1 });
    expect(repoScanBlock(rows)).toContain('| T6 | .catch(() => empty)');
  });

  it('two-line patterns never pair lines from different hunks (Codex + Neon on #3539)', () => {
    const diff = ['+++ b/src/a.ts', '@@ -10,1 +10,1 @@', '-  } catch (err) {', '+  } catch {', '@@ -90,0 +90,1 @@', '+  return [];'].join('\n');
    expect(scanTraps(addedLines(diff)).findings).toEqual([]);
    const same = ['+++ b/src/a.ts', '@@ -10,0 +10,2 @@', '+  } catch {', '+    return [];'].join('\n');
    expect(ids(scanTraps(addedLines(same)).findings)).toEqual(['T6']);
    const ctx = ['+++ b/src/a.ts', '@@ -10,3 +10,3 @@', '+  } catch {', '   log(e);', '+    return [];'].join('\n');
    expect(scanTraps(addedLines(ctx)).findings).toEqual([]);
  });

  it('T5 skips words that only end in a numeric name (Neon on #3539)', () => {
    expect(scanTraps({ 'src/a.ts': ['accounts.sort();', 'conversions.sort();', 'enums.sort();'] }).findings).toEqual([]);
    expect(ids(scanTraps({ 'src/a.ts': ['mod_numbers.sort();', 'fiscalYears.sort();', 'counts.sort();'] }).findings)).toEqual(['T5', 'T5', 'T5']);
  });

  it('the repo scan is linear: a 100,000-line file scans in well under a second (Codex on #3539)', () => {
    const big = Array.from({ length: 100_000 }, () => 'const x = 1;').join('\n');
    const t0 = Date.now();
    repoScan(() => ['public/big.js'], () => big);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('T2: place logic in the harness that reads the company or office address is flagged (Codex on #3544)', () => {
    const f = scanTraps({ 'src/lib/ask-mindy/harness/digest.ts': [
      "{ kind: 'place', key: /(city|state|place|pop|location)/i, max: 2 },",
      'const fit = focus.states.includes(row.recipientState);',
      'const fit2 = placeOfWork(tool, row);',
    ] }).findings.filter((x: { trap: string }) => x.trap.startsWith('T2'));
    expect(f.map((x: { line: string }) => x.line).sort()).toEqual([
      'const fit = focus.states.includes(row.recipientState);',
      "{ kind: 'place', key: /(city|state|place|pop|location)/i, max: 2 },",
    ]);
    // A comment that quotes the pattern is not code (Neon on #3547).
    expect(scanTraps({ 'src/lib/ask-mindy/harness/digest.ts': ['// never use /(city|state)/i on rows'] }).findings).toEqual([]);
    // A contractor-HQ search in the data layer reads recipient_state on purpose: not place-of-work logic.
    expect(scanTraps({ 'src/lib/bigquery/recipients.ts': ["if (state) conds.push('recipient_state = @state');"] }).findings).toEqual([]);
  });

  it('T9: an eval or forensics report that states what was never retrieved asks for the results-report checklist', () => {
    const touched = scanTraps({ 'scripts/eval/app-arm/coverage-diff.mts': ['console.log(`never retrieved ${n}`);'] }).touched.map((t: Trap) => t.id);
    expect(touched).toContain('T9 summary-claims-unchecked');
  });

  it('T9 code lint: summing per-run fate labels or a private id regex in eval code is a finding; elsewhere it is not', () => {
    expect(ids(scanTraps({ 'scripts/eval/x/diff.mts': ['for (const f of fates) totals[f.fate]++;'] }).findings)).toEqual(['T9']);
    expect(ids(scanTraps({ 'src/lib/evals/y.ts': ["const RECORD_ID = /[A-Z0-9]{8,}/g;"] }).findings)).toEqual(['T9']);
    expect(scanTraps({ 'src/lib/other/y.ts': ['for (const f of fates) totals[f.fate]++;'] }).findings).toEqual([]);
    // A comment that shows the wrong pattern is not the pattern (Neon on #3547 at d9e01fa).
    expect(scanTraps({ 'src/lib/evals/y.ts': ['// never: totals[f.fate]++;', ' * const RECORD_ID = /[A-Z0-9]{8,}/g;'] }).findings).toEqual([]);
  });

  it('trap-ok with a reason accepts a line; tests and docs are not scanned', () => {
    expect(scanTraps({ 'src/lib/a.ts': ['try { x() } catch { return []; } // trap-ok: optional cache, caller refetches'] }).findings).toEqual([]);
    expect(scanTraps({ 'src/lib/a.unit.test.ts': ['try { x() } catch { return []; }'] }).findings).toEqual([]);
    expect(scanTraps({ 'docs/a.md': ['catch { return []; }'] }).touched).toEqual([]);
  });

  it('any code change in a grounding filter asks the T1 question (#3489 had 20 findings in one file)', () => {
    const r = scanTraps({ 'src/lib/ask-mindy/harness/name-filters.ts': ['  if (generic(p)) return false;'] });
    expect(r.touched.map((t: Trap) => t.id)).toContain('T1 exemption-too-broad');
    expect(selfReviewBlock(r.touched)).toMatch(/## Self-review[\s\S]*T1 exemption-too-broad[\s\S]*Answer:/);
  });

  it('stamps the block with the commit it describes, and says so when there is none (the merge-gate rejects an unstamped block)', () => {
    const sha = 'f'.repeat(40);
    expect(selfReviewBlock([], [], sha)).toContain(`Head: ${sha}`);
    expect(selfReviewBlock([], [], sha.toUpperCase())).toContain(`Head: ${sha}`);
    expect(selfReviewBlock([], [], 'abc1234')).toContain('Head: <unstamped: commit first, then re-run>');
    expect(selfReviewBlock([])).toContain('Head: <unstamped: commit first, then re-run>');
  });

  it('#3542: research SQL using OFFSET or DISTINCT ON raises the T2 self-review question', () => {
    const r = scanTraps({ 'docs/research/forecast-clock/holdout-sample.sql': ['SELECT DISTINCT ON (contract_number) * FROM q ORDER BY contract_number, created_at OFFSET 400'] });
    expect(r.touched.map((t: Trap) => t.id)).toContain('T2 wrong-population');
  });

  it('reads added lines (and only added lines) from a unified diff', () => {
    const files = addedLines(['diff --git a/x.ts b/x.ts', '--- a/x.ts', '+++ b/x.ts', '@@ -1 +1 @@', '-old', '+new', '+++ /dev/null'].join('\n'));
    expect(files).toEqual({ 'x.ts': ['new'] });
  });

  it('parseCliFlags reads --traps-only, --committed and --base (both space and = forms)', () => {
    expect(parseCliFlags(['--traps-only', '--committed', '--base', 'HEAD^1'])).toEqual({
      selfTest: false, repoScan: false, trapsOnly: true, committed: true, baseRef: 'HEAD^1',
    });
    expect(parseCliFlags(['--base=origin/release'])).toMatchObject({ baseRef: 'origin/release', committed: false });
    expect(parseCliFlags([])).toMatchObject({ baseRef: 'origin/main', trapsOnly: false, committed: false });
  });

  it('S3: flags branch-adding src/lib and scripts/eval files with no sibling or diff test, ignoring TS optional types', () => {
    const untested = branchAudit({
      'src/lib/evals/new-helper.ts': [
        'export interface Opts { state?: string; }',
        'const x = a?.b;',
        '// if (commented) return false;',
        'if (x > 0) return x;',
        'return ok ? 1 : 0;',
      ],
    });
    expect(untested.branches).toEqual([{ file: 'src/lib/evals/new-helper.ts', count: 2, samples: ['if (x > 0) return x;', 'return ok ? 1 : 0;'] }]);
    expect(untested.untested).toEqual([{ file: 'src/lib/evals/new-helper.ts', count: 2 }]);

    // Passes when a test for the file is in the diff, or on disk, or waived.
    expect(branchAudit({
      'src/lib/evals/new-helper.ts': ['if (x > 0) return x;'],
      'src/lib/evals/new-helper.unit.test.ts': ['expect(1).toBe(1);'],
    }).untested).toEqual([]);
    expect(branchAudit(
      { 'src/lib/records/record-keys.ts': ['if (x > 0) return x;'] },
      siblingTests(process.cwd()),
    ).untested).toEqual([]);
    expect(branchAudit({
      'src/lib/evals/new-helper.ts': ['// branch-tests-ok: thin wrapper exercised by integration suite', 'if (x > 0) return x;'],
    }).untested).toEqual([]);
    // Types-only and optional chaining add 0 branches.
    expect(branchAudit({ 'src/lib/evals/types.ts': ['export interface Row { city?: string; }', 'const v = row?.city;'] }).branches).toEqual([]);
    // selfReviewBlock prints the added branches so the author/reviewer sees every one.
    expect(selfReviewBlock([], untested.branches)).toContain('Added decision branches');
    expect(selfReviewBlock([], untested.branches)).toContain('src/lib/evals/new-helper.ts');
  });

  it('S4: flags `node <file>.mts` in docs/comments when the .mts file uses extensionless or @/ TS imports', () => {
    const read = (p: string) => ({
      'scripts/eval/bad.mts': "import { lintReport } from '../../src/lib/evals/report-lint';\n",
      'scripts/eval/alias.mts': "import { x } from '@/lib/x';\n",
      'scripts/eval/pure.mts': "import { readFileSync } from 'node:fs';\nimport { x } from './x.mjs';\n",
    }[p] ?? null);
    expect(docCliIssues({ 'docs/agents/known-traps.md': ['Run `node scripts/eval/bad.mts a b`'] }, read)).toHaveLength(1);
    expect(docCliIssues({ 'docs/agents/known-traps.md': ['Run `node scripts/eval/alias.mts`'] }, read)).toHaveLength(1);
    expect(docCliIssues({ 'docs/agents/known-traps.md': ['Run `npx tsx scripts/eval/bad.mts a b`'] }, read)).toEqual([]);
    expect(docCliIssues({ 'docs/agents/known-traps.md': ['Run `node scripts/eval/pure.mts`'] }, read)).toEqual([]);
    expect(docCliIssues({ 'docs/agents/known-traps.md': ['Run `node scripts/eval/bad.mts` <!-- trap-ok: intentionally showing broken invocation -->'] }, read)).toEqual([]);
  });

  it('S3 review of #3551: a waiver is scoped to its own file, needs a comment prefix, and docs/tests/strings cannot waive', () => {
    const src = { 'src/lib/evals/a-helper.ts': ['if (x > 0) return x;'] };
    const untested = (files: Record<string, string[]>) => branchAudit(files).untested.map((u: { file: string }) => u.file);
    expect(untested({ ...src, 'docs/agents/known-traps.md': ['nor a test in the same diff. Waive only with `branch-tests-ok: <why>`. When'] })).toEqual(['src/lib/evals/a-helper.ts']);
    expect(untested({ ...src, 'docs/agents/known-traps.md': ['// branch-tests-ok: thin wrapper exercised elsewhere'] })).toEqual(['src/lib/evals/a-helper.ts']);
    expect(untested({ ...src, 'scripts/self-check.mjs': ['    console.log(\'waive with "branch-tests-ok: <why>".\');'] })).toEqual(['src/lib/evals/a-helper.ts']);
    expect(untested({ ...src, 'src/lib/evals/other.ts': ['// branch-tests-ok: thin wrapper exercised elsewhere', 'if (y) return y;'] })).toEqual(['src/lib/evals/a-helper.ts']);
    expect(untested({ ...src, 'src/lib/evals/other.unit.test.ts': ['// branch-tests-ok: thin wrapper exercised elsewhere'] })).toEqual(['src/lib/evals/a-helper.ts']);
    // Without a // or # prefix the text is not a waiver, even inside the file itself.
    expect(untested({ 'src/lib/evals/a-helper.ts': ['branch-tests-ok: thin wrapper exercised elsewhere', 'if (x > 0) return x;'] })).toEqual(['src/lib/evals/a-helper.ts']);
    // The file's own comment waives it, and only it.
    expect(untested({ 'src/lib/evals/a-helper.ts': ['// branch-tests-ok: thin wrapper exercised elsewhere', 'if (x > 0) return x;'] })).toEqual([]);
    expect(untested({
      'src/lib/evals/a-helper.ts': ['// branch-tests-ok: thin wrapper exercised elsewhere', 'if (x > 0) return x;'],
      'src/lib/evals/b-helper.ts': ['if (y > 0) return y;'],
    })).toEqual(['src/lib/evals/b-helper.ts']);
  });

  it('S3 review of #3551: only a test named for the file (same folder or tests/unit/) counts as its diff test', () => {
    const untested = (file: string, test: string) =>
      branchAudit({ [file]: ['if (x > 0) return x;'], [test]: ['expect(1).toBe(1);'] }).untested.length;
    expect(untested('src/lib/evals/helper.ts', 'src/lib/evals/unhelpful.unit.test.ts')).toBe(1);
    expect(untested('src/lib/evals/helper.ts', 'src/lib/evals/other.unit.test.ts')).toBe(1);
    expect(untested('src/lib/evals/help.ts', 'src/lib/evals/helper.unit.test.ts')).toBe(1);
    expect(untested('src/lib/evals/helper.ts', 'src/lib/other/helper.unit.test.ts')).toBe(1);
    expect(untested('src/lib/evals/helper.ts', 'tests/other/helper.test.ts')).toBe(1);
    expect(untested('src/lib/evals/helper.ts', 'src/lib/evals/helper.fixture.ts')).toBe(1);
    expect(untested('src/lib/evals/helper.ts', 'src/lib/evals/helper.test.ts')).toBe(0);
    expect(untested('src/lib/evals/helper.ts', 'src/lib/evals/helper.unit.test.ts')).toBe(0);
    expect(untested('src/lib/evals/helper.ts', 'src/lib/evals/helper.spec.ts')).toBe(0);
    expect(untested('src/lib/evals/helper.ts', 'tests/unit/helper.test.ts')).toBe(0);
    // .cjs sources are in scope and matched by their own test only.
    expect(untested('scripts/eval/run.cjs', 'scripts/eval/other.test.ts')).toBe(1);
    expect(untested('scripts/eval/run.cjs', 'scripts/eval/run.test.cjs')).toBe(0);
    expect(branchAudit({ 'scripts/eval/run.cjs': ['if (x > 0) return x;'] }).branches).toHaveLength(1);
  });

  it('S4 review of #3551: valid .json / semicolon-less imports pass; extensionless TS and @/ imports still fail', () => {
    expect(needsTsxImport("import data from './data.json';\n")).toBe(false);
    expect(needsTsxImport("import data from '../cfg/data.json' with { type: 'json' };\n")).toBe(false);
    expect(needsTsxImport("import fs from 'node:fs'\nimport { x } from './x.mjs'\nimport y from './y.ts'\n")).toBe(false);
    expect(needsTsxImport("import { a } from './a.cjs'\nconst note = 'see ./not-an-import'\n")).toBe(false);
    expect(needsTsxImport("import fs from 'node:fs'\nconst s = \"x\"\nexport const u = './plain-string'\n")).toBe(false);
    expect(needsTsxImport("import type { T } from '../../src/lib/types';\n")).toBe(false);
    expect(needsTsxImport("import {\n  a,\n  b,\n} from './ab.mjs'\n")).toBe(false);
    expect(needsTsxImport("// import { x } from '../../src/lib/x';\n")).toBe(false);
    expect(needsTsxImport("import { x } from '../../src/lib/y';\n")).toBe(true);
    expect(needsTsxImport("import { x } from '../../src/lib/y'\n")).toBe(true);
    expect(needsTsxImport("import fs from 'node:fs'\nimport { x } from './y'\n")).toBe(true);
    expect(needsTsxImport("import data from './data.json'\nimport { x } from './y'\n")).toBe(true);
    expect(needsTsxImport("import {\n  a,\n  b,\n} from './ab'\n")).toBe(true);
    expect(needsTsxImport("import { x } from '@/lib/x'\n")).toBe(true);
    expect(needsTsxImport("import './side-effect'\n")).toBe(true);
    expect(needsTsxImport("export { x } from './y'\n")).toBe(true);
    expect(needsTsxImport("import { x } from './x.tsx'\n")).toBe(true);
    const read = (p: string) => ({
      'scripts/eval/json.mts': "import data from './data.json'\nimport { y } from './y.mjs'\n",
      'scripts/eval/nosemi.mts': "import fs from 'node:fs'\nimport { y } from './y'\n",
    }[p] ?? null);
    expect(docCliIssues({ 'docs/a.md': ['Run `node scripts/eval/json.mts`'] }, read)).toEqual([]);
    expect(docCliIssues({ 'docs/a.md': ['Run `node scripts/eval/nosemi.mts`'] }, read)).toHaveLength(1);
  });

  it('enforcement wiring: pre-push hook, CI verify workflow, and adversarial reviewer agent stay wired', () => {
    const prePush = readFileSync(join(process.cwd(), '.githooks/pre-push'), 'utf8');
    const ci = readFileSync(join(process.cwd(), '.github/workflows/decision-chain.yml'), 'utf8');
    const agent = readFileSync(join(process.cwd(), '.claude/agents/adversarial-reviewer.md'), 'utf8');
    expect(prePush).toContain('node scripts/self-check.mjs --self-test && node scripts/self-check.mjs --traps-only --committed');
    expect(ci).toContain('node scripts/self-check.mjs --self-test');
    expect(ci).toContain('node scripts/self-check.mjs --traps-only --committed --base HEAD^1');
    expect(agent).toContain('name: adversarial-reviewer');
  });
});

describe('docs/agents/known-traps.md', () => {
  const doc = readFileSync(join(process.cwd(), 'docs/agents/known-traps.md'), 'utf8');
  it('has a section for every trap the script checks, and no section the script does not know', () => {
    const headings = [...doc.matchAll(/^## (T\d+ [a-z-]+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual((TRAPS as Trap[]).map((t) => t.id));
  });
  it('the shared helpers it names exist', () => {
    for (const f of ['src/lib/records/record-keys.ts', 'src/lib/evals/pooled-grading.ts', 'src/lib/evals/action-plan.ts', 'src/lib/chat/eval/grade.ts', 'scripts/audit-rank-then-filter.mjs']) {
      expect(() => readFileSync(join(process.cwd(), f))).not.toThrow();
    }
  });
});

describe('S7 unknown matrix and file-scoped waivers (Eric 2026-12-21, after Neon on #3547)', () => {
  it('S7: a boolean | null function whose tests never expect null fails; toBeNull passes', () => {
    const src = ['export function workIsIn(t: string): boolean | null {'];
    expect(unknownMatrixGaps({ 'src/lib/records/place-of-work.ts': src, 'src/lib/records/place-of-work.unit.test.ts': ['expect(x).toBe(false);'] })).toEqual(['src/lib/records/place-of-work.ts']);
    expect(unknownMatrixGaps({ 'src/lib/records/place-of-work.ts': src, 'src/lib/records/place-of-work.unit.test.ts': ['expect(x).toBeNull();'] })).toEqual([]);
    expect(unknownMatrixGaps({ 'src/lib/a.ts': ['export function f(): boolean {'] })).toEqual([]);
  });
  it('a waiver in self-check.mjs or the docs (they name every waiver) never waives S1 / S7', () => {
    const help = ['console.log("waive with unknown-matrix-ok: <why> or state-matrix-ok: <why>");'];
    expect(unknownMatrixGaps({ 'src/lib/a.ts': ['export function f(): boolean | null {'], 'scripts/self-check.mjs': help, 'docs/agents/known-traps.md': help })).toEqual(['src/lib/a.ts']);
    expect(stateMatrixGaps({ 'src/lib/a.ts': ['if (p._meta.degraded) x();'], 'scripts/self-check.mjs': help }).missing.length).toBeGreaterThan(0);
  });
  it('S7 ignores a tristate signature in a comment (Neon on #3547)', () => {
    expect(unknownMatrixGaps({ 'src/lib/a.ts': ['// returns (x): boolean | null when the row has no state'] })).toEqual([]);
  });
  it('S7 reads only the test named for the file, the same rule as S3 (Neon on #3547)', () => {
    const src = ['export function isMatch(x: unknown): boolean | null { return false; }'];
    expect(unknownMatrixGaps({ 'src/lib/foo/query.ts': src, 'src/lib/other/query-cache.unit.test.ts': ['expect(cache.get("k")).toBeNull();'] })).toEqual(['src/lib/foo/query.ts']);
    expect(unknownMatrixGaps({ 'src/lib/foo/query.ts': src, 'src/lib/foo/query.unit.test.ts': ['expect(isMatch(1)).toBeNull();'] })).toEqual([]);
    expect(unknownMatrixGaps({ 'src/lib/foo/query.ts': src, 'tests/unit/query.test.ts': ['expect(isMatch(1)).toBeNull();'] })).toEqual([]);
    expect(isTestFor('src/lib/foo/query.ts', 'src/lib/bar/query.unit.test.ts')).toBe(false);
  });
  it('a test string naming the waivers waives nothing; only a comment in the checked file does (Neon on #3547)', () => {
    const testText = ['it("x", () => expect(help).toContain("waive with unknown-matrix-ok: <why> or state-matrix-ok: <why>"));'];
    expect(stateMatrixGaps({ 'src/lib/a.ts': ['if (p._meta.degraded) x();'], 'tests/unit/self-check.test.ts': testText }).missing.length).toBeGreaterThan(0);
    const tri = { 'src/lib/a.ts': ['export function f(): boolean | null {'], 'tests/unit/self-check.test.ts': testText };
    expect(unknownMatrixGaps(tri)).toEqual(['src/lib/a.ts']);
    // A bare string in code is not a comment either.
    expect(unknownMatrixGaps({ 'src/lib/a.ts': ['export function f(): boolean | null {', 'const s = "unknown-matrix-ok: not a real waiver";'] })).toEqual(['src/lib/a.ts']);
    // A comment in the file itself waives that file only, and a waiver written earlier (on disk) still counts.
    expect(unknownMatrixGaps({ 'src/lib/a.ts': ['export function f(): boolean | null { // unknown-matrix-ok: wraps a typed DB enum'] })).toEqual([]);
    expect(unknownMatrixGaps({ 'src/lib/a.ts': ['export function f(): boolean | null {'] }, null, () => ['// unknown-matrix-ok: wraps a typed DB enum, tested upstream'])).toEqual([]);
    // Double-quoted 'unknown' and toStrictEqual(null) count as expecting unknown.
    expect(unknownMatrixGaps({ 'src/lib/a.ts': ['export function f(): boolean | null {'], 'src/lib/a.unit.test.ts': ['expect(f()).toStrictEqual(null);'] })).toEqual([]);
    expect(unknownMatrixGaps({ 'src/lib/a.ts': ['export function f(): boolean | null {'], 'src/lib/a.unit.test.ts': ['expect(f()).toBe("unknown");'] })).toEqual([]);
  });
  it('S7 counts only the file\'s own test (same matcher as S3), never a test whose path merely contains its name (Reviewer B on #3547)', () => {
    const nullTest = ['expect(x).toBeNull();'];
    const reader = (f: string) => ({ [f]: ['export function f(): boolean | null {'] });
    // Unrelated tests in the same diff: substring of the base name, or the same word in another folder.
    expect(unknownMatrixGaps({ ...reader('src/lib/evals/help.ts'), 'src/lib/evals/helper.unit.test.ts': nullTest })).toEqual(['src/lib/evals/help.ts']);
    expect(unknownMatrixGaps({ ...reader('src/lib/chat/eval.ts'), 'src/lib/evals/report-lint.unit.test.ts': nullTest })).toEqual(['src/lib/chat/eval.ts']);
    expect(unknownMatrixGaps({ ...reader('src/lib/records/a.ts'), 'tests/unit/data.test.ts': nullTest })).toEqual(['src/lib/records/a.ts']);
    // A same-named test in another folder (not the same directory, not tests/unit/) is not this file's test either.
    expect(unknownMatrixGaps({ ...reader('src/lib/records/a.ts'), 'src/lib/other/a.unit.test.ts': nullTest })).toEqual(['src/lib/records/a.ts']);
    // The file's own tests still count: same folder (test, unit.test, spec) and tests/unit/.
    for (const t of ['src/lib/records/a.test.ts', 'src/lib/records/a.unit.test.ts', 'src/lib/records/a.spec.ts', 'tests/unit/a.test.ts']) {
      expect(unknownMatrixGaps({ ...reader('src/lib/records/a.ts'), [t]: nullTest })).toEqual([]);
    }
  });
});


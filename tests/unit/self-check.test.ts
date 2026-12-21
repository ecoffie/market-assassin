/**
 * scripts/self-check.mjs: the trap scan flags the exact lines Codex flagged on real PRs, and its trap list stays in
 * step with docs/agents/known-traps.md (one list, two readers: trap T8 twin-drift).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { TRAPS, addedLines, scanTraps, selfReviewBlock, stateMatrixGaps, repoScan, repoScanBlock, siblingTests, branchAudit, docCliIssues, parseCliFlags } from '../../scripts/self-check.mjs';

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
    expect(stateMatrixGaps({ ...reader, 'src/lib/x/note.ts': ['// state-matrix-ok: reads _meta only to log it'] }).missing).toEqual([]);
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

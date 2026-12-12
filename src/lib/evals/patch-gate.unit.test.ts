import { describe, expect, it } from 'vitest';
import { decidePatch } from './patch-gate';
import type { CaseResult, SuiteRun } from './types';

const res = (id: string, pass: boolean | null, o: Partial<CaseResult> = {}): CaseResult => ({
  id, pass, blocker: false, held_out: false, runs: 3, passes: pass ? 3 : 0, failures: [], cost_usd: 0.01, cost_unmeasured_runs: 0, ...o,
});
const run = (results: CaseResult[], o: Partial<SuiteRun> = {}): SuiteRun => ({
  suite: 'ask-mindy', kind: 'model', config: 'luna-low', sha: 'x', at: '2020-01-15T00:00:00Z', runs_per_case: 3, results, stopped: null,
  fingerprint: { id: 'f', git_sha: 'x', git_dirty: false, suite: 'ask-mindy', config: 'luna-low', models: null, prompts: { 'case:a': 'h1', 'case:b': 'h2', 'system:research-static': 'p' }, tools: null, staging_config: { name: null, hash: null }, cases: 'a,b', settings: null },
  ...o,
});
const PROMPT = 'src/lib/ask-mindy/research-mode.ts';
const before = run([res('a', true, { blocker: true }), res('b', false)]);

describe('loop-2 patch gate', () => {
  it('keeps a patch that fixes a case, regresses nothing and costs no more', () => {
    const d = decidePatch({ before, after: run([res('a', true, { blocker: true }), res('b', true)]), changedPaths: [PROMPT] });
    expect(d).toMatchObject({ keep: true, improved: ['b'], regressed: [] });
  });

  it('drops a patch when a blocker scenario drops, even if another case improves', () => {
    const d = decidePatch({ before, after: run([res('a', false, { blocker: true }), res('b', true)]), changedPaths: [PROMPT] });
    expect(d.keep).toBe(false);
    expect(d.blockerRegressed).toEqual(['a']);
  });

  it('an ungraded blocker after the patch is a regression, never a pass', () => {
    const d = decidePatch({ before, after: run([res('a', null, { blocker: true, error: 'timeout' }), res('b', true)]), changedPaths: [PROMPT] });
    expect(d.blockerRegressed).toEqual(['a']);
  });

  it('refuses any patch that edits the golden set, a grader, the gate or a file outside the allowlist', () => {
    const after = run([res('a', true, { blocker: true }), res('b', true)]);
    for (const p of ['evals/cases/ask-mindy-failures.json', 'tests/fixtures/ask-mindy-regression.json', 'src/lib/evals/patch-gate.ts', 'src/lib/chat/eval/grade.ts', 'evals/golden/manifest.json']) {
      expect(decidePatch({ before, after, changedPaths: [PROMPT, p] }).reasons).toContainEqual(expect.stringContaining('protected path'));
    }
    for (const p of ['vercel.json', 'supabase/migrations/x.sql', '.env.local', 'src/app/api/app/chat/route.ts']) {
      expect(decidePatch({ before, after, changedPaths: [p] }).reasons).toContainEqual(expect.stringContaining('allowlist'));
    }
  });

  it('drops when the case set or a golden answer differs between the runs', () => {
    const after = run([res('a', true, { blocker: true }), res('b', true)], { fingerprint: { ...before.fingerprint!, prompts: { ...before.fingerprint!.prompts, 'case:b': 'edited' } } });
    expect(decidePatch({ before, after, changedPaths: [PROMPT] }).reasons).toContainEqual(expect.stringContaining('golden set moved'));
  });

  it('drops on higher or unmeasured cost, a stopped run, or no improvement', () => {
    const pricier = run([res('a', true, { blocker: true, cost_usd: 0.02 }), res('b', true, { cost_usd: 0.02 })]);
    expect(decidePatch({ before, after: pricier, changedPaths: [PROMPT] }).reasons).toContainEqual(expect.stringContaining('cost per case rose'));
    const unmeasured = run([res('a', true, { blocker: true, cost_usd: null }), res('b', true)]);
    expect(decidePatch({ before, after: unmeasured, changedPaths: [PROMPT] }).reasons).toContainEqual(expect.stringContaining('unmeasured'));
    const stopped = run([res('a', true, { blocker: true }), res('b', true)], { stopped: 'budget reached' });
    expect(decidePatch({ before, after: stopped, changedPaths: [PROMPT] }).reasons).toContainEqual(expect.stringContaining('after run stopped'));
    expect(decidePatch({ before, after: before, changedPaths: [PROMPT] }).reasons).toContain('no case improved');
  });
});

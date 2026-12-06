import { describe, expect, it } from 'vitest';
import { describeChange, diffFingerprints, findTransition, isolationCandidates } from './explain';
import { buildFingerprint, withObservedModels } from './fingerprint';
import type { HistoryEntry } from './history';

// Fixed historical timestamps (no wall clock involved).
const fp = (over: { sha?: string; prompt?: string; file?: string; config?: string; model?: string; tools?: string[] } = {}) =>
  withObservedModels(buildFingerprint({
    suite: 's', kind: 'deterministic', config: over.config ?? null, cases: [{ id: 'x' }, { id: 'y' }],
    parts: {
      prompts: { x: over.prompt ?? 'px', y: 'py' }, tools: (over.tools ?? ['t1']).map((name) => ({ name })),
      pipelineFiles: ['src/a.ts', 'src/b.ts'], ...(over.config ? { configDefinition: { model: over.model ?? 'm1' } } : {}),
    },
    git: { sha: over.sha ?? 'aaa', dirty: false },
    readFile: (f) => (f === 'src/a.ts' ? (over.file ?? 'A1') : 'B1'),
  }), [{ models: [over.model ?? 'm1'] }]);

const entry = (at: string, pass: boolean | null, f = fp(), config: string | null = null): HistoryEntry => ({
  v: 1, at, suite: 's', kind: 'deterministic', config, runs_per_case: 1, partial: false, stopped: false, fingerprint: f,
  summary: { cases: 1, passed: pass ? 1 : 0, failed: pass === false ? 1 : 0, ungraded: pass === null ? 1 : 0, pass_rate: null, cost_total_usd: 0, cost_unmeasured: 0, ttft_p50_ms: null, ttft_p95_ms: null, axes: {} },
  cases: [{ id: 'x', pass, runs: 1, passes: pass ? 1 : 0, blocker: false, held_out: false, cost_usd: 0, ttft_ms: null, latency_ms: null, failure_count: pass === false ? 1 : 0, errored: false }],
});

describe('findTransition', () => {
  it('finds the last pass and the FIRST failure after it, counting ungraded runs in between', () => {
    const h = [entry('2015-01-01', true), entry('2015-01-02', true), entry('2015-01-03', null), entry('2015-01-04', false), entry('2015-01-05', false)];
    const t = findTransition(h, 'x');
    expect(t.lastPass?.entry.at).toBe('2015-01-02');
    expect(t.firstFail?.entry.at).toBe('2015-01-04');
    expect(t.ungradedBetween).toBe(1);
    expect(t.runsWithCase).toBe(5);
  });

  it('no failure → nothing to explain; never passed → no pass to compare', () => {
    expect(findTransition([entry('2015-01-01', true)], 'x').firstFail).toBeNull();
    const t = findTransition([entry('2015-01-01', false)], 'x');
    expect(t.firstFail?.entry.at).toBe('2015-01-01');
    expect(t.lastPass).toBeNull();
  });

  it('compares runs of ONE config (a config difference is not a change over time)', () => {
    const h = [entry('2015-01-01', true, fp(), 'a'), entry('2015-01-02', false, fp(), 'b'), entry('2015-01-03', true, fp(), 'b')];
    // Newest config is b: its runs are fail then pass, so there is no pass BEFORE the failure; config a's pass is ignored.
    expect(findTransition(h, 'x').lastPass).toBeNull();
    expect(findTransition(h, 'x').firstFail?.entry.config).toBe('b');
    expect(findTransition(h, 'x', 'a').firstFail).toBeNull();
    const t = findTransition([...h, entry('2015-01-04', false, fp(), 'b')], 'x');
    expect([t.lastPass?.entry.at, t.firstFail?.entry.at]).toEqual(['2015-01-03', '2015-01-04']);
  });
});

describe('diffFingerprints', () => {
  it('names exactly the inputs that moved', () => {
    const a = fp();
    const b = fp({ sha: 'bbb', prompt: 'px2', file: 'A2', tools: ['t1', 't2'] });
    const kinds = diffFingerprints(a, b, 'x')!.map((c) => c.kind);
    expect(kinds).toEqual(['git', 'case_prompt', 'tools', 'pipeline_file']);
    const file = diffFingerprints(a, b, 'x')!.find((c) => c.kind === 'pipeline_file');
    expect(file && describeChange(file)).toBe('pipeline file src/a.ts changed');
  });

  it('a config change lists the changed definition keys; observed models are separate', () => {
    const d = diffFingerprints(fp({ config: 'c', model: 'm1' }), fp({ config: 'c', model: 'm2' }), 'x')!;
    expect(d.map((c) => c.kind)).toEqual(['config', 'models_observed']);
    expect(describeChange(d[0])).toBe('config c → c (changed: model)');
  });

  it('identical inputs → no changes (the CLI then points at nondeterminism); a missing fingerprint → null', () => {
    expect(diffFingerprints(fp(), fp(), 'x')).toEqual([]);
    expect(diffFingerprints(null, fp(), 'x')).toBeNull();
  });

  it('another case changing is reported apart from this case', () => {
    const b = withObservedModels(buildFingerprint({ suite: 's', kind: 'deterministic', config: null, cases: [{ id: 'x' }, { id: 'y' }], parts: { prompts: { x: 'px', y: 'py2' }, tools: [{ name: 't1' }], pipelineFiles: ['src/a.ts', 'src/b.ts'] }, git: { sha: 'aaa', dirty: false }, readFile: (f) => (f === 'src/a.ts' ? 'A1' : 'B1') }), [{ models: ['m1'] }]);
    expect(diffFingerprints(fp(), b, 'x')).toEqual([{ kind: 'other_prompts', changed: 1, added: 0, removed: 0 }]);
  });
});

describe('isolationCandidates', () => {
  it('changed pipeline files first, then other code/data files between the commits; history files never', () => {
    const changes = diffFingerprints(fp(), fp({ sha: 'b', file: 'A2' }), 'x')!;
    const c = isolationCandidates(changes, ['docs/x.md', 'src/a.ts', 'evals/history/s.jsonl', 'public/logo.png', 'src/c.ts']);
    expect(c.files).toEqual(['src/a.ts', 'docs/x.md', 'src/c.ts']);
    expect(isolationCandidates([], Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`), 25)).toMatchObject({ capped: true });
  });
});

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baselinesFromTraces } from './bench-baseline';
import { loadBaseline, baselineSetSha256 } from './benchmark-run';
import type { CaseTrace } from '@/lib/evals/case-trace';

const tr = (case_id: string, run: number, o: { det?: boolean; pass?: boolean | null; answer?: string; config?: string } = {}): CaseTrace => ({
  trace_version: 1, case_id, config: o.config ?? 'fable-5.2-medium', run, at: '2025-01-05T03:00:00Z', ask: 'q',
  tools: [{ i: 0, tool: 'find_opportunities', status: 'ok', error_category: null, args: { q: 'x' }, result_excerpt: `ex ${case_id} ${run}`, truncated: false }],
  answer: o.answer ?? `answer ${run}`, engine: 'standard', answer_model: 'claude-fable-5-2',
  verdict: { pass: o.pass !== undefined ? o.pass : (o.det ?? true), failures: [], axes: { deterministic: o.det ?? true } },
} as unknown as CaseTrace);

describe('benchmark reference transcripts from an arm\'s traces', () => {
  it('takes the lowest run that passed its deterministic gates; a question with none gets no reference', () => {
    const { baselines, missing } = baselinesFromTraces([
      tr('bench:B1', 1, { det: false }), tr('bench:B1', 3), tr('bench:B1', 2),
      tr('bench:B2', 1, { det: false }), tr('bench:B2', 2, { answer: '  ' }),
      tr('bench:B3', 1, { config: 'opus-5.5-medium' }), tr('std:greeting', 1),
    ], { promptSetVersion: 1, config: 'fable-5.2-medium' });
    expect(baselines.map((b) => [b.id, b.source.run])).toEqual([['B1', 2]]);
    expect(baselines[0]).toMatchObject({ answer: 'answer 2', claude_model: 'claude-fable-5-2', tool_calls: [{ tool: 'find_opportunities', result_excerpt: 'ex bench:B1 2' }] });
    expect(missing).toEqual(['B2']);
  });
  it('prefers a run that passed the judge too over a lower run that passed only the deterministic gates', () => {
    const { baselines } = baselinesFromTraces([
      tr('bench:B1', 1, { pass: false }), tr('bench:B1', 2, { pass: null }), tr('bench:B1', 3, { pass: true }),
      tr('bench:B4', 1, { pass: false }), tr('bench:B4', 2, { pass: false }),
    ], { promptSetVersion: 1, config: 'fable-5.2-medium' });
    expect(baselines.map((b) => [b.id, b.source.run])).toEqual([['B1', 3], ['B4', 1]]);
  });
});

describe('loadBaseline with ASK_MINDY_BENCHMARK_BASELINE_DIR', () => {
  afterEach(() => { delete process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR; });
  it('reads the reference from that directory only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bl-'));
    writeFileSync(join(dir, 'B1.json'), JSON.stringify({ answer: 'ref', tool_calls: [{ result_excerpt: 'e1' }, { result_excerpt: 'e2' }] }));
    process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR = dir;
    expect(loadBaseline('B1')).toEqual({ answer: 'ref', evidence: 'e1\ne2' });
    expect(loadBaseline('B2')).toBeNull();
  });
});

describe('baselineSetSha256: a reference folder that cannot grade anything stops the run', () => {
  it('throws for a missing folder and for one with no .json files; unset = null', () => {
    expect(baselineSetSha256({})).toBeNull();
    expect(() => baselineSetSha256({ ASK_MINDY_BENCHMARK_BASELINE_DIR: join(tmpdir(), 'no-such-ref-dir-3500') })).toThrow(/does not exist/);
    const empty = mkdtempSync(join(tmpdir(), 'bl-empty-'));
    writeFileSync(join(empty, 'README.md'), 'x');
    expect(() => baselineSetSha256({ ASK_MINDY_BENCHMARK_BASELINE_DIR: empty })).toThrow(/no reference/);
  });
});

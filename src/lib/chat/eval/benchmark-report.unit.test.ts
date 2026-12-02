import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeReport, baselineTools } from './benchmark-report';
import { BENCHMARK_DIR, type BenchmarkRow } from './benchmark-run';
import { gradeDeterministic } from './benchmark-grade';
import { mergeJudge } from './benchmark-judge';

let root = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'bench-rep-'));
  mkdirSync(join(root, BENCHMARK_DIR, 'baseline'), { recursive: true });
  writeFileSync(join(root, BENCHMARK_DIR, 'baseline', 'B1.json'), JSON.stringify({ answer: 'x', tool_calls: [{ tool: 'find_opportunities' }, { tool: 'get_award_detail' }, { tool: 'find_opportunities' }] }));
});

const meta = { date: '2026-11-29', commit: 'abc1234', host: 'https://preview.example', set_version: 1, flags: ['ASK_MINDY_RESEARCH_MODE'], judge_model: 'judge-x' };

describe('writeReport', () => {
  it('header, gate table, soft table, learnings, better, baseline errors; emails masked', () => {
    const base = { answer: 'As of Nov 2026, ok. a.b@army.mil', evidence: '' };
    const g = gradeDeterministic({ ask: { answer: 'Clean answer. Contact jane.roe@army.mil [1]', evidence: 'poc jane.roe@army.mil' }, baseline: base, dimensions: ['facts', 'missed_facts', 'dates', 'sourcing', 'tone'] });
    const judge = { facts_supported: [{ fact: 'Award to Acme in 2024', kind: 'other' as const, evidence_quote: 'Acme' }], baseline_errors: ['Fort X has a $40M program'], checks: [{ fact: 'Award to Acme in 2024', kind: 'other' as const, status: 'missing' as const, answer_quote: '' }], invented_entities: [], unsupported_judgments: 0, model: 'judge-x' };
    const row: BenchmarkRow & { ask_tools: string[] } = { id: 'B1', engine: 'research', mode_mismatch: false, has_baseline: true, grade: mergeJudge(g, judge, ['facts', 'missed_facts', 'dates', 'sourcing']), error: null, judge, ask_tools: ['find_opportunities'] };
    const md = writeReport([row], meta, root);
    expect(md).toMatch(/^# Ask Mindy vs Claude \+ Mindy MCP: 2026-11-29/);
    expect(md).toMatch(/Ask Mindy commit: `abc1234`/);
    expect(md).toMatch(/Result: \*\*no HARD worse\*\*/);
    expect(md).toMatch(/\| B1 \| yes \| better \| same: other: Award to Acme in 2024 \| better \| better \|/);
    expect(md).toMatch(/B1: the baseline also called `get_award_detail`/);
    expect(md).toMatch(/B1: the baseline stated "Award to Acme in 2024"/);
    expect(md).toMatch(/B1 dates: baseline had As of Nov 2/);
    expect(md).toMatch(/B1: Fort X has a \$40M program/);
    expect(md).not.toMatch(/a\.b@army\.mil/);
  });
  it('a blocked run says BLOCKED with the prompt ids; no judge says so', () => {
    const err: BenchmarkRow = { id: 'B4', engine: 'standard', mode_mismatch: true, has_baseline: false, grade: null, error: 'HTTP 401' };
    const md = writeReport([err], { ...meta, judge_model: null }, root);
    expect(md).toMatch(/BLOCKED \(B4\)/);
    expect(md).toMatch(/Grader model: not run/);
    expect(md).toMatch(/Not checked \(grader model not run\)/);
  });
  it('baselineTools reads the transcript tool order; none when not recorded', () => {
    expect(baselineTools('B1', root)).toEqual(['find_opportunities', 'get_award_detail', 'find_opportunities']);
    expect(baselineTools('B9', root)).toEqual([]);
  });
});

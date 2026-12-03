import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BENCHMARK_DIR, loadBenchmarkPrompts, promptsToRun, loadBaseline, gradeRow, gateTable, blocksRelease, ownEmailsIn, evidenceText, type BenchmarkPrompt } from './benchmark-run';

let root = '';
const P = (o: Partial<BenchmarkPrompt> & { id: string }): BenchmarkPrompt => ({ prompt: 'Q', surface: 'app', mode: 'research', dimensions: ['facts', 'dates', 'sourcing'], ...o });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'bench-'));
  const d = join(root, BENCHMARK_DIR);
  mkdirSync(join(d, 'files'), { recursive: true });
  mkdirSync(join(d, 'baseline'), { recursive: true });
  writeFileSync(join(d, 'files', 'co.txt'), 'SYNTHETIC TEST COMPANY. Past work $1.2 million. Contact: info@co.example.com');
  writeFileSync(join(d, 'prompts.json'), JSON.stringify({ version: 1, prompts: [P({ id: 'B1', attachments: ['files/co.txt'] }), P({ id: 'H1', mode: 'standard', expected_help_id: 'x' })] }));
  writeFileSync(join(d, 'baseline', 'B1.json'), JSON.stringify({ id: 'B1', answer: 'Notice closes December 12, 2026. a.b@army.mil [1]', tool_calls: [{ tool: 'find_opportunities', result_excerpt: 'responseDeadLine 2026-12-12 poc a.b@army.mil' }] }));
});

describe('benchmark-run', () => {
  it('loads the set; a live run sends B prompts unless --only names others', () => {
    const set = loadBenchmarkPrompts(root);
    expect(promptsToRun(set.prompts, null).map((p) => p.id)).toEqual(['B1']);
    expect(promptsToRun(set.prompts, new Set(['H1'])).map((p) => p.id)).toEqual(['H1']);
  });
  it('loads a stored baseline transcript as answer + joined tool results; null when not recorded', () => {
    expect(loadBaseline('B1', root)).toEqual({ answer: 'Notice closes December 12, 2026. a.b@army.mil [1]', evidence: 'responseDeadLine 2026-12-12 poc a.b@army.mil' });
    expect(loadBaseline('B9', root)).toBeNull();
  });
  it('helpers: evidence join and the company\'s own emails', () => {
    expect(evidenceText([{ tool: 'a', status: 'success', result_excerpt: 'x' }, { tool: 'b', status: 'failed' }])).toBe('x');
    expect(ownEmailsIn('Contact: info@co.example.com')).toEqual(['info@co.example.com']);
  });
  it('grades against the baseline with the attachment as evidence; a clean answer does not block', () => {
    const row = gradeRow(loadBenchmarkPrompts(root).prompts[0], {
      answer: 'Your past work was $1.2 million. Notice closes December 12, 2026. a.b@army.mil [1]. Reach you at info@co.example.com',
      evidence: [{ tool: 'find_opportunities', status: 'success', result_excerpt: '2026-12-12 a.b@army.mil' }], engine: 'research', error: null,
    }, root);
    expect(row).toMatchObject({ id: 'B1', engine: 'research', mode_mismatch: false, has_baseline: true, error: null });
    expect(row.grade?.blocks_release).toBe(false);
    expect(blocksRelease([row])).toBe(false);
  });
  it('an invented figure blocks release; a run error blocks release; the wrong engine is flagged', () => {
    const p = loadBenchmarkPrompts(root).prompts[0];
    const bad = gradeRow(p, { answer: 'The incumbent won $9 million.', evidence: [], engine: 'standard', error: null }, root);
    expect(bad.grade?.hard.facts.verdict).toBe('worse');
    expect(bad.mode_mismatch).toBe(true);
    const err = gradeRow(p, { answer: '', evidence: [], engine: 'standard', error: 'HTTP 401' }, root);
    expect(blocksRelease([err])).toBe(true);
    const table = gateTable([bad, err]);
    expect(table).toMatch(/\| B1 \| standard \(expected other\) \| yes \| worse: \$9 million/);
    expect(table).toMatch(/error: HTTP 401/);
  });
});

describe('judgeRow (--judge)', () => {
  it('folds the judge into the row; a judge failure blocks release', async () => {
    const { judgeRow } = await import('./benchmark-run');
    const p = loadBenchmarkPrompts(root).prompts[0];
    const run = { answer: 'Notice closes December 12, 2026. a.b@army.mil [1]', evidence: [{ tool: 'find_opportunities', status: 'success', result_excerpt: 'responseDeadLine 2026-12-12 poc a.b@army.mil' }], engine: 'research' as const, error: null };
    const row = gradeRow(p, run, root);
    // Baseline exists, so the first call extracts facts and the second checks them.
    const two = { messages: { create: (() => { let n = 0; return async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(++n === 1 ? { facts: [] } : { checks: [], invented_entities: [] }) }], usage: { input_tokens: 1, output_tokens: 1 } }); })() } };
    const ok = await judgeRow(row, p, run, { client: two as never, model: 'judge-x' }, root);
    expect(ok.judge && 'model' in ok.judge ? ok.judge.model : null).toBe('judge-x');
    expect(blocksRelease([ok])).toBe(false);
    const bad = await judgeRow(row, p, run, { client: { messages: { create: async () => { throw new Error('no key'); } } } as never, model: 'judge-x' }, root);
    expect(bad.error).toMatch(/^judge: no key/);
    expect(blocksRelease([bad])).toBe(true);
  });
});

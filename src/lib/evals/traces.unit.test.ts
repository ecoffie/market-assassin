import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatTurn } from '@/lib/chat/eval/chat-client';

/**
 * Loop 2 step 1 (#2970 LLMOps): every case run's full trace is saved, tied to its case, so a case can be re-judged and
 * a failure turned into a golden case without a new answer call. Before: --out held only per-case outcomes.
 */
let next: () => ChatTurn;
vi.mock('@/lib/chat/eval/chat-client', () => ({ askChat: vi.fn(async () => next()) }));

import { runSuite, spendTracker } from './harness';
import { fileTraceSink, readCaseTraces, safeSegment, traceRelPath } from './traces';
import { askMindySuite } from './suites/ask-mindy';
import type { CaseTraceFile, Suite, SuiteContext } from './types';

const ctx = (outDir: string, config: string | null = null, args: Record<string, string> = {}): SuiteContext => ({ config, outDir, args, ...spendTracker('deterministic', 1) });

const traced: Suite = {
  name: 'toy', kind: 'deterministic', description: 'toy',
  cases: () => [{ id: 'c1', blocker: true }, { id: 'c2' }],
  runCase: async (c) => ({
    id: c.id, pass: c.id === 'c1', failures: c.id === 'c1' ? [] : ['wrong first tool: search_sam_opportunities'],
    trace: { turns: [{ role: 'user', content: `ask ${c.id}` }], tool_calls: [{ tool: 'find_opportunities', status: 'success', args: { query: 'cyber' }, result_excerpt: '{"ok":true}' }], answer: `answer ${c.id}` },
  }),
};

describe('runSuite + trace sink', () => {
  it('hands every traced run to the sink with its case, run and grade; the run JSON keeps no trace', async () => {
    const got: CaseTraceFile[] = [];
    const run = await runSuite(traced, ctx('/unused', 'cfg'), { runs: 2, sha: 'abc', traceSink: (f) => { got.push(f); return `t/${f.case_id}.${f.run}`; } });
    expect(got.map((f) => [f.case_id, f.run, f.config, f.suite, f.sha, f.outcome.pass])).toEqual([
      ['c1', 1, 'cfg', 'toy', 'abc', true], ['c1', 2, 'cfg', 'toy', 'abc', true],
      ['c2', 1, 'cfg', 'toy', 'abc', false], ['c2', 2, 'cfg', 'toy', 'abc', false],
    ]);
    expect(got[2]).toMatchObject({ schema: 1, answer: 'answer c2', tool_calls: [{ tool: 'find_opportunities', args: { query: 'cyber' } }], outcome: { failures: ['wrong first tool: search_sam_opportunities'] } });
    expect(run.results.map((r) => r.traces)).toEqual([['t/c1.1', 't/c1.2'], ['t/c2.1', 't/c2.2']]);
    expect(JSON.stringify(run)).not.toContain('answer c1');
  });

  it('no sink: traces are dropped from the run, grades unchanged', async () => {
    const run = await runSuite(traced, ctx('/unused'), { runs: 1 });
    expect(run.results.map((r) => [r.id, r.pass, r.traces])).toEqual([['c1', true, undefined], ['c2', false, undefined]]);
    expect(JSON.stringify(run)).not.toContain('tool_calls');
  });
});

describe('file sink', () => {
  it('writes <out>/traces/<config>/<case>.run<k>.json and reads them back for re-judging', async () => {
    const out = mkdtempSync(join(tmpdir(), 'eval-traces-'));
    const run = await runSuite(traced, ctx(out, 'luna-low'), { runs: 1, traceSink: fileTraceSink(out) });
    expect(run.results[0].traces).toEqual([join('traces', 'luna-low', 'c1.run1.json')]);
    expect(readdirSync(join(out, 'traces', 'luna-low')).sort()).toEqual(['c1.run1.json', 'c2.run1.json']);
    const back = readCaseTraces(out);
    expect(back.map((t) => [t.case_id, t.outcome.pass, t.answer])).toEqual([['c1', true, 'answer c1'], ['c2', false, 'answer c2']]);
  });

  it('a case id or config can never escape the traces directory', () => {
    for (const s of ['../../etc/passwd', '..', '.hidden', 'a/b', 'r10:R1/../../y']) {
      const seg = safeSegment(s);
      expect(seg).not.toMatch(/[/\\]/);
      expect(seg.startsWith('.')).toBe(false);
    }
    const rel = traceRelPath({ config: '../x', case_id: 'r10:R1/../../y', run: 1 });
    expect(rel.split(/[/\\]/)).toHaveLength(3); // traces / <config> / <file>: never deeper, never up
    expect(traceRelPath({ config: null, case_id: 'r10:R1', run: 3 })).toBe(join('traces', 'default', 'r10_R1.run3.json'));
  });

  it('an unwritable out dir: the run still grades, the trace is reported missing (null)', () => {
    // An out dir UNDER A REGULAR FILE can never be created (ENOTDIR).
    const dir = mkdtempSync(join(tmpdir(), 'eval-traces-'));
    const file = join(dir, 'a-file');
    writeFileSync(file, 'x');
    const sink = fileTraceSink(join(file, 'out'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(sink({ schema: 1, suite: 's', case_id: 'c', config: null, run: 1, sha: null, outcome: { pass: true, failures: [] }, turns: [], tool_calls: [], answer: '' })).toBeNull();
    expect(existsSync(join(file, 'out'))).toBe(false);
    spy.mockRestore();
  });
});

describe('ask-mindy suite: every asked case run carries its trace', () => {
  it('turns, tool calls with arguments and results, answer and meta', async () => {
    const suite = askMindySuite();
    const r1 = suite.cases().find((c) => c.id === 'r10:R1')!;
    next = () => ({
      answer: 'Start with the NAVSEA recompete.', actions: [], engine: 'standard', error: null, sessionId: 's', timing: { ttft_ms: 1, total_ms: 2 },
      evidence: [{ tool: 'get_expiring_contracts', status: 'success', args: { naics: '541512' }, result_excerpt: '{"contracts":[]}', truncated: false }],
      usage: [{ type: 'trace_usage', answer: { provider: 'openai', model: 'gpt-4o', usage: { prompt_tokens: 1, completion_tokens: 1 }, fallback: false }, notices: ['staging_model_config:current'] }],
    });
    const o = await suite.runCase(r1, ctx('/tmp', 'current', { host: 'https://p-1.vercel.app', email: 't@example.invalid', token: 'a.b' }));
    expect(o.trace).toMatchObject({
      turns: [{ role: 'user', content: expect.any(String) }],
      tool_calls: [{ tool: 'get_expiring_contracts', status: 'success', args: { naics: '541512' }, result_excerpt: '{"contracts":[]}' }],
      answer: 'Start with the NAVSEA recompete.',
      meta: { engine: 'standard' },
    });
    expect(JSON.stringify(o.trace)).not.toContain('t@example.invalid');
  });

  it('a run that asked nothing (orphaned follow-up) carries no trace', async () => {
    const suite = askMindySuite();
    const child = suite.cases().find((c) => c.parent)!;
    const o = await suite.runCase(child, ctx('/tmp', 'current', { host: 'https://p-1.vercel.app', email: 't@example.invalid', token: 'a.b' }));
    expect(o.trace).toBeUndefined();
  });
});

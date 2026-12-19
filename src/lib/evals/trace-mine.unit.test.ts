import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mineFailures, mineTrace, scrub } from './trace-mine';
import { buildCaseTrace, tracePath, writeCaseTrace, type CaseTrace } from './case-trace';
import { replayObserved, validateFailureFile, type FailureCase } from './failure-cases';
import type { ChatTurn } from '@/lib/chat/eval/chat-client';

const turn = (tools: Array<[string, string]>, answer: string): ChatTurn => ({
  answer, evidence: tools.map(([tool, result_excerpt]) => ({ tool, status: 'ok', result_excerpt })), actions: [], engine: 'standard', error: null, sessionId: 's', usage: [],
  timing: { ttft_ms: 900, total_ms: 4000 },
});
const trace = (t: ChatTurn, failures: string[], pass: boolean | null = false): CaseTrace =>
  buildCaseTrace({ caseId: 'traj:find-x', config: 'luna-low', run: 1, ask: 'I sell HVAC to the VA, call 555-123-4567', turn: t, outcome: { id: 'traj:find-x', pass, failures, cost_usd: 0.01 }, answerModel: 'gpt-6-luna', fallback: false, now: new Date('2020-01-15T00:00:00Z') });

describe('per-case traces', () => {
  it('writes the ordered tool calls, answer and verdict for one case run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trace-'));
    const t = trace(turn([['find_opportunities', 'open $1.2M'], ['lookup_solicitation', 'x']], 'ans'), ['first_tool: first x']);
    const w = writeCaseTrace(dir, t);
    expect(w).toEqual({ path: tracePath(dir, 'luna-low', 'traj:find-x', 1) });
    const back = JSON.parse(readFileSync(tracePath(dir, 'luna-low', 'traj:find-x', 1), 'utf8')) as CaseTrace;
    expect(back.tools.map((x) => [x.i, x.tool])).toEqual([[0, 'find_opportunities'], [1, 'lookup_solicitation']]);
    expect(back.verdict).toEqual({ pass: false, failures: ['first_tool: first x'] });
  });

  it('reports a trace it could not write instead of swallowing it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trace-'));
    writeFileSync(join(dir, 'traces'), 'a file where the traces folder should be');
    const w = writeCaseTrace(dir, trace(turn([], 'a'), []));
    expect('error' in w).toBe(true);
  });
});

describe('mining failed traces into draft cases', () => {
  it('drafts wrong tool first, repeat call and hallucinated number, each as an inactive draft', () => {
    const t = trace(turn([['search_sam_opportunities', 'notice due 2020-01-28'], ...Array.from({ length: 4 }, () => ['get_solicitation_documents', 'page'] as [string, string])],
      'The contract is worth $9.9M and closes 2020-01-28.'), ['first_tool: first find_opportunities; got search_sam_opportunities → …']);
    const drafts = mineTrace(t, { tracePath: '/tmp/x.json' });
    expect(drafts.map((d) => d.draft.failure_class).sort()).toEqual(['hallucinated_number', 'repeat_call', 'wrong_tool_first']);
    for (const d of drafts) expect(d.draft).toMatchObject({ status: 'draft' });
    expect(drafts.find((d) => d.draft.failure_class === 'wrong_tool_first')!.draft.expect.first_tool).toBe('find_opportunities');
    expect(drafts.find((d) => d.draft.failure_class === 'hallucinated_number')!.draft.observed.answer_excerpt).toContain('$9.9M');
  });

  it('a mined draft, once a person adds blocker, is a valid case that catches its own trace', () => {
    const t = trace(turn([['find_opportunities', 'award $4.0M']], 'Worth $7.5M.'), []);
    const [d] = mineTrace(t, { tracePath: '/tmp/x.json' });
    const promoted: FailureCase = { ...d.draft, status: 'active', blocker: true };
    expect(validateFailureFile({ version: 1, description: '', cases: [promoted] })).toEqual([]);
    expect(replayObserved(promoted).caught).toBe(true);
  });

  it('never drafts from a passing or ungraded trace, dedupes across runs, and scrubs contact details', () => {
    expect(mineTrace(trace(turn([], 'Worth $7.5M.'), [], true), { tracePath: 'p' })).toEqual([]);
    expect(mineTrace(trace(turn([], 'Worth $7.5M.'), [], null), { tracePath: 'p' })).toEqual([]);
    const t = trace(turn([['find_opportunities', 'x']], 'Worth $7.5M, call 555-123-4567 or a.b@army.mil.'), []);
    const drafts = mineFailures([{ trace: t, path: 'a' }, { trace: { ...t, run: 2 }, path: 'b' }]);
    expect(drafts).toHaveLength(1);
    expect(JSON.stringify(drafts)).not.toMatch(/555-123-4567|army\.mil/);
    expect(scrub('x@y.gov 202-555-0100')).toBe('[email] [phone]');
  });
});

describe('case trace keeps the raw trace_usage events', () => {
  it('a turn with an unpriced step shows which step reported no usage', () => {
    const ev = { type: 'trace_usage', planner: { provider: 'openai', model: 'gpt-6.1-terra', usage: { prompt_tokens: 10, completion_tokens: 2 } }, answer: { provider: 'openai', model: 'gpt-6.1-terra', usage: null }, answer_attempts: [], notices: ['staging_model_config:terra-low'] };
    const turn = { answer: 'a', evidence: [], actions: [], engine: 'standard' as const, error: null, sessionId: 's', usage: [ev] };
    const tr = buildCaseTrace({ caseId: 'r10:R2', config: 'terra-low', run: 2, ask: 'q', turn, outcome: { id: 'r10:R2', pass: false, failures: [], cost_usd: null }, answerModel: 'gpt-6.1-terra', fallback: false, now: new Date('2020-01-15T00:00:00Z') });
    expect(tr.usage_events).toEqual([ev]);
    expect((tr.usage_events?.[0] as { answer: { usage: unknown } }).answer.usage).toBeNull();
  });
});

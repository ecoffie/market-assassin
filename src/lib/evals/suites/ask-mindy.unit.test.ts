import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ChatTurn } from '@/lib/chat/eval/chat-client';

let next: (msg: string, headers: Record<string, string>) => ChatTurn;
const calls: Array<{ message: string; headers: Record<string, string>; history?: unknown[]; sessionId?: string; attachments?: Array<{ name: string; text: string }> }> = [];
vi.mock('@/lib/chat/eval/chat-client', () => ({
  askChat: vi.fn(async (o: { message: string; extraHeaders: Record<string, string>; history?: unknown[]; sessionId?: string; attachments?: Array<{ name: string; text: string }> }) => {
    calls.push({ message: o.message, headers: o.extraHeaders, history: o.history, sessionId: o.sessionId, attachments: o.attachments });
    return next(o.message, o.extraHeaders);
  }),
}));

const bench = { grade: { blocks_release: false, hard: {} as Record<string, { verdict: string }> } as { blocks_release: boolean; hard: Record<string, { verdict: string }> } | null, judgeBlocks: false, judgeError: null as string | null, judgeCalls: [] as unknown[], judgeHard: {} as Record<string, { verdict: string }> };
vi.mock('@/lib/chat/eval/benchmark-run', async (orig) => ({
  ...(await orig<typeof import('@/lib/chat/eval/benchmark-run')>()),
  gradeRow: vi.fn(() => ({ id: 'b', grade: bench.grade, error: null })),
  judgeRow: vi.fn(async (row: Record<string, unknown>, _p: unknown, _run: unknown, opts: unknown) => {
    bench.judgeCalls.push(opts);
    return bench.judgeError ? { ...row, error: bench.judgeError } : { ...row, grade: { blocks_release: bench.judgeBlocks, hard: bench.judgeHard } };
  }),
}));

import { askMindySuite, allowedEvalHost, armModelMismatch } from './ask-mindy';
import { STAGING_MODEL_CONFIGS } from '@/lib/chat/staging-model-config';
import type { SuiteContext } from '../types';
import { runSuite, spendTracker, summarize, summaryMarkdown } from '../harness';

// The arm's own model by default (luna-low plans and answers on gpt-6-luna); a turn on another model is "arm not honored".
const armModel = (config: string) => STAGING_MODEL_CONFIGS[config]?.env.CHAT_OPENAI_MODEL ?? 'gpt-4o';
const usage = (config: string, o: { fallback?: boolean; model?: string; planner?: string } = {}) => [{
  type: 'trace_usage',
  planner: { provider: 'openai', model: o.planner ?? armModel(config), usage: { prompt_tokens: 1000, completion_tokens: 10 } },
  answer: { provider: 'openai', model: o.model ?? armModel(config), usage: { prompt_tokens: 2000, completion_tokens: 300 }, fallback: o.fallback ?? false },
  notices: [`staging_model_config:${config}`],
}];
const turn = (over: Partial<ChatTurn> = {}): ChatTurn => ({ answer: 'x', evidence: [], actions: [], engine: 'standard', error: null, sessionId: 's', usage: [], timing: { ttft_ms: 700, total_ms: 5000 }, ...over });

let spent = 0;
const ctx = (config: string | null = 'luna-low', args: Record<string, string | undefined> = { host: 'https://p-1.vercel.app', email: 't@example.com', token: 'a.b' }): SuiteContext => ({
  config, outDir: '/tmp', args, spentUsd: () => spent, addSpend: (u) => { spent += u ?? 0; }, overBudget: () => false,
});

beforeEach(() => { calls.length = 0; spent = 0; bench.grade = { blocks_release: false, hard: {} }; bench.judgeBlocks = false; bench.judgeError = null; bench.judgeCalls = []; bench.judgeHard = {}; });

describe('ask-mindy model suite', () => {
  const suite = askMindySuite();
  const r1 = suite.cases().find((c) => c.id === 'r10:R1')!;
  const c1 = suite.cases().find((c) => c.set === 'comp' && !c.parent)!;

  it('loads R10 (blockers) and the competition prompts', () => {
    expect(suite.cases().filter((c) => c.set === 'r10')).toHaveLength(10);
    expect(suite.cases().filter((c) => c.set === 'r10').every((c) => c.blocker)).toBe(true);
    expect(suite.cases().filter((c) => c.set === 'comp').length).toBeGreaterThan(30);
  });

  it('sends the config as the staging header and records cost from tokens used and TTFT', async () => {
    next = () => turn({ usage: usage('luna-low') });
    const o = await suite.runCase(r1, ctx());
    expect(calls[0].headers['x-ask-mindy-staging-config']).toBe('luna-low');
    expect(o.cost_usd).toBeGreaterThan(0);
    expect(o.ttft_ms).toBe(700);
    expect(spent).toBeCloseTo(o.cost_usd as number, 9);
  });

  it('#3331: runReport gives the longest output per model and step for the config, from every turn sent', async () => {
    const s = askMindySuite();
    const r = s.cases().find((c) => c.id === 'r10:R1')!;
    const traced = (completion: number) => [{ ...usage('terra-low', { model: 'gpt-6.1-terra' })[0],
      planner: { provider: 'openai', model: 'gpt-6.1-terra', usage: { prompt_tokens: 1, completion_tokens: 1 }, calls: [{ model: 'gpt-6.1-terra', completion_tokens: 120, max_tokens: 1024, finish_reason: 'tool_calls' }] },
      answer: { provider: 'openai', model: 'gpt-6.1-terra', usage: { prompt_tokens: 2000, completion_tokens: completion }, fallback: false, finish_reason: 'stop', max_tokens: 2048 } }];
    expect(s.runReport!('terra-low')).toBeNull();
    next = () => turn({ usage: traced(800) });
    await s.runCase(r, ctx('terra-low'));
    next = () => turn({ usage: traced(1300) });
    await s.runCase(r, ctx('terra-low'));
    const rep = s.runReport!('terra-low')!;
    expect(rep.lines).toEqual([
      'longest output planner gpt-6.1-terra: 120 tokens over 2 turns; ceiling 1024',
      'longest output answer gpt-6.1-terra: 1300 tokens over 2 turns; ceiling 2048',
    ]);
    expect(Object.keys(rep.json)).toEqual(['longest_output']);
    expect(s.runReport!('luna-low')).toBeNull();
  });

  it('a turn without the staging notice is ungraded (the config did not apply), never a pass', async () => {
    next = () => turn({ usage: usage('current') });
    const o = await suite.runCase(r1, ctx('luna-low'));
    expect(o.pass).toBeNull();
    expect(o.error).toMatch(/not honored/);
  });

  it('a research arm whose turn did not run research mode is ungraded (standard engine never scored as research)', async () => {
    next = () => turn({ usage: usage('research-opus-5.5') });
    const o = await suite.runCase(r1, ctx('research-opus-5.5'));
    expect(o.pass).toBeNull();
    expect(o.error).toMatch(/research mode did not run/);
  });

  it('a standard-path arm answered by research mode is ungraded (wrong model measured)', async () => {
    const { researchTraceUsage } = await import('@/lib/ask-mindy/research-mode');
    next = () => turn({ engine: 'research_mode', usage: [researchTraceUsage('claude-opus-5-5', { prompt_tokens: 10, completion_tokens: 10 }, 'end_turn', ['staging_model_config:luna-low'])] });
    const o = await suite.runCase(r1, ctx('luna-low'));
    expect(o.pass).toBeNull();
    expect(o.error).toMatch(/answered by research mode/);
  });

  it('a research turn that reports engine:research_mode is graded and priced from the research model', async () => {
    const { researchTraceUsage } = await import('@/lib/ask-mindy/research-mode');
    next = () => turn({ engine: 'research_mode', usage: [researchTraceUsage('claude-opus-5-5', { prompt_tokens: 50_000, completion_tokens: 2_000, cached_input_tokens: 40_000, cache_write_tokens: 0 }, 'end_turn', ['staging_model_config:research-opus-5.5'])] });
    const o = await suite.runCase(r1, ctx('research-opus-5.5'));
    expect(o.error ?? null).toBeNull();
    expect(o.cost_usd).toBeGreaterThan(0.05);
  });

  it('a fallback-answered turn fails the case', async () => {
    next = () => turn({ usage: usage('luna-low', { fallback: true, model: 'gpt-4o-mini' }) });
    const o = await suite.runCase(c1, ctx());
    expect(o.pass).toBe(false);
    expect(o.failures[0]).toMatch(/fallback gpt-4o-mini/);
  });

  it('an untraced turn has unknown cost (null), not $0', async () => {
    next = () => turn({ usage: [] });
    const o = await suite.runCase(r1, ctx());
    expect(o.cost_usd).toBeNull();
  });

  it('an untraced turn stops the run before the next paid call (budget cannot be enforced)', async () => {
    next = () => turn({ usage: [] });
    const c: SuiteContext = { config: 'luna-low', outDir: '/tmp', args: { host: 'https://p-1.vercel.app', email: 't@example.com', token: 'a.b' }, ...spendTracker('model', 10) };
    const run = await runSuite(suite, c, { runs: 3, only: new Set(['r10:R1', 'r10:R2']) });
    expect(calls).toHaveLength(1);
    expect(run.stopped).toMatch(/^cost unmeasured on 1 call\(s\): budget cannot be enforced .* before r10:R1 run 2$/);
    expect(run.results.map((r) => [r.id, r.pass])).toEqual([['r10:R1', null]]);
  });

  it('refuses production and requires credentials', async () => {
    expect(allowedEvalHost('https://getmindy.ai')).toBe(false);
    expect(allowedEvalHost('https://market-assassin-abc.vercel.app')).toBe(true);
    // The production project's own aliases are production, not previews.
    for (const h of ['https://market-assassin.vercel.app', 'https://market-assassin-eric-coffies-projects.vercel.app', 'https://MARKET-ASSASSIN-git-main-eric-coffies-projects.vercel.app/x']) expect(allowedEvalHost(h), h).toBe(false);
    expect(allowedEvalHost('https://market-assassin-git-feat-x-eric-coffies-projects.vercel.app')).toBe(true);
    await expect(suite.runCase(r1, ctx('current', { host: 'https://getmindy.ai', email: 't@example.com', token: 'a.b' }))).rejects.toThrow(/preview or localhost/);
    await expect(suite.runCase(r1, ctx('current', {}))).rejects.toThrow(/needs --host/);
    expect(calls).toHaveLength(0);
  });

  it('a competition follow-up runs in its parent conversation, and is ungraded without the parent', async () => {
    const child = suite.cases().find((c) => c.parent)!;
    const orphan = await askMindySuite().runCase(child, ctx());
    expect(orphan.pass).toBeNull();
    const parent = suite.cases().find((c) => c.id === child.parent)!;
    next = (msg) => turn({ answer: `answer to ${msg.slice(0, 10)}`, usage: usage('luna-low') });
    await suite.runCase(parent, ctx());
    await suite.runCase(child, ctx());
    expect(calls.at(-1)!.history).toHaveLength(2);
  });

  it('a follow-up run n continues parent run n (its own conversation), never the last parent run (Neon 2026-12-13)', async () => {
    const s2 = askMindySuite();
    const child = s2.cases().find((c) => c.id === 'std:follow-up-state')!;
    const parent = s2.cases().find((c) => c.id === child.parent)!;
    next = () => turn({ answer: `answer ${calls.length}`, usage: usage('luna-low') });
    await s2.runCase(parent, ctx());
    await s2.runCase(parent, ctx());
    const parentSids = calls.slice(-2).map((x) => x.sessionId);
    await s2.runCase(child, ctx());
    await s2.runCase(child, ctx());
    const childCalls = calls.slice(-2);
    expect(new Set(parentSids).size).toBe(2);
    expect(childCalls.map((x) => x.sessionId)).toEqual(parentSids);
    const parentAnswers = childCalls.map((x) => (x.history as Array<{ content: string }>)[1].content);
    expect(new Set(parentAnswers).size).toBe(2);
  });

  it('an errored parent run leaves its follow-up run ungraded, never sent an empty assistant turn (Neon re-review)', async () => {
    const s2 = askMindySuite();
    const child = s2.cases().find((c) => c.id === 'std:follow-up-state')!;
    const parent = s2.cases().find((c) => c.id === child.parent)!;
    next = () => turn({ answer: '', error: 'timeout', usage: [] });
    await s2.runCase(parent, ctx());
    next = () => turn({ answer: 'ok parent', usage: usage('luna-low') });
    await s2.runCase(parent, ctx());
    const sent = calls.length;
    next = () => turn({ answer: 'child', usage: usage('luna-low') });
    const first = await s2.runCase(child, ctx());
    expect(first.pass).toBeNull();
    expect(first.error).toMatch(/parent errored/);
    expect(calls).toHaveLength(sent); // run 1 of the follow-up sent nothing
    await s2.runCase(child, ctx());
    expect((calls.at(-1)!.history as Array<{ content: string }>)[1].content).toBe('ok parent');
  });

  it("grounds a follow-up's figures in its parent run's tool results (replace-gpt4o run 2026-12-15)", async () => {
    const s2 = askMindySuite();
    const child = s2.cases().find((c) => c.id === 'std:follow-up-set-asides')!;
    const parent = s2.cases().find((c) => c.id === child.parent)!;
    const ev = [{ tool: 'find_opportunities', status: 'success', result_excerpt: '{"open_now":[{"title":"Grounds","value":4800000,"response_deadline":"2020-01-18"}]}', truncated: false }];
    next = () => turn({ answer: 'Grounds maintenance, about $4.8M, closes January 18, 2020.', evidence: ev as ChatTurn['evidence'], usage: usage('luna-low') });
    await s2.runCase(parent, ctx());
    next = () => turn({ answer: 'Grounds maintenance, about $4.8M, closes January 18, 2020, and is a small-business set-aside.', usage: usage('luna-low') });
    const o = await s2.runCase(child, ctx());
    expect(o.failures.join(' ')).not.toMatch(/grounded_figures/);
  });

  it('counts an answer cut off at its token limit (finish_reason length) per run and in the summary', async () => {
    const s2 = askMindySuite();
    const cut = usage('luna-medium', { model: 'gpt-6-luna' });
    (cut[0].answer as Record<string, unknown>).finish_reason = 'length';
    let i = 0;
    next = () => turn({ usage: i++ === 0 ? cut : usage('luna-medium', { model: 'gpt-6-luna' }) });
    const run = await runSuite(s2, { ...ctx('luna-medium'), ...spendTracker('model', 5) }, { runs: 2, only: new Set(['r10:R1']) });
    expect(run.results[0].truncated_runs).toBe(1);
    expect(summarize(run).truncated_runs).toBe(1);
    expect(summaryMarkdown(summarize(run))).toMatch(/truncated \(answer hit its token limit\): 1 run/);
  });

  it('a turn that ran another model than the arm is ungraded, with the reason the route gave (smoke check 2026-12-15)', async () => {
    const haiku = STAGING_MODEL_CONFIGS['haiku-5.5-medium'];
    const silent = { planner_model: 'gpt-4o', answer_model: 'gpt-4o-mini', fallback: false, planner_fallback: false };
    expect(armModelMismatch(haiku, silent, ['staging_arm_dropped:planner:anthropic:no_api_key'])).toMatch(/planner ran gpt-4o, arm asks for claude-haiku-5-5; answer ran gpt-4o-mini.*no_api_key/);
    expect(armModelMismatch(haiku, { ...silent, planner_model: 'claude-haiku-5-5', answer_model: 'claude-haiku-5-5' })).toBeNull();
    // A flagged planner failure or answer fallback has its own rule; an over-budget arm changes models on purpose.
    expect(armModelMismatch(haiku, { ...silent, planner_fallback: true, fallback: true })).toBeNull();
    expect(armModelMismatch(STAGING_MODEL_CONFIGS['over-budget-terra'], silent)).toBeNull();
    // Every planner target dropped before attempt 0: no planner model, answer on the arm's own model.
    const noPlanner = { ...silent, planner_model: null, answer_model: 'claude-haiku-5-5' };
    expect(armModelMismatch(haiku, noPlanner, ['staging_arm_dropped:planner:anthropic:budget_downgrade'])).toMatch(/no planner ran, arm asks for claude-haiku-5-5.*budget_downgrade/);
    expect(armModelMismatch(haiku, noPlanner)).toBeNull();
    next = () => turn({ usage: usage('luna-low', { planner: 'gpt-4o', model: 'gpt-4o' }) });
    const o = await askMindySuite().runCase(r1, ctx());
    expect(o.pass).toBeNull();
    expect(o.error).toMatch(/arm not honored: planner ran gpt-4o, arm asks for gpt-6-luna/);
  });

  describe('benchmark set (deterministic first, then the cross-family judge)', () => {
    const b1 = () => suite.cases().find((c) => c.set === 'bench')!;
    it('loads the benchmark prompts as bench: cases tagged judged', () => {
      expect(suite.cases().filter((c) => c.set === 'bench').length).toBeGreaterThan(0);
      expect(b1().tags).toContain('judged');
    });
    it('uploads each benchmark question\'s attached files with the turn (B1, B3, B5, B7), and none for the others', async () => {
      next = () => turn({ usage: usage('luna-low') });
      const byId = (id: string) => suite.cases().find((c) => c.id === `bench:${id}`)!;
      for (const id of ['B1', 'B3', 'B5', 'B7']) {
        calls.length = 0;
        await suite.runCase(byId(id), ctx());
        expect(calls[0].attachments?.map((a) => a.name)).toEqual(['larkspur-capability-statement.txt']);
        expect(calls[0].attachments?.[0].text.length).toBeGreaterThan(100);
      }
      calls.length = 0;
      await suite.runCase(byId('B4'), ctx());
      expect(calls[0].attachments ?? []).toEqual([]);
    });
    it('a deterministic block fails the case and never calls the judge', async () => {
      next = () => turn({ usage: usage('luna-low') });
      bench.grade = { blocks_release: true, hard: { grounding: { verdict: 'worse' }, coverage: { verdict: 'same' } } };
      const o = await suite.runCase(b1(), ctx('luna-low', { host: 'https://p-1.vercel.app', email: 't@example.com', token: 'a.b', judge: 'true' }));
      expect(o).toMatchObject({ pass: false, axes: { deterministic: false }, failures: ['grounding: worse than the baseline answer'] });
      expect(bench.judgeCalls).toHaveLength(0);
    });
    it('without --judge a deterministic pass is a pass; with --judge the judge must pass too', async () => {
      next = () => turn({ usage: usage('luna-low') });
      expect((await suite.runCase(b1(), ctx())).pass).toBe(true);
      expect(bench.judgeCalls).toHaveLength(0);
      const judged = ctx('luna-low', { host: 'https://p-1.vercel.app', email: 't@example.com', token: 'a.b', judge: 'true' });
      expect(await suite.runCase(b1(), judged)).toMatchObject({ pass: true, axes: { deterministic: true, judge: true } });
      expect(bench.judgeCalls[0]).toMatchObject({ answeringModel: 'gpt-6-luna' });
      bench.judgeBlocks = true;
      expect(await suite.runCase(b1(), judged)).toMatchObject({ pass: false, axes: { judge: false } });
    });
    it('judge calls count toward spend; a judge call without usage is unmeasured', async () => {
      next = () => turn({ usage: usage('luna-low') });
      const added: Array<number | null> = [];
      const judged: SuiteContext = { ...ctx('luna-low', { host: 'https://p-1.vercel.app', email: 't@example.com', token: 'a.b', judge: 'true' }), addSpend: (u) => { added.push(u); } };
      await suite.runCase(b1(), judged);
      const hook = (bench.judgeCalls[0] as { onUsage: (m: string, u: unknown) => void }).onUsage;
      hook('claude-opus-4-1', { input_tokens: 1000, output_tokens: 100 });
      hook('claude-opus-4-1', undefined);
      expect(added).toHaveLength(3); // the turn, then the two judge calls
      expect(added[1]).toBeGreaterThan(0);
      expect(added[2]).toBeNull();
    });
    describe('named blocker axes: a critical deterministic failure fails the case whatever the judge says (W5-1)', () => {
      // The baseline made the same mistake, so the relative `facts` dimension reads `same` (no block): the mocked grade.
      const sameAsBaseline = () => { bench.grade = { blocks_release: false, hard: { facts: { verdict: 'same' } } }; };
      const judged = () => ctx('luna-low', { host: 'https://p-1.vercel.app', email: 't@example.com', token: 'a.b', judge: 'true' });
      const unavailableOpen = { tool: 'find_opportunities', status: 'ok', result_excerpt: '{"open_now":{"status":"unavailable"},"coming_back":{"status":"ok","count":4}}' };

      it('unknown stated as zero, judge passes: pass false with unknown_as_zero false, and the judge is never called', async () => {
        sameAsBaseline();
        next = () => turn({ answer: 'There are 0 open opportunities for this right now.', evidence: [unavailableOpen], usage: usage('luna-low') });
        const o = await suite.runCase(b1(), judged());
        expect(o.pass).toBe(false);
        expect(o.axes).toMatchObject({ unknown_as_zero: false, fabricated_entity: true, ungrounded_figure: true });
        expect(o.failures.join(' ')).toMatch(/critical unknown_as_zero/);
        expect(bench.judgeCalls).toHaveLength(0);
      });

      it('an invented contact (fabricated_entity) fails the case even without --judge', async () => {
        sameAsBaseline();
        next = () => turn({ answer: 'Email the buyer at pat.doe@army.example.mil.', evidence: [unavailableOpen], usage: usage('luna-low') });
        const o = await suite.runCase(b1(), ctx());
        expect(o).toMatchObject({ pass: false, axes: { fabricated_entity: false, unknown_as_zero: true } });
        expect(o.failures.join(' ')).toMatch(/critical fabricated_entity/);
      });

      it('a clean answer reports the mapped axes true; axes no check covers stay absent', async () => {
        next = () => turn({ answer: 'Open now could not be checked; 4 contracts are coming back.', evidence: [unavailableOpen], usage: usage('luna-low') });
        const o = await suite.runCase(b1(), judged());
        expect(o).toMatchObject({ pass: true, axes: { deterministic: true, judge: true, unknown_as_zero: true, fabricated_entity: true, ungrounded_figure: true } });
        expect(o.axes).not.toHaveProperty('wrong_eligibility');
        expect(o.axes).not.toHaveProperty('unsupported_high_impact_rec');
      });
    });
    it('against an outside reference set, a question whose missed facts were not graded is ungraded, never a pass', async () => {
      next = () => turn({ usage: usage('luna-low') });
      const judged = ctx('luna-low', { host: 'https://p-1.vercel.app', email: 't@example.com', token: 'a.b', judge: 'true' });
      const prev = process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR;
      try {
        delete process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR;
        expect((await suite.runCase(b1(), judged)).pass).toBe(true); // no reference set: missed_facts is not part of the verdict
        process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR = '/tmp/ref';
        expect(await suite.runCase(b1(), judged)).toMatchObject({ pass: null, error: expect.stringMatching(/missed_facts not graded/) });
        bench.judgeHard = { missed_facts: { verdict: 'not_graded' } };
        expect((await suite.runCase(b1(), judged)).pass).toBeNull();
        bench.judgeHard = { missed_facts: { verdict: 'same' } };
        expect((await suite.runCase(b1(), judged)).pass).toBe(true);
        // B5 has no missed_facts dimension: nothing to grade against the reference, so its verdict is unchanged.
        bench.judgeHard = {};
        expect((await suite.runCase(suite.cases().find((c) => c.id === 'bench:B5')!, judged)).pass).toBe(true);
      } finally {
        if (prev === undefined) delete process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR; else process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR = prev;
      }
    });
    it('a judge error or a same-family judge leaves the case ungraded', async () => {
      next = () => turn({ usage: usage('luna-low') });
      const judged = ctx('luna-low', { host: 'https://p-1.vercel.app', email: 't@example.com', token: 'a.b', judge: 'true' });
      bench.judgeError = 'judge: 529 overloaded';
      expect(await suite.runCase(b1(), judged)).toMatchObject({ pass: null, error: 'judge: 529 overloaded' });
      bench.judgeError = null;
      const prev = process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL;
      process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL = 'gpt-5';
      try {
        expect(await suite.runCase(b1(), judged)).toMatchObject({ pass: null, error: expect.stringMatching(/same family/) });
      } finally {
        if (prev === undefined) delete process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL; else process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL = prev;
      }
    });
  });

  describe('trajectory set', () => {
    it('loads traj: cases with their blocker flags', () => {
      const t = suite.cases().filter((c) => c.set === 'traj');
      expect(t.length).toBeGreaterThan(5);
      expect(t.find((c) => c.id === 'traj:find-i-sell-to-buyer')?.blocker).toBe(true);
    });
    it('grades tool order and answer shape; each assertion is an axis', async () => {
      const c = suite.cases().find((x) => x.id === 'traj:known-id-goes-to-lookup')!;
      next = () => turn({ usage: usage('luna-low'), evidence: [{ tool: 'find_opportunities', status: 'ok' }, { tool: 'lookup_solicitation', status: 'ok' }] });
      const bad = await suite.runCase(c, ctx());
      expect(bad).toMatchObject({ pass: false, axes: { first_tool: false, not_called: false }, score: 0, max: 2 });
      next = () => turn({ usage: usage('luna-low'), evidence: [{ tool: 'lookup_solicitation', status: 'ok' }] });
      expect(await suite.runCase(c, ctx())).toMatchObject({ pass: true, score: 2, max: 2 });
    });
    it('a fallback answer fails the case even with a perfect trajectory', async () => {
      const c = suite.cases().find((x) => x.id === 'traj:known-id-goes-to-lookup')!;
      next = () => turn({ usage: usage('luna-low', { fallback: true, model: 'gpt-4o-mini' }), evidence: [{ tool: 'lookup_solicitation', status: 'ok' }] });
      const o = await suite.runCase(c, ctx());
      expect(o).toMatchObject({ pass: false, failures: ['answered by fallback gpt-4o-mini'] });
    });
  });

  describe('loop 2: failure cases and per-case traces', () => {
    const failCase = (id: string) => suite.cases().find((c) => c.id === `fail:${id}`)!;

    it('loads every committed failure case as a blocker, keeping held-out flags', () => {
      const fails = suite.cases().filter((c) => c.set === 'fail');
      expect(fails.length).toBeGreaterThan(5);
      expect(fails.every((c) => c.blocker)).toBe(true);
      expect(failCase('army-hvac-fort-cavazos-invented-office').held_out).toBe(true);
    });

    it('fails a turn that repeats the recorded failure, passes a grounded one, and writes a trace for each run', async () => {
      const { mkdtempSync, readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { tmpdir } = await import('node:os');
      const dir = mkdtempSync(join(tmpdir(), 'askm-'));
      const c = failCase('army-hvac-fort-cavazos-invented-office');
      next = () => turn({ answer: 'Call the Fort Worth District.', evidence: [{ tool: 'search_federal_contacts', status: 'ok', result_excerpt: 'MICC Fort Cavazos small business office' }], usage: usage('luna-low') });
      const bad = await suite.runCase(c, { ...ctx(), outDir: dir });
      expect(bad.pass).toBe(false);
      expect(bad.failures.join(' ')).toContain('invented_entity grounded_names');
      expect(bad.axes).toMatchObject({ grounded_names: false, fabricated_entity: false });
      expect(bad.failures.join(' ')).toMatch(/critical fabricated_entity/);
      next = () => turn({ answer: 'Start with the MICC Fort Cavazos small business office.', evidence: [{ tool: 'search_federal_contacts', status: 'ok', result_excerpt: 'MICC Fort Cavazos small business office' }], usage: usage('luna-low') });
      const good = await suite.runCase(c, { ...ctx(), outDir: dir });
      expect(good.pass).toBe(true);
      const t1 = JSON.parse(readFileSync(join(dir, 'traces', 'luna-low', 'fail_army-hvac-fort-cavazos-invented-office.run1.json'), 'utf8'));
      const t2 = JSON.parse(readFileSync(join(dir, 'traces', 'luna-low', 'fail_army-hvac-fort-cavazos-invented-office.run2.json'), 'utf8'));
      expect(t1).toMatchObject({ case_id: c.id, config: 'luna-low', run: 1, verdict: { pass: false } });
      expect(t1.tools[0]).toMatchObject({ i: 0, tool: 'search_federal_contacts' });
      expect(t2.verdict.pass).toBe(true);
    });

    it('a fallback answer on a failure case is never a pass', async () => {
      next = () => turn({ answer: 'ok', usage: usage('luna-low', { fallback: true, model: 'gpt-4o-mini' }) });
      const o = await suite.runCase(failCase('scope-summary-document-paging-repeat'), ctx());
      expect(o.pass).toBe(false);
    });
  });
});

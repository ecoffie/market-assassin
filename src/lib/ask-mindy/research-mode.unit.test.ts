/**
 * Research mode engine (ASK_MINDY_RESEARCH_MODE). The loop is Claude's; these tests pin the harness: limits, full
 * results, parallel calls, the final no-tools step, the figure check, and tool parity with the MCP catalog.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  researchModeEnabledFor, toAnthropicTools, runResearchLoop, billedInputTokens, describeResearchError, researchFailureReason, groundAnswer, fullResult, progressLine, researchSystemPrompt, RESEARCH_SYSTEM_STATIC, researchSystemDynamic, wantsReport, RESEARCH_SYNTHESIS_AT_CALLS,
  RESEARCH_INSTRUCTIONS, RESEARCH_WITHHELD_TOOLS, RESEARCH_EXTRA_TOOLS, RESULT_CEILING_CHARS, FINAL_RESERVE_MS, researchToolDefs,
} from './research-mode';
import { MCP_CONNECTOR_INSTRUCTIONS } from '@/lib/mcp/schedule-discovery';
import { listPublicMcpTools } from '@/lib/mcp/public-catalog';
import { createChatToolExecutor } from '@/lib/chat/chat-tool-executor';
import { SEARCH_WEB_TOOL_DEF, SEARCH_WEB } from '@/lib/chat/search-web-tool';
import { chatToolPolicy, isChatOfferable } from '@/lib/chat/chat-tool-policy';

type Block = Record<string, unknown>;
const msg = (content: Block[], stop: string) => ({ content, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } });
const toolUse = (id: string, name: string, input: Block = {}) => ({ type: 'tool_use', id, name, input });
const text = (t: string) => ({ type: 'text', text: t });
const scripted = (replies: Array<ReturnType<typeof msg>>) => {
  const create = vi.fn(async () => replies.length > 1 ? replies.shift()! : replies[0]);
  return { client: { messages: { create } } as never, create };
};
const base = { model: 'm', system: 's', conversation: [{ role: 'user' as const, content: 'Assess Ridgeline Digital.' }], tools: [{ name: 'find_opportunities', description: 'd', input_schema: { type: 'object' } }] };

describe('flag', () => {
  it('is off by default and on only for the allowlist', () => {
    expect(researchModeEnabledFor('a@b.com', {})).toBe(false);
    expect(researchModeEnabledFor('a@b.com', { ASK_MINDY_RESEARCH_MODE: 'true' })).toBe(false);
    expect(researchModeEnabledFor('a@b.com', { ASK_MINDY_RESEARCH_MODE: 'true', ASK_MINDY_RESEARCH_MODE_ALLOWLIST: 'a@b.com' })).toBe(true);
  });
});

describe('the loop is Claude\'s: call, read, call again, then answer', () => {
  it('parallel tool calls in one step run as one batch; full results go back; the final text is the answer', async () => {
    const { client, create } = scripted([
      msg([text('Checking two things.'), toolUse('t1', 'find_opportunities', { query: 'x' }), toolUse('t2', 'search_web', { query: 'y' })], 'tool_use'),
      msg([text('Here is the decision.')], 'end_turn'),
    ]);
    const execute = vi.fn(async (cs: Array<{ id: string }>) => cs.map((c) => ({ id: c.id, content: `result ${c.id}` })));
    const r = await runResearchLoop({ ...base, client, execute });
    expect(execute).toHaveBeenCalledTimes(1);
    expect((execute.mock.calls[0] as never[])[0]).toHaveLength(2);
    const second = (create.mock.calls[1] as never[])[0] as { messages: Array<{ role: string; content: Block[] }> };
    const results = second.messages[second.messages.length - 1].content;
    expect(results.map((b) => b.content)).toEqual(['result t1', 'result t2']);
    expect(r).toMatchObject({ text: 'Here is the decision.', stop: 'done', calls: 2, steps: 2 });
    expect(r.evidence).toEqual(expect.arrayContaining(['result t1', 'result t2']));
  });

  it('the intermediate "thinking out loud" text is never the answer', async () => {
    const { client } = scripted([msg([text('Let me look.'), toolUse('t1', 'find_opportunities')], 'tool_use'), msg([text('Final.')], 'end_turn')]);
    const r = await runResearchLoop({ ...base, client, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) });
    expect(r.text).toBe('Final.');
  });

  it('the call cap: calls beyond it are not run, then one final step with tools disabled answers', async () => {
    const { client, create } = scripted([
      msg([toolUse('a', 'find_opportunities'), toolUse('b', 'find_opportunities')], 'tool_use'),
      msg([toolUse('c', 'find_opportunities'), toolUse('d', 'find_opportunities')], 'tool_use'),
      msg([text('Answer from what I have.')], 'end_turn'),
    ]);
    const execute = vi.fn(async (cs: Array<{ id: string }>) => cs.map((c) => ({ id: c.id, content: 'ok' })));
    const r = await runResearchLoop({ ...base, client, execute, maxCalls: 3 });
    expect(r.calls).toBe(3);
    expect((execute.mock.calls[1] as never[])[0]).toHaveLength(1);
    const last = (create.mock.calls[2] as never[])[0] as { tool_choice: { type: string }; messages: Array<{ content: Block[] }> };
    expect(last.tool_choice).toEqual({ type: 'none' });
    expect(JSON.stringify(last.messages[last.messages.length - 1].content)).toMatch(/Research is complete/);
    expect(JSON.stringify(last.messages[last.messages.length - 1].content)).toMatch(/Not run: the tool-call limit/);
    expect(r.stop).toBe('max_calls');
    expect(r.text).toBe('Answer from what I have.');
  });

  it('onFinalStep fires once when a limit forces the final answer (the "writing" phase)', async () => {
    const { client } = scripted([msg([toolUse('a', 'find_opportunities')], 'tool_use'), msg([text('Done.')], 'end_turn')]);
    const onFinalStep = vi.fn();
    await runResearchLoop({ ...base, client, maxCalls: 1, onFinalStep, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) });
    expect(onFinalStep).toHaveBeenCalledTimes(1);
    expect(onFinalStep).toHaveBeenCalledWith('max_calls');
  });

  it('the deadline: once less than the final reserve is left, the next step answers with tools disabled', async () => {
    let t = 0;
    const { client, create } = scripted([msg([toolUse('a', 'find_opportunities')], 'tool_use'), msg([text('Partial answer.')], 'end_turn')]);
    const r = await runResearchLoop({ ...base, client, now: () => t, deadlineMs: FINAL_RESERVE_MS + 10_000, execute: async (cs) => { t += 20_000; return cs.map((c) => ({ id: c.id, content: 'ok' })); } });
    expect(((create.mock.calls[1] as never[])[0] as { tool_choice: { type: string } }).tool_choice).toEqual({ type: 'none' });
    expect(r).toMatchObject({ stop: 'deadline', text: 'Partial answer.' });
  });

  it('harness digest: the model sees the header before the full result; evidence and the harness keep the raw result', async () => {
    const seen: string[] = [];
    const harness = { onAnswer: (_a: string, cs: Array<{ result_excerpt: string }>) => { seen.push(...cs.map((c) => c.result_excerpt)); return null; }, digest: (tool: string, c: string) => (c === 'big' ? `[Digest of ${tool}]` : null) };
    const { client, create } = scripted([msg([toolUse('a', 'find_opportunities'), toolUse('b', 'find_opportunities')], 'tool_use'), msg([text('Done.')], 'end_turn')]);
    const r = await runResearchLoop({ ...base, client, harness, execute: async (cs) => cs.map((c) => ({ id: c.id, content: c.id === 'a' ? 'big' : 'small' })) });
    const second = (create.mock.calls[1] as never[])[0] as { messages: Array<{ content: Block[] }> };
    expect(second.messages[second.messages.length - 1].content.map((b) => b.content)).toEqual(['[Digest of find_opportunities]\nbig', 'small']);
    expect(r.evidence).toEqual(expect.arrayContaining(['big', 'small']));
    expect(r.evidence.some((e) => e.includes('Digest'))).toBe(false);
    expect(seen).toEqual(['big', 'small']);
  });

  it('harness digest: a failed call is never digested', async () => {
    const digest = vi.fn(() => '[D]');
    const { client, create } = scripted([msg([toolUse('a', 'find_opportunities')], 'tool_use'), msg([text('Done.')], 'end_turn')]);
    await runResearchLoop({ ...base, client, harness: { onAnswer: () => null, digest }, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'error text', isError: true })) });
    expect(digest).not.toHaveBeenCalled();
    const second = (create.mock.calls[1] as never[])[0] as { messages: Array<{ content: Block[] }> };
    expect(second.messages[second.messages.length - 1].content[0].content).toBe('error text');
  });

  it('harness: a step cut off at max_tokens with no text gets one final step with tools off (re-run 3, r10:R1 run 3)', async () => {
    const harness = { onAnswer: () => null };
    const { client, create } = scripted([
      msg([toolUse('a', 'find_opportunities')], 'tool_use'),
      msg([{ type: 'thinking', thinking: 'x'.repeat(50) }], 'max_tokens'),
      msg([text('Answer from what was gathered.')], 'end_turn'),
    ]);
    const onFinalStep = vi.fn();
    const r = await runResearchLoop({ ...base, client, harness, onFinalStep, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) });
    const last = (create.mock.calls[2] as never[])[0] as { max_tokens: number; tool_choice: { type: string }; messages: Array<{ content: Block[] }> };
    expect(last.max_tokens).toBe(32_000);
    expect(last.tool_choice).toEqual({ type: 'none' });
    expect(JSON.stringify(last.messages[last.messages.length - 1].content)).toMatch(/Research is complete/);
    expect(onFinalStep).toHaveBeenCalledWith('cut_off');
    expect(r).toMatchObject({ text: 'Answer from what was gathered.', stop: 'cut_off' });
  });

  it('harness: a second cut-off step still ends as no_answer; without the harness a cut-off step is no_answer at once', async () => {
    const cut = msg([], 'max_tokens');
    const one = scripted([msg([toolUse('a', 'find_opportunities')], 'tool_use'), cut, cut]);
    const exec = async (cs: Array<{ id: string }>) => cs.map((c) => ({ id: c.id, content: 'ok' }));
    expect((await runResearchLoop({ ...base, client: one.client, harness: { onAnswer: () => null }, execute: exec })).stop).toBe('no_answer');
    expect(one.create).toHaveBeenCalledTimes(3);
    const two = scripted([msg([toolUse('a', 'find_opportunities')], 'tool_use'), cut]);
    expect((await runResearchLoop({ ...base, client: two.client, execute: exec })).stop).toBe('no_answer');
    expect(two.create).toHaveBeenCalledTimes(2);
  });

  it('harness: a FIRST step cut off with nothing gathered stays no_answer (Gemini review: never write from nothing)', async () => {
    const { client, create } = scripted([msg([{ type: 'thinking', thinking: 'x' }], 'max_tokens'), msg([text('Ungrounded.')], 'end_turn')]);
    const r = await runResearchLoop({ ...base, client, harness: { onAnswer: () => null }, execute: async () => [] });
    expect(r.stop).toBe('no_answer');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('an answer cut off at max_tokens is written once more, tools off, at 32K (unseen-12 AP-H5/AP-U2)', async () => {
    const { client, create } = scripted([
      msg([toolUse('a', 'find_opportunities')], 'tool_use'),
      msg([text('Move 1: scope, size and set-a')], 'max_tokens'),
      msg([text('The whole answer.')], 'end_turn'),
    ]);
    const onFinalStep = vi.fn();
    const r = await runResearchLoop({ ...base, client, harness: { onAnswer: () => null }, onFinalStep, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) });
    expect(create).toHaveBeenCalledTimes(3);
    const bodies = create.mock.calls.map((c) => (c as never[])[0] as { max_tokens: number; tool_choice: { type: string }; messages: Array<{ role: string; content: Block[] }> });
    expect(bodies[1].max_tokens).toBe(16_000);
    expect(bodies[2].max_tokens).toBe(32_000);
    expect(bodies[2].tool_choice).toEqual({ type: 'none' });
    const lastMsg = bodies[2].messages[bodies[2].messages.length - 1];
    expect(lastMsg.role).toBe('user');
    expect(JSON.stringify(lastMsg.content)).toMatch(/cut off at the length limit/);
    expect(JSON.stringify(bodies[2].messages)).not.toMatch(/scope, size and set-a/);
    expect(onFinalStep).toHaveBeenCalledWith('cut_off');
    expect(r).toMatchObject({ text: 'The whole answer.', stop: 'cut_off' });
    expect(r.truncated).toBeUndefined();
  });

  it('a forced final answer cut off is rewritten once; a second cut stays marked truncated', async () => {
    const cut = msg([text('Half an answ')], 'max_tokens');
    const { client, create } = scripted([msg([toolUse('a', 'find_opportunities')], 'tool_use'), cut, cut]);
    const r = await runResearchLoop({ ...base, client, maxCalls: 1, harness: { onAnswer: () => null }, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) });
    expect(create).toHaveBeenCalledTimes(3);
    expect(((create.mock.calls[2] as never[])[0] as { max_tokens: number }).max_tokens).toBe(32_000);
    expect(r).toMatchObject({ stop: 'max_calls', truncated: true });
  });

  it('without the harness (production Opus research mode) a cut-off answer is rewritten too', async () => {
    const exec = async (cs: Array<{ id: string }>) => cs.map((c) => ({ id: c.id, content: 'ok' }));
    const { client, create } = scripted([msg([toolUse('a', 'find_opportunities')], 'tool_use'), msg([text('Half')], 'max_tokens'), msg([text('Whole.')], 'end_turn')]);
    const r = await runResearchLoop({ ...base, client, execute: exec });
    expect(create).toHaveBeenCalledTimes(3);
    expect(((create.mock.calls[2] as never[])[0] as { max_tokens: number }).max_tokens).toBe(32_000);
    expect(r).toMatchObject({ text: 'Whole.' });
    expect(r.truncated).toBeUndefined();
  });

  it('a rewrite that times out, throws or writes nothing keeps the cut answer, marked truncated (Codex on #3605)', async () => {
    const exec = async (cs: Array<{ id: string }>) => cs.map((c) => ({ id: c.id, content: 'ok' }));
    const tool = () => msg([toolUse('a', 'find_opportunities')], 'tool_use');
    const cut = () => msg([text('Move 1: half')], 'max_tokens');
    const fail = (err: Error) => {
      let n = 0;
      const create = vi.fn(async () => { n++; if (n === 1) return tool(); if (n === 2) return cut(); throw err; });
      return { client: { messages: { create } } as never, create };
    };
    // A timeout may still be billed, so the request list is marked incomplete with a null; an HTTP 529 never ran, so it is not.
    const cases: Array<[Error, boolean]> = [[new Error('request timed out'), true], [Object.assign(new Error('overloaded'), { status: 529 }), false]];
    for (const [err, billed] of cases) {
      const { client, create } = fail(err);
      const r = await runResearchLoop({ ...base, client, execute: exec });
      expect(create).toHaveBeenCalledTimes(3);
      expect(r).toMatchObject({ text: 'Move 1: half', truncated: true });
      expect(r.requests).toHaveLength(billed ? 3 : 2);
      expect(r.requests.includes(null)).toBe(billed);
      if (billed) expect(r.requests.at(-1)).toBeNull();
    }
    const empty = scripted([tool(), cut(), msg([], 'end_turn')]);
    expect(await runResearchLoop({ ...base, client: empty.client, execute: exec })).toMatchObject({ text: 'Move 1: half', truncated: true });
  });

  it('a cut-off answer is not rewritten with nothing gathered or with no time left', async () => {
    const exec = async (cs: Array<{ id: string }>) => cs.map((c) => ({ id: c.id, content: 'ok' }));
    const cut = msg([text('Half')], 'max_tokens');
    const nothing = scripted([cut]);
    expect(await runResearchLoop({ ...base, client: nothing.client, execute: exec })).toMatchObject({ truncated: true });
    expect(nothing.create).toHaveBeenCalledTimes(1);
    let t = 0;
    const late = scripted([msg([toolUse('a', 'find_opportunities')], 'tool_use'), cut]);
    const r = await runResearchLoop({ ...base, client: late.client, now: () => t, deadlineMs: FINAL_RESERVE_MS + 10_000, execute: async (cs) => { t += 20_000; return exec(cs); } });
    expect(r).toMatchObject({ truncated: true });
    expect(late.create).toHaveBeenCalledTimes(2);
  });

  it('a model that returns nothing is no_answer (the route then says so plainly)', async () => {
    const { client } = scripted([msg([], 'end_turn')]);
    expect((await runResearchLoop({ ...base, client, execute: async () => [] })).stop).toBe('no_answer');
  });
});

describe('full results', () => {
  it('a result is passed whole up to the ceiling; beyond it the cut is marked, never silent', () => {
    expect(fullResult('x'.repeat(1000))).toEqual({ content: 'x'.repeat(1000), cut: 0 });
    const big = fullResult('y'.repeat(RESULT_CEILING_CHARS + 5));
    expect(big.cut).toBe(5);
    expect(big.content).toMatch(/\[\.\.\. 5 more characters of this result were not shown\]$/);
  });
});

describe('figure check after the loop (#2442 on research answers)', () => {
  it('an untraceable figure triggers one revision; a clean revision is used without disclosure', async () => {
    const revise = vi.fn(async () => 'The contract is worth $1.2M.');
    const r = await groundAnswer({ text: 'The contract is worth $4.2M.', evidence: ['obligated $1.2M'], revise });
    expect(revise).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ text: 'The contract is worth $1.2M.', revised: true, disclosed: false, untraceable: ['$4.2M'] });
  });
  it('still untraceable after revision: the answer opens with the disclosure naming the figure', async () => {
    const r = await groundAnswer({ text: 'Worth $4.2M.', evidence: ['obligated $1.2M'], revise: async () => 'Worth $4.2M.' });
    expect(r.disclosed).toBe(true);
    expect(r.text.split('\n')[0]).toMatch(/^I could not fully verify this answer/);
    expect(r.text).toContain('These figures could not be traced to the data: $4.2M.');
  });
  it('an invented phone is named in the rewrite note; one that survives the rewrite is redacted, not disclosed', async () => {
    const revise = vi.fn(async () => 'Call the Army OSBP at 703-555-0100.');
    const r = await groundAnswer({ text: 'Call the Army OSBP at 703-555-0100.', evidence: ['{"phone":"(202) 555-0142"}'], revise });
    expect(revise.mock.calls[0][0]).toContain('703-555-0100');
    expect(r.text).toBe('Call the Army OSBP at (contact detail not verified).');
    expect(r).toMatchObject({ disclosed: false, contacts_redacted: ['703-555-0100'] });
  });
  it('a contact the rewrite corrects is kept', async () => {
    const r = await groundAnswer({ text: 'Email jane@army.mil.', evidence: ['jane@usace.army.mil'], revise: async () => 'Email jane@usace.army.mil.' });
    expect(r).toMatchObject({ text: 'Email jane@usace.army.mil.', revised: true, disclosed: false });
    expect(r.contacts_redacted).toBeUndefined();
  });
  it('a rewrite that wipes checked figures is refused: the original is kept and the bad figure disclosed (gate r10:R7)', async () => {
    const text = 'GSA CALC+ rates: analyst $95.10, senior $142.50, lead $160.00, manager $175.25. Total $9.9M.';
    const evidence = ['labor rates $95.10 $142.50 $160.00 $175.25 (hourly)'];
    const revise = vi.fn(async () => 'No tool output is visible in this conversation. All rates: not established.');
    const r = await groundAnswer({ text, evidence, revise });
    expect(revise.mock.calls[0][0]).toMatch(/Change nothing else/);
    expect(revise.mock.calls[0][0]).not.toMatch(/point to the result/);
    expect(r.text).toContain('$142.50');
    expect(r.text).not.toMatch(/No tool output is visible/);
    expect(r).toMatchObject({ revised: false, disclosed: true, untraceable: ['$9.9M'] });
  });
  it('a small answer whose one or two checked figures are wiped is refused too', async () => {
    const r = await groundAnswer({ text: 'Rates $95.10 and $142.50. Total $9.9M.', evidence: ['$95.10 $142.50'], revise: async () => 'Rates are not established. Total not established.' });
    expect(r).toMatchObject({ revised: false, disclosed: true });
    expect(r.text).toContain('$142.50');
  });
  it('a refusal about missing tool output is refused even if it keeps the figures', async () => {
    const r = await groundAnswer({ text: 'Rates $95.10 and $142.50. Total $9.9M.', evidence: ['$95.10 $142.50'], revise: async () => "I can't see the tool results. Rates $95.10 and $142.50." });
    expect(r.revised).toBe(false);
    expect(r.text).not.toMatch(/can't see/);
  });
  it('the refusal check does not fire on affirmative wording', async () => {
    const r = await groundAnswer({ text: 'Rates $95.10 and $142.50. Total $9.9M.', evidence: ['$95.10 $142.50'], revise: async () => 'The tool output is visible in Sources. Rates $95.10 and $142.50. Total not established.' });
    expect(r.revised).toBe(true);
  });
  it('a rewrite that reformats checked figures is kept (matched by value, not spelling)', async () => {
    const text = 'Awarded $1,200,000 on 2026-09-30; option $450,000 on 2027-01-15; ceiling $2,000,000. Total $9.9M.';
    const evidence = ['amount 1200000 date 2026-09-30 option 450000 2027-01-15 ceiling 2000000'];
    const revised = 'Awarded $1.2M on September 30, 2026; option $450K on January 15, 2027; ceiling $2M. Total not established.';
    const r = await groundAnswer({ text, evidence, revise: async () => revised });
    expect(r).toMatchObject({ text: revised, revised: true, disclosed: false });
  });
  it('an errored tool result never grounds a figure', async () => {
    const run = await runResearchLoop({
      client: { messages: { create: vi.fn()
        .mockResolvedValueOnce({ content: [{ type: 'tool_use', id: 't1', name: 'search_past_contracts', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } })
        .mockResolvedValueOnce({ content: [{ type: 'text', text: 'Worth $7.7M.' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) } } as never,
      model: 'm', system: 's', conversation: [{ role: 'user', content: 'q' }], tools: [],
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ERROR: upstream said total 7700000 failed', isError: true })),
    } as never);
    expect(run.evidence.join('\n')).not.toMatch(/7700000/);
  });
  it('a rewrite that only removes the flagged figure is used', async () => {
    const r = await groundAnswer({ text: 'Rates $95.10 and $142.50. Total $9.9M.', evidence: ['$95.10 $142.50'], revise: async () => 'Rates $95.10 and $142.50. Total not established.' });
    expect(r).toMatchObject({ text: 'Rates $95.10 and $142.50. Total not established.', revised: true, disclosed: false });
  });
  it('a grounded answer is untouched', async () => {
    const revise = vi.fn();
    expect(await groundAnswer({ text: 'Worth $1.2M.', evidence: ['obligated $1.2M'], revise })).toMatchObject({ text: 'Worth $1.2M.', revised: false, disclosed: false });
    expect(revise).not.toHaveBeenCalled();
  });
});

describe('instructions', () => {
  it('the system prompt is the MCP connector instructions verbatim, then the research spec and the output standard', () => {
    const sys = researchSystemPrompt({ today: '2026-11-25' });
    expect(sys.startsWith(MCP_CONNECTOR_INSTRUCTIONS)).toBe(true);
    expect(sys).toContain('IDENTITY FIRST');
    expect(sys).toContain('No homework');
    expect(sys).toContain('Lead with the decision');
  });
  it('a request for a plan or first steps is researched, not answered with one FIND and a wait (unseen AP-H4, 2026-12-22)', () => {
    // Opus 5.5 and Fable 5.2 both stopped "What should my first steps be to win work at DISA?" after one
    // find_opportunities call: the first-turn rule applied, and the FIND result says ONE FIND / WAIT.
    expect(RESEARCH_INSTRUCTIONS).toMatch(/Nor when the customer asks for a plan, first steps, next steps or what to do to win work/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/ONE FIND \/ WAIT lines in a find_opportunities result are for a first-value turn, not for a plan/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/applies to broad market questions/);
  });
  it('buyer problems come from cited sources; reported officers are worded as reported and verified', () => {
    expect(RESEARCH_INSTRUCTIONS).toMatch(/LEGACY_MANUAL or unsourced is a hypothesis to verify, never evidence/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/strategic plans and budget justifications on the agency's own site/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/officers as reported to USASpending/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/none_reported does not mean the company has no leaders/);
  });
  it('registration facts say what the SAM record shows WITHOUT its date (Eric, 2026-11-27); never "go check SAM.gov"', () => {
    expect(RESEARCH_INSTRUCTIONS).toMatch(/say what Mindy's SAM registration record shows, without the record's date/);
    expect(RESEARCH_INSTRUCTIONS).not.toMatch(/registration record from August/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/never tell the customer to go check SAM\.gov/);
  });
  it('CUI- or classification-marked screenshots and pasted text are not used (guidance line; not an enforcement control)', () => {
    expect(RESEARCH_INSTRUCTIONS).toContain("If a screenshot or pasted text carries a CUI or classification marking, do not read or use its contents; tell the customer Mindy can't process controlled material.");
  });
  it('the spec is generic: no reference-case company, person or identifier', () => {
    expect(RESEARCH_INSTRUCTIONS).not.toMatch(/\bEFS\b|Norwich|Colon|X6PKH4P1T124|UConn/i);
  });
  it('progress lines are plain words, no tool names', () => {
    expect(progressLine('Contractor award history (USASpending)')).toBe('Checking contractor award history.');
  });
});

describe('tool parity with the MCP catalog', () => {
  const fn = (d: Record<string, unknown>) => (d as { function: { name: string; description?: string; parameters?: unknown } }).function;
  it('every public MCP tool is offered with its description and schema unchanged, or is a listed, justified exception', () => {
    const executor = createChatToolExecutor({ userEmail: 'a@b.com', tier0: { defs: [SEARCH_WEB_TOOL_DEF as never], names: new Set([SEARCH_WEB]), execute: async () => ({}) } });
    const research = toAnthropicTools(researchToolDefs(executor.offeredToolDefs(), new Set([SEARCH_WEB])));
    const byName = new Map(research.map((t) => [t.name, t]));
    const exceptions: Record<string, string> = {};
    for (const raw of listPublicMcpTools()) {
      const f = fn(raw);
      const t = byName.get(f.name);
      if (t) {
        expect(t.description, f.name).toBe(f.description ?? '');
        expect(t.input_schema, f.name).toEqual(f.parameters ?? { type: 'object', properties: {} });
        continue;
      }
      const policy = chatToolPolicy(f.name, true);
      exceptions[f.name] = RESEARCH_WITHHELD_TOOLS.has(f.name) ? 'withheld (regression list)'
        : !isChatOfferable(policy) ? `chat policy: ${policy.decision}` : 'UNEXPLAINED';
    }
    expect(Object.entries(exceptions).filter(([, why]) => why === 'UNEXPLAINED')).toEqual([]);
    expect(byName.has('search_web')).toBe(true);
    // The other direction: nothing outside the public catalog except Ask Mindy's private tools.
    const pub = new Set(listPublicMcpTools().map((d) => fn(d).name));
    expect(research.map((t) => t.name).filter((n) => !pub.has(n)).sort()).toEqual(['get_buying_offices', 'search_web']);
    for (const n of ['lookup_sam_entity', 'get_contractor_award_history', 'get_solicitation_incumbent', 'get_solicitation_documents', 'find_opportunities']) expect(byName.has(n), n).toBe(true);
    expect([...RESEARCH_EXTRA_TOOLS]).toEqual(['get_buying_offices']);
  });
});

describe('zero live SAM in research mode (samCacheOnly, #2458)', () => {
  it('nothing is withheld: every SAM-backed tool runs cache-only under the context flag', () => {
    expect([...RESEARCH_WITHHELD_TOOLS]).toEqual([]);
  });
  it('the instructions fill gaps from official public sources and settle AbilityOne themselves', () => {
    expect(RESEARCH_INSTRUCTIONS).toMatch(/official public source with search_web and read_web_page/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/check abilityone\.gov yourself/);
  });
});

describe('the writing budget (Eric: 30 calls of breadth and no report)', () => {
  const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => toolUse(`${prefix}${i}`, 'find_opportunities'));
  it('research stops at 24 calls and the answer is written, decision first, with no process talk asked for', async () => {
    let step = 0;
    const create = vi.fn(async (body: { tool_choice: { type: string } }) => (body.tool_choice.type === 'none' ? msg([text('The answer.')], 'end_turn') : msg(many(4, `s${++step}-`), 'tool_use')));
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) });
    expect(RESEARCH_SYNTHESIS_AT_CALLS).toBe(24);
    expect(r.calls).toBe(24);
    expect(r.stop).toBe('max_calls');
    const final = (create.mock.calls.at(-1) as never[])[0] as { messages: Array<{ content: Array<{ text?: string }> }> };
    const note = JSON.stringify(final.messages[final.messages.length - 1].content);
    expect(note).toMatch(/decision first/);
    expect(note).toMatch(/Do not describe your process or list what you did not do/);
    expect(note).not.toMatch(/could not finish/);
  });
  it('research stops at 80% of the deadline even with calls left', async () => {
    let t = 0;
    const create = vi.fn(async (body: { tool_choice: { type: string } }) => (body.tool_choice.type === 'none' ? msg([text('Written.')], 'end_turn') : msg([toolUse(`a${t}`, 'find_opportunities')], 'tool_use')));
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, now: () => t, deadlineMs: 1_000_000, execute: async (cs) => { t += 300_000; return cs.map((c) => ({ id: c.id, content: 'ok' })); } });
    expect(r).toMatchObject({ stop: 'deadline', text: 'Written.' });
    expect(r.calls).toBe(3);
  });
  const isReportStep = (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean } }) => body.tool_choice.type === 'auto' && body.tool_choice.disable_parallel_tool_use === true;
  it('asked for a report: a run that hits the limit still writes the report document, then the answer (tool_choice auto, never forced)', async () => {
    const create = vi.fn(async (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean }; max_tokens: number }) => {
      if (isReportStep(body)) return msg([toolUse('doc1', 'create_document', { doc_model: { title: 'Assessment' } }), toolUse('x', 'find_opportunities')], 'tool_use');
      if (body.tool_choice.type === 'none') return msg([text('Here is the decision. The report is ready.')], 'end_turn');
      return msg(many(3, `r${create.mock.calls.length}-`), 'tool_use');
    });
    const executed: string[] = [];
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, maxCalls: 6, reportTool: 'create_document', execute: async (cs) => { executed.push(...cs.map((c) => c.name)); return cs.map((c) => ({ id: c.id, content: 'ok' })); } });
    const bodies = create.mock.calls.map((c) => (c as never[])[0] as { tool_choice: { type: string; disable_parallel_tool_use?: boolean }; max_tokens: number; messages: Array<{ content: unknown }> });
    expect(bodies.slice(-2).map((b) => b.tool_choice)).toEqual([{ type: 'auto', disable_parallel_tool_use: true }, { type: 'none' }]);
    const reportStep = bodies.find(isReportStep)!;
    expect(reportStep.max_tokens).toBe(32_000);
    expect(JSON.stringify(reportStep.messages[reportStep.messages.length - 1].content)).toMatch(/Call create_document now, once, with the full report\. Call no other tool\./);
    expect(executed.filter((n) => n === 'create_document')).toHaveLength(1);
    expect(executed.at(-1)).toBe('create_document'); // the extra find_opportunities in the report step is not run
    expect(r.text).toBe('Here is the decision. The report is ready.');
  });
  it('the research model only accepts auto or none: no request ever forces a tool', async () => {
    const create = vi.fn(async (body: { tool_choice: { type: string } }) => (body.tool_choice.type === 'none' ? msg([text('A.')], 'end_turn') : msg(many(4, `q${create.mock.calls.length}-`), 'tool_use')));
    await runResearchLoop({ ...base, client: { messages: { create } } as never, maxCalls: 8, reportTool: 'create_document', execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) });
    for (const c of create.mock.calls) expect(['auto', 'none']).toContain(((c as never[])[0] as { tool_choice: { type: string } }).tool_choice.type);
  });
  it('a report step that does not call the report tool degrades to the answer, never an error', async () => {
    const create = vi.fn(async (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean } }) => {
      if (isReportStep(body)) return msg([toolUse('w', 'search_web', { query: 'x' })], 'tool_use');
      if (body.tool_choice.type === 'none') return msg([text('The decision, without a document.')], 'end_turn');
      return msg(many(2, `p${create.mock.calls.length}-`), 'tool_use');
    });
    const executed: string[] = [];
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, maxCalls: 2, reportTool: 'create_document', execute: async (cs) => { executed.push(...cs.map((c) => c.name)); return cs.map((c) => ({ id: c.id, content: 'ok' })); } });
    expect(executed).not.toContain('search_web');
    expect(r.text).toBe('The decision, without a document.');
  });
  it('a report already written before the limit is not forced again', async () => {
    let step = 0;
    const create = vi.fn(async (body: { tool_choice: { type: string } }) => {
      if (body.tool_choice.type === 'none') return msg([text('Done.')], 'end_turn');
      step++;
      return step === 1 ? msg([toolUse('d', 'create_document')], 'tool_use') : msg(many(3, `z${step}-`), 'tool_use');
    });
    await runResearchLoop({ ...base, client: { messages: { create } } as never, maxCalls: 4, reportTool: 'create_document', execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) });
    expect(create.mock.calls.some((c) => ((c as never[])[0] as { tool_choice: { disable_parallel_tool_use?: boolean } }).tool_choice.disable_parallel_tool_use === true)).toBe(false);
  });
});

describe('a cut-off answer rewrite with a report tool set (Reviewer B on #3605)', () => {
  it('rewrites with tools off and no report prompt: no create_document step, 3 calls in all', async () => {
    const create = vi.fn(async (body: { tool_choice: { type: string } }) => {
      const n = create.mock.calls.length;
      if (n === 1) return msg([toolUse('a', 'find_opportunities')], 'tool_use');
      if (n === 2) return msg([text('Move 1: half of the ans')], 'max_tokens');
      return body.tool_choice.type === 'none' ? msg([text('The whole answer.')], 'end_turn') : msg([toolUse('doc', 'create_document', { doc_model: {} })], 'tool_use');
    });
    const executed: string[] = [];
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, reportTool: 'create_document', execute: async (cs) => { executed.push(...cs.map((c) => c.name)); return cs.map((c) => ({ id: c.id, content: 'ok' })); } });
    expect(create).toHaveBeenCalledTimes(3);
    const bodies = create.mock.calls.map((c) => (c as never[])[0] as { max_tokens: number; tool_choice: { type: string; disable_parallel_tool_use?: boolean }; messages: unknown[] });
    expect(bodies[2].tool_choice).toEqual({ type: 'none' });
    expect(bodies[2].max_tokens).toBe(32_000);
    const sent = JSON.stringify(bodies[2].messages);
    expect(sent).toMatch(/cut off at the length limit/);
    expect(sent).not.toMatch(/create_document/);
    expect(sent).not.toMatch(/Call create_document now/);
    expect(executed).toEqual(['find_opportunities']);
    expect(r).toMatchObject({ text: 'The whole answer.', stop: 'cut_off', calls: 1, steps: 3 });
    expect(r.truncated).toBeUndefined();
  });
});

describe('report requests', () => {
  it('a full assessment or report on a company is a report request; a question is not', () => {
    expect(wantsReport('Full company assessment and report for Ridgeline Digital')).toBe(true);
    expect(wantsReport('Create a capability statement for us')).toBe(true);
    expect(wantsReport('What janitorial bids are open in Florida?')).toBe(false);
  });
});

describe('decision, not findings (Eric, 2026-11-25)', () => {
  it('plan before calling; read before recommending; decision-first report; no process talk; gaps only as risks', () => {
    expect(RESEARCH_INSTRUCTIONS).toMatch(/0\. PLAN BEFORE CALLING/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/Never recommend or cite an item you have not opened/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/REPORT = A DECISION, NOT FINDINGS/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/the 3 ranked moves/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/No process talk/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/under Risks, at most 3/);
    expect(RESEARCH_INSTRUCTIONS).not.toMatch(/what you could not finish/);
  });
  it('AbilityOne is a mandatory source a set-aside does not override; agencies are named from the award record', () => {
    expect(RESEARCH_INSTRUCTIONS).toMatch(/a small-business set-aside does not override that/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/awarding agency and funding agency fields, never from an office code or a city/);
  });
});

describe('the writing budget is exact (acceptance: 25 and 28 calls)', () => {
  it('a 6-call step at 22 calls runs only 2; the other 4 get "Not run"; the total is 24', async () => {
    let step = 0;
    const create = vi.fn(async (body: { tool_choice: { type: string } }) => {
      if (body.tool_choice.type === 'none') return msg([text('Done.')], 'end_turn');
      step++;
      const n = step <= 11 ? 2 : 6; // 11 steps x 2 = 22, then one step asking for 6
      return msg(Array.from({ length: n }, (_, i) => toolUse(`s${step}-${i}`, 'find_opportunities')), 'tool_use');
    });
    const batches: number[] = [];
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, execute: async (cs) => { batches.push(cs.length); return cs.map((c) => ({ id: c.id, content: 'ok' })); } });
    expect(batches.at(-1)).toBe(2);
    expect(r.calls).toBe(24);
    const final = (create.mock.calls.at(-1) as never[])[0] as { messages: Array<{ role: string; content: Array<{ content?: string }> }> };
    const results = final.messages.filter((m) => m.role === 'user').at(-1)!.content;
    expect(results.filter((b) => String(b.content).startsWith('Not run'))).toHaveLength(4);
  });
});

describe('a named company is researched even when the saved profile is a different company', () => {
  it('the mismatch is one line in Sources & coverage, never the opening', () => {
    expect(RESEARCH_INSTRUCTIONS).toMatch(/A company named in the question is the company to research, even when it differs from the saved company profile/);
    expect(RESEARCH_INSTRUCTIONS).toMatch(/only as one line in "Sources & coverage", never at the start of the answer/);
  });
});

describe('prompt caching (766K input tokens on one answer)', () => {
  it('system prompt and tool definitions are cache breakpoints; exactly one moving breakpoint on the newest message; history is never mutated', async () => {
    const { client, create } = scripted([
      msg([toolUse('t1', 'find_opportunities')], 'tool_use'),
      msg([toolUse('t2', 'find_opportunities')], 'tool_use'),
      msg([text('Done.')], 'end_turn'),
    ]);
    const tools = [{ name: 'a', description: 'd', input_schema: { type: 'object' } }, { name: 'find_opportunities', description: 'd', input_schema: { type: 'object' } }];
    await runResearchLoop({ ...base, tools, client, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'r' })) });
    for (const call of create.mock.calls) {
      const body = (call as never[])[0] as { system: Array<{ cache_control?: unknown }>; tools: Array<{ cache_control?: unknown }>; messages: Array<{ content: unknown }> };
      expect(body.system[0].cache_control).toEqual({ type: 'ephemeral' });
      expect(body.tools.map((t) => !!t.cache_control)).toEqual([false, true]);
      const marks = JSON.stringify(body.messages).match(/"cache_control"/g) ?? [];
      expect(marks).toHaveLength(1);
      const last = body.messages[body.messages.length - 1].content as Array<{ cache_control?: unknown }>;
      expect(last[last.length - 1].cache_control).toEqual({ type: 'ephemeral' });
    }
  });
  it('cache reads and writes are counted and priced (reads 0.1x, writes 1.25x)', async () => {
    const create = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 9000, cache_creation_input_tokens: 400 } }));
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, execute: async () => [] });
    expect(r.usage).toEqual({ input: 100, output: 10, cacheRead: 9000, cacheWrite: 400 });
    expect(billedInputTokens(r.usage)).toBe(100 + 900 + 500);
  });
  it('modelled on an EFS-sized run (24 steps, 30k system+tools, ~8k new per step): billed input falls by over 75%', () => {
    const steps = 24, fixed = 30_000, perStep = 8_000;
    let before = 0, after = 0, prefix = fixed;
    for (let i = 0; i < steps; i++) {
      const prompt = prefix + (i === 0 ? 0 : perStep);
      before += prompt;
      after += i === 0 ? fixed * 1.25 : prefix * 0.1 + perStep * 1.25;
      prefix = prompt;
    }
    expect(after / before).toBeLessThan(0.25);
  });
});

describe('a failed research turn keeps its cost and its cause', () => {
  const creditError = () => Object.assign(new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}'), {
    status: 400, error: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } },
  });
  it('the thrown error carries the usage, steps and calls accrued before it', async () => {
    let n = 0;
    const create = vi.fn(async () => {
      if (++n === 1) return { content: [toolUse('t1', 'find_opportunities')], stop_reason: 'tool_use', usage: { input_tokens: 500, output_tokens: 40, cache_read_input_tokens: 2000, cache_creation_input_tokens: 100 } };
      throw creditError();
    });
    const err = await runResearchLoop({ ...base, client: { messages: { create } } as never, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) }).catch((e) => e);
    const d = describeResearchError(err);
    expect(d.class).toBe('credit_balance_too_low');
    expect(d.status).toBe(400);
    expect(d.message).toMatch(/credit balance is too low/);
    expect(d.progress).toEqual({ usage: { input: 500, output: 40, cacheRead: 2000, cacheWrite: 100 }, requests: [{ input: 500, output: 40, cacheRead: 2000, cacheWrite: 100 }], steps: 1, calls: 1 });
  });
  it('credit exhaustion is provider_quota (runners stop on it); an outage or a bug is provider_error', () => {
    expect(researchFailureReason({ class: 'credit_balance_too_low', status: 400 })).toBe('provider_quota');
    expect(researchFailureReason({ class: 'billing_error', status: 400 })).toBe('provider_quota');
    expect(researchFailureReason({ class: 'Error', status: 402 })).toBe('provider_quota');
    expect(researchFailureReason({ class: 'overloaded_error', status: 529 })).toBe('provider_error');
    expect(researchFailureReason({ class: 'TypeError', status: null })).toBe('provider_error');
  });
  it('other provider errors keep their own type; a plain error its name', () => {
    expect(describeResearchError(Object.assign(new Error('529 overloaded'), { status: 529, error: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }))).toMatchObject({ class: 'overloaded_error', status: 529, message: 'Overloaded' });
    expect(describeResearchError(new TypeError('boom'))).toMatchObject({ class: 'TypeError', status: null, message: 'boom', progress: null });
  });
});

describe('the cached prefix is stable (any byte change invalidates it)', () => {
  it('the fixed system prompt is cached; today and the profile come after the breakpoint; the prefix is byte-identical every step', async () => {
    const { client, create } = scripted([msg([toolUse('t1', 'find_opportunities')], 'tool_use'), msg([text('Done.')], 'end_turn')]);
    await runResearchLoop({ ...base, system: RESEARCH_SYSTEM_STATIC, systemDynamic: researchSystemDynamic({ today: '2026-11-25', profileBlock: 'Company: Ridgeline Digital' }), client, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'r' })) });
    const bodies = create.mock.calls.map((c) => (c as never[])[0] as { system: Array<{ text: string; cache_control?: unknown }>; tools: unknown[] });
    for (const b of bodies) {
      expect(b.system[0]).toMatchObject({ text: RESEARCH_SYSTEM_STATIC, cache_control: { type: 'ephemeral' } });
      expect(b.system[1].cache_control).toBeUndefined();
      expect(b.system[1].text).toContain('Today is 2026-11-25.');
    }
    expect(JSON.stringify([bodies[0].tools, bodies[0].system[0]])).toBe(JSON.stringify([bodies[1].tools, bodies[1].system[0]]));
    expect(RESEARCH_SYSTEM_STATIC).not.toMatch(/Today is|SAVED COMPANY PROFILE/);
  });
});

describe('a throw after a billed step carries what the turn cost (Gemini on #3613 at ab9c88ce3)', () => {
  it('a tool executor that throws after the first priced step: the error carries that step\'s usage', async () => {
    const s = scripted([msg([toolUse('t1', 'find_opportunities')], 'tool_use'), msg([text('done')], 'end_turn')]);
    const err = await runResearchLoop({ ...base, client: s.client, execute: async () => { throw new Error('executor crashed'); } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(describeResearchError(err).progress).toMatchObject({ usage: { input: 10, output: 5 }, steps: 1, requests: [{ input: 10, output: 5 }] });
  });

  it('a harness check that throws after a priced answer step: the error carries that step\'s usage', async () => {
    const s = scripted([msg([text('The answer.')], 'end_turn')]);
    const harness = { onAnswer: () => { throw new Error('harness crashed'); } } as never;
    const err = await runResearchLoop({ ...base, client: s.client, harness, execute: async () => [] }).catch((e) => e);
    expect(describeResearchError(err).progress).toMatchObject({ usage: { input: 10, output: 5 }, steps: 1 });
  });

  it('control: a provider refusal on the first step still carries an empty, complete request list (nothing billed)', async () => {
    const create = vi.fn(async () => { throw Object.assign(new Error('529 overloaded'), { status: 529 }); });
    const err = await runResearchLoop({ ...base, client: { messages: { create } } as never, execute: async () => [] }).catch((e) => e);
    expect(describeResearchError(err).progress).toMatchObject({ usage: { input: 0, output: 0 }, steps: 0, requests: [] });
  });
});

describe('apology recovery: a rejected final report call or timed-out report step still returns the report from gathered evidence (RC-MR3, RC-MR6)', () => {
  const isReportStep = (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean } }) => body.tool_choice.type === 'auto' && body.tool_choice.disable_parallel_tool_use === true;
  const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => toolUse(`${prefix}${i}`, 'find_opportunities'));

  it('RC-MR3: rejected final create_document ({ok:false}) tells the model tools are off and writes the report at 32K without raising the call ceiling', async () => {
    const create = vi.fn(async (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean }; max_tokens: number; messages: Array<{ content: unknown }> }) => {
      if (isReportStep(body)) return msg([toolUse('doc1', 'create_document', { doc_model: { title: 'Bad' } })], 'tool_use');
      if (body.tool_choice.type === 'none') return msg([text('Full Fort Bragg market report from gathered evidence.')], 'end_turn');
      return msg(many(3, `r${create.mock.calls.length}-`), 'tool_use');
    });
    const executed: string[] = [];
    const r = await runResearchLoop({
      ...base,
      client: { messages: { create } } as never,
      maxCalls: 6,
      reportTool: 'create_document',
      execute: async (cs) => {
        executed.push(...cs.map((c) => c.name));
        return cs.map((c) => ({
          id: c.id,
          content: c.name === 'create_document'
            ? JSON.stringify({ ok: false, error: 'invalid_document', issues: ['sections[1].blocks[0]: origin applies only to an assumption'] })
            : 'award data',
        }));
      },
    });
    expect(RESEARCH_SYNTHESIS_AT_CALLS).toBe(24);
    expect(executed.filter((n) => n === 'create_document')).toHaveLength(1);
    const finalReq = (create.mock.calls.at(-1) as never[])[0] as { tool_choice: { type: string }; max_tokens: number; messages: Array<{ content: unknown }> };
    expect(finalReq.tool_choice).toEqual({ type: 'none' });
    expect(finalReq.max_tokens).toBe(32_000);
    expect(JSON.stringify(finalReq.messages[finalReq.messages.length - 1].content)).toMatch(/report document failed.*tools are now off/i);
    expect(r).toMatchObject({ text: 'Full Fort Bragg market report from gathered evidence.', stop: 'max_calls' });
  });

  it('RC-MR3 empty reply: if the post-rejection none-tool step still emits no text (thinking only), one recovery step writes the report; a second empty stays no_answer', async () => {
    let noneCalls = 0;
    const create = vi.fn(async (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean }; max_tokens: number }) => {
      if (isReportStep(body)) return msg([toolUse('doc1', 'create_document', { doc_model: {} })], 'tool_use');
      if (body.tool_choice.type === 'none') {
        noneCalls++;
        return noneCalls === 1 ? msg([{ type: 'thinking', thinking: 'hmm' }], 'end_turn') : msg([text('Recovered Fort Bragg report.')], 'end_turn');
      }
      return msg(many(2, `q${create.mock.calls.length}-`), 'tool_use');
    });
    const r = await runResearchLoop({
      ...base,
      client: { messages: { create } } as never,
      maxCalls: 2,
      reportTool: 'create_document',
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: c.name === 'create_document' ? '{"ok":false,"error":"invalid_document"}' : 'evidence' })),
    });
    expect(noneCalls).toBe(2);
    expect(r).toMatchObject({ text: 'Recovered Fort Bragg report.', stop: 'max_calls' });

    // Bounded: if the single recovery step also emits empty text, stop cleanly as no_answer (never loop).
    const alwaysEmpty = vi.fn(async (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean } }) => {
      if (isReportStep(body)) return msg([toolUse('doc1', 'create_document', { doc_model: {} })], 'tool_use');
      if (body.tool_choice.type === 'none') return msg([{ type: 'thinking', thinking: 'empty' }], 'end_turn');
      return msg(many(2, `e${alwaysEmpty.mock.calls.length}-`), 'tool_use');
    });
    const r2 = await runResearchLoop({
      ...base,
      client: { messages: { create: alwaysEmpty } } as never,
      maxCalls: 2,
      reportTool: 'create_document',
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: c.name === 'create_document' ? '{"ok":false,"error":"invalid_document"}' : 'evidence' })),
    });
    expect(r2.stop).toBe('no_answer');
    expect(r2.text).toBe('');
    expect(alwaysEmpty).toHaveBeenCalledTimes(4); // 1 research + 1 forceReport + 1 none + 1 recovery
  });

  it('RC-MR6: when the forced report step times out with deadline remaining, tools turn off and the report is written directly from gathered evidence', async () => {
    let t = 0;
    const create = vi.fn(async (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean }; max_tokens: number }) => {
      if (isReportStep(body)) {
        t += 240_000;
        throw new Error('Request timed out');
      }
      if (body.tool_choice.type === 'none') return msg([text('Full PPE market report written directly in chat.')], 'end_turn');
      t += 30_000;
      return msg(many(3, `p${create.mock.calls.length}-`), 'tool_use');
    });
    const r = await runResearchLoop({
      ...base,
      client: { messages: { create } } as never,
      maxCalls: 6,
      reportTool: 'create_document',
      now: () => t,
      deadlineMs: 720_000,
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ppe data' })),
    });
    expect(r).toMatchObject({ text: 'Full PPE market report written directly in chat.', stop: 'max_calls', calls: 6 });
    expect(r.requests).toContain(null); // timed-out call stays marked unpriced (unknown is never zero)
    const finalReq = (create.mock.calls.at(-1) as never[])[0] as { tool_choice: { type: string }; max_tokens: number; messages: Array<{ content: unknown }> };
    expect(finalReq.tool_choice).toEqual({ type: 'none' });
    expect(finalReq.max_tokens).toBe(32_000);
    expect(JSON.stringify(finalReq.messages[finalReq.messages.length - 1].content)).toMatch(/report document timed out.*tools are now off/i);
  });

  it('RC-MR6 deadline guard: when the forced report step times out with no time left, exit cleanly without another call', async () => {
    let t = 0;
    const create = vi.fn(async (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean } }) => {
      if (isReportStep(body)) {
        t += 710_000;
        throw new Error('Request timed out');
      }
      return msg(many(2, `d${create.mock.calls.length}-`), 'tool_use');
    });
    const r = await runResearchLoop({
      ...base,
      client: { messages: { create } } as never,
      maxCalls: 2,
      reportTool: 'create_document',
      now: () => t,
      deadlineMs: 720_000,
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })),
    });
    expect(r).toMatchObject({ text: '', stop: 'max_calls' });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('an early rejected create_document ({ok:false}) does not mark reportDone, so max_calls still triggers the report step', async () => {
    let step = 0;
    const create = vi.fn(async (body: { tool_choice: { type: string; disable_parallel_tool_use?: boolean } }) => {
      if (isReportStep(body)) return msg([toolUse('doc2', 'create_document', { doc_model: { title: 'Fixed' } })], 'tool_use');
      if (body.tool_choice.type === 'none') return msg([text('Report saved on retry.')], 'end_turn');
      step++;
      return step === 1 ? msg([toolUse('doc1', 'create_document', { doc_model: {} })], 'tool_use') : msg(many(3, `z${step}-`), 'tool_use');
    });
    const r = await runResearchLoop({
      ...base,
      client: { messages: { create } } as never,
      maxCalls: 4,
      reportTool: 'create_document',
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: c.id === 'doc1' ? '{"ok":false,"error":"invalid_document"}' : '{"ok":true,"saved_to":"vault"}' })),
    });
    expect(create.mock.calls.some((c) => isReportStep((c as never[])[0]))).toBe(true);
    expect(r).toMatchObject({ text: 'Report saved on retry.', stop: 'max_calls' });
  });
});

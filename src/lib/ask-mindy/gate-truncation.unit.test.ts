import { describe, it, expect, vi, beforeEach } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';

/**
 * #2970 truncation, Ask Mindy intelligence gate. The analyst and evaluator already refused a reply cut off at
 * max_tokens (they throw), but the tokens of that call were never logged: the route logs gate cost only on success.
 * The error now carries the call's usage and its llm_usage_log job, and the truncation is reported.
 */
// truncatedCall reports through reportTruncation → logToolError; the tool_errors write is what is observed here.
const reported = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/lib/tool-errors', async (orig) => ({ ...(await orig<object>()), logToolError: async (e: { requestParams?: Record<string, unknown> }) => { reported.push(e.requestParams ?? {}); return null; } }));

import { runAnalyst } from './analyst';
import { evaluateDecision } from './evaluator';
import { LlmTruncatedError } from '@/lib/llm/truncation';

const INPUT = { question: 'q', profile: null, market: { subject: 's', sizeLine: null, topAgencies: [], topCompetitors: [], forecastsLine: 'f' }, records: [], checks: [] } as never;
const cutOff = (stop: string) => ({ messages: { create: async () => ({ content: [{ type: 'text', text: '{"headline": "Pur' }], stop_reason: stop, usage: { input_tokens: 1200, output_tokens: 8000 } }) } }) as unknown as Anthropic;

beforeEach(() => { reported.length = 0; });

describe('intelligence gate: a call cut off at max_tokens', () => {
  it('analyst: throws a truncation error carrying its usage and job; reported', async () => {
    const err = await runAnalyst(INPUT, { client: cutOff('max_tokens'), model: 'claude-opus-5-5' }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmTruncatedError);
    expect(err).toMatchObject({ job: 'intelligence_gate_analyst_truncated', model: 'claude-opus-5-5', usage: { prompt_tokens: 1200, completion_tokens: 8000 } });
    expect(reported).toEqual([expect.objectContaining({ site: 'ask_mindy.analyst', handling: 'dropped', max_tokens: 8000 })]);
  });

  it('evaluator: the same', async () => {
    const decision = { headline: 'h', pursuits: [], also_consider: [], ruled_out: [], gaps: [] } as never;
    const err = await evaluateDecision({ question: 'q', evidence: 'e', decision, checks: [] }, { client: cutOff('max_tokens'), model: 'claude-sonnet-5-5' }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmTruncatedError);
    expect(err).toMatchObject({ job: 'intelligence_gate_evaluator_truncated', usage: { prompt_tokens: 1200, completion_tokens: 8000 } });
    expect(reported).toEqual([expect.objectContaining({ site: 'ask_mindy.evaluator', max_tokens: 4000 })]);
  });

  it('a refusal is unchanged: a plain error, nothing reported', async () => {
    const err = await runAnalyst(INPUT, { client: cutOff('refusal'), model: 'm' }).catch((e) => e);
    expect(err).not.toBeInstanceOf(LlmTruncatedError);
    expect(String(err.message)).toBe('analyst stopped: refusal');
    expect(reported).toEqual([]);
  });

  it('the chat route logs the usage a truncation error carries', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/app/api/app/chat/route.ts', 'utf8');
    expect(src).toMatch(/console\.error\('\[chat\] intelligence gate failed:'[\s\S]{0,400}err instanceof LlmTruncatedError[\s\S]{0,300}recordLlmUsage\(\{ userEmail: auth\.email, tool: 'chat', job: t\.job/);
  });
});

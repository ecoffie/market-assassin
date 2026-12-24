import { describe, it, expect } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { toAnthropicConversation, anthropicAnswerParams, streamAnthropicAnswer, CLAUDE_THINKING_HEADROOM } from './anthropic-answer';

describe('toAnthropicConversation', () => {
  it('leading system → system prompt; tool calls/results → text; later system notes stay in place as user text', () => {
    const out = toAnthropicConversation([
      { role: 'system', content: 'You are Mindy.' },
      { role: 'system', content: 'Profile: none.' },
      { role: 'user', content: 'Open janitorial work in Florida?' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{"q":"janitorial"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '{"ok":true,"results":[]}' },
      { role: 'system', content: 'Cite only the records above.' },
    ]);
    expect(out.system).toBe('You are Mindy.\n\nProfile: none.');
    expect(out.messages).toEqual([
      { role: 'user', content: 'Open janitorial work in Florida?' },
      { role: 'assistant', content: '[Called tool search_sam_opportunities with arguments {"q":"janitorial"}]' },
      { role: 'user', content: '[Result of tool search_sam_opportunities]\n{"ok":true,"results":[]}\n\n[Mindy instructions]\nCite only the records above.' },
    ]);
    // No tool_use / tool_result blocks: the answer call sends no tool definitions.
    expect(JSON.stringify(out.messages)).not.toMatch(/tool_use|tool_result/);
  });

  it('starts with a user turn even when history starts with the assistant', () => {
    const out = toAnthropicConversation([{ role: 'system', content: 's' }, { role: 'assistant', content: 'Hi' }, { role: 'user', content: 'Q' }]);
    expect(out.messages[0]).toEqual({ role: 'user', content: '(conversation start)' });
  });
});

describe('anthropicAnswerParams', () => {
  it('adaptive thinking, effort in output_config, thinking headroom, no temperature', () => {
    const p = anthropicAnswerParams('claude-opus-5-5', [{ role: 'system', content: 's' }, { role: 'user', content: 'q' }], { maxTokens: 2048, effort: 'high' }) as unknown as Record<string, unknown>;
    expect(p).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 2048 + CLAUDE_THINKING_HEADROOM, system: [{ type: 'text', text: 's', cache_control: { type: 'ephemeral' } }], thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, stream: true });
    expect(p).not.toHaveProperty('temperature');
  });
});

function sseBody(events: unknown[]) {
  return events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

function clientReturning(status: number, body: string) {
  const fetch = async () => new Response(body, { status, headers: { 'content-type': status === 200 ? 'text/event-stream' : 'application/json' } });
  return new Anthropic({ apiKey: 'test', fetch: fetch as unknown as typeof globalThis.fetch, maxRetries: 0 });
}

describe('streamAnthropicAnswer', () => {
  it('re-emits text deltas as OpenAI SSE, maps the stop reason, and reports the whole prompt in usage', async () => {
    const client = clientReturning(200, sseBody([
      { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Two ' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'records.' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'max_tokens', stop_sequence: null }, usage: { output_tokens: 75 } },
      { type: 'message_stop' },
    ]));
    const res = await streamAnthropicAnswer(client, anthropicAnswerParams('claude-opus-5-5', [{ role: 'user', content: 'q' }], { maxTokens: 10 }), new AbortController().signal);
    expect(res.ok).toBe(true);
    const frames = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
    expect(frames.at(-1)).toBe('[DONE]');
    const parsed = frames.slice(0, -1).map((f) => JSON.parse(f));
    expect(parsed.map((p) => p.choices?.[0]?.delta?.content).filter(Boolean).join('')).toBe('Two records.');
    expect(parsed.find((p) => p.choices?.[0]?.finish_reason)?.choices[0].finish_reason).toBe('length');
    expect(parsed.at(-1).usage).toEqual({ prompt_tokens: 150, completion_tokens: 75, total_tokens: 225, cached_input_tokens: 40, cache_write_tokens: 10 });
  });

  it('an API error before streaming is a non-OK Response, so the route falls through to the next model', async () => {
    const client = clientReturning(529, JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
    const res = await streamAnthropicAnswer(client, anthropicAnswerParams('claude-opus-5-5', [{ role: 'user', content: 'q' }], { maxTokens: 10 }), new AbortController().signal);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(529);
  });

  it('a request lost without an HTTP reply (connection drop, timeout, abort) throws, so the route logs it as possibly billed (Reviewer B on #3666 at aef8ee733)', async () => {
    const lost = new Anthropic({ apiKey: 'test', fetch: (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof globalThis.fetch, maxRetries: 0 });
    await expect(streamAnthropicAnswer(lost, anthropicAnswerParams('claude-opus-5-5', [{ role: 'user', content: 'q' }], { maxTokens: 10 }), new AbortController().signal)).rejects.toBeInstanceOf(Anthropic.APIConnectionError);
    const aborted = new AbortController(); aborted.abort();
    await expect(streamAnthropicAnswer(clientReturning(200, ''), anthropicAnswerParams('claude-opus-5-5', [{ role: 'user', content: 'q' }], { maxTokens: 10 }), aborted.signal)).rejects.toThrow();
  });
});

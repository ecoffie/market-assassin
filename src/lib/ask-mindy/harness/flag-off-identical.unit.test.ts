import { describe, it, expect, vi } from 'vitest';
import { runResearchLoop } from '../research-mode';

/**
 * Harness v2 port (Eric 2026-12-12): with ASK_MINDY_HARNESS off, research mode must be BYTE-IDENTICAL to what it was
 * before the port. This snapshot was recorded on main (before any harness code) and must never change with the flag
 * off: every request the loop sends to the model and the result it returns, for a fixed two-step research turn.
 */
type Block = Record<string, unknown>;
const msg = (content: Block[], stop: string) => ({ content, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } });

describe('research loop with the harness off', () => {
  it('sends and returns exactly what it did before the port', async () => {
    const replies = [
      msg([{ type: 'text', text: 'Checking.' }, { type: 'tool_use', id: 't1', name: 'find_opportunities', input: { query: 'janitorial' } }, { type: 'tool_use', id: 't2', name: 'search_contractors', input: { keyword: 'Ridgeline' } }], 'tool_use'),
      msg([{ type: 'text', text: 'Start with the VA janitorial recompete ($1.2M, ends 2028-09-30).' }], 'end_turn'),
    ];
    const create = vi.fn(async (..._a: unknown[]) => replies.shift()!);
    let t = 1_000_000;
    const r = await runResearchLoop({
      client: { messages: { create } } as never,
      model: 'claude-opus-5-5', system: 'SYSTEM', systemDynamic: 'DYNAMIC',
      conversation: [{ role: 'user', content: 'Where should I start in VA janitorial?' }],
      tools: [{ name: 'find_opportunities', description: 'd', input_schema: { type: 'object' } }, { name: 'search_contractors', description: 'd', input_schema: { type: 'object' } }],
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: `{"result_state":"results","tool":"${c.name}","items":[{"title":"VA janitorial"}]}` })),
      effort: 'high',
      now: () => (t += 1000),
    });
    expect(JSON.stringify(create.mock.calls.map((c) => c[0]))).toMatchSnapshot('requests');
    // `requests` (per-request usage, added for trace pricing after the port) is the only new field; everything the
    // snapshot recorded on main stays byte-identical, and the new field is pinned beside it.
    const { requests, ...rest } = r;
    expect(JSON.stringify(rest)).toMatchSnapshot('result');
    expect(requests).toEqual([{ input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }]);
  });
});

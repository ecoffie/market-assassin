/**
 * B2 (Ask Mindy reliability) — the real /api/app/chat handler with providers and tools mocked.
 *
 * Pins, through the route:
 *  - provider error text never reaches the customer (answer failure, thrown stream error);
 *  - the supported fallback (openai:gpt-4o-mini) serves the answer when the primary fails, and the
 *    retired Groq 8B backup is not called;
 *  - a missing GROQ_API_KEY no longer refuses every turn;
 *  - an oversized tool result is bounded before the answer call, with a shown-of-total report;
 *  - an open-opportunity question is not offered get_expiring_contracts, and a planner call to it is dropped;
 *  - a failed search is reported as failed, never as an empty result.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CUSTOMER_ERROR_MESSAGES } from '@/lib/chat/customer-errors';
import { longestOutputs, longestOutputLines } from '@/lib/chat/eval/longest-output';
import { CLAUDE_THINKING_HEADROOM } from '@/lib/chat/anthropic-answer';

const ME = 'pro@example.com';
const SECRET = 'context_length_exceeded req_9f2 model=gpt-4o sk-live-LEAK';

type ToolCall = { id: string; function: { name: string; arguments: string } };
const state: {
  plannerCalls: ToolCall[];
  offered: string[][];
  executed: string[][];
  executedArgs: Array<Record<string, unknown>>;
  toolContent: string;
  toolStatus: 'success' | 'failed';
  answerModels: string[];
  answerUrls: string[];
  failModels: Set<string>;
  answerThrows: boolean;
  answerMessages: Array<Array<{ role: string; content: string }>>;
  plannerModels: string[];
  extraOffered: string[];
  plannerBodies: Array<Record<string, unknown>>;
  plannerFailModels: Set<string>;
  answerText?: string;
} = {} as never;
const budget = { over: false };

vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: async (_r: unknown, email: string) => ({ authenticated: true, email }) }));
vi.mock('@/lib/access/resolve-access', () => ({ hasProAccess: async () => true }));
const profile = { block: '' };
vi.mock('@/lib/proposal/loaders', () => ({ loadBidderProfile: async () => null, loadBidderProfileResult: async () => ({ status: 'empty' as const, profile: {} }), formatProfileForPrompt: () => profile.block }));
vi.mock('@/lib/llm/usage-cost', () => ({ isUserOverBudget: async () => budget.over, recordLlmUsage: async () => {} }));
// The monthly spending ceiling (spend-ceiling.ts) reads the same month spend; mirror this file's budget state.
vi.mock('@/lib/llm/spend-ceiling', async (orig) => ({ ...(await orig<typeof import('@/lib/llm/spend-ceiling')>()), reserveSpendCeiling: vi.fn(async () => ({ state: (budget.over ? 'over' as const : 'under' as const), release: async () => {} })) }));
vi.mock('@/lib/chat/provider-events', () => ({ recordProviderEvent: async () => {} }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));
vi.mock('@/lib/chat/tier0-tools', () => ({ makeTier0Tools: () => ({ execute: async () => ({}) }), TIER0_TOOL_DEFS: [], TIER0_TOOL_NAMES: new Set() }));
vi.mock('@/lib/chat/chat-tool-executor', () => ({
  createChatToolExecutor: () => ({
    offeredToolDefs: () => ['get_expiring_contracts', 'search_sam_opportunities', ...(state.extraOffered ?? [])].map((name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } })),
    executeRound: async (calls: ToolCall[]) => {
      state.executed.push(calls.map((c) => c.function.name));
      for (const c of calls) state.executedArgs.push({ tool: c.function.name, ...JSON.parse(c.function.arguments || '{}') });
      return calls.map((c) => ({
        tool_call_id: c.id,
        content: state.toolStatus === 'failed'
          ? JSON.stringify({ ok: false, state: 'unavailable', error_category: 'tool_error', message: 'This lookup failed, so its data is unavailable. Do not treat it as an empty result.' })
          : state.toolContent,
        argsRedacted: {},
        record: { tool: c.function.name, status: state.toolStatus, execution_id: 'x' },
      }));
    },
    policyFor: () => ({ decision: 'allowed_read' }),
  }),
}));

function builder() {
  const q: Record<string, unknown> = {};
  q.select = () => q; q.eq = () => q; q.order = () => q; q.limit = () => q;
  q.update = () => ({ eq: async () => ({ error: null }) });
  q.insert = async () => ({ error: null });
  q.maybeSingle = async () => ({ data: null, error: null });
  return q;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => builder() }) }));

function sse(text: string) {
  const enc = new TextEncoder();
  return new ReadableStream({ start(c) {
    c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
    c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
    c.close();
  } });
}

beforeEach(() => {
  state.answerText = undefined;
  Object.assign(state, {
    plannerCalls: [], offered: [], executed: [], executedArgs: [], toolContent: '{"ok":true,"results":[]}', toolStatus: 'success',
    answerModels: [], answerUrls: [], failModels: new Set(), answerThrows: false, answerMessages: [], plannerModels: [], plannerBodies: [], plannerFailModels: new Set(), extraOffered: [],
  });
  profile.block = '';
  budget.over = false;
  vi.stubEnv('OPENAI_API_KEY', 'ok');
  vi.stubEnv('GROQ_API_KEY', 'gk');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'srk');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
    const b = JSON.parse(init.body);
    if (!b.stream) {
      state.plannerModels.push(b.model);
      state.plannerBodies.push(b);
      if (state.plannerFailModels.has(b.model)) return new Response(`{"error":{"message":"${SECRET}"}}`, { status: 503 });
      state.offered.push((b.tools ?? []).map((t: { function?: { name?: string } }) => String(t.function?.name)));
      return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: state.plannerCalls.length ? state.plannerCalls : undefined } }] }), { status: 200 });
    }
    state.answerModels.push(b.model); state.answerUrls.push(url); state.answerMessages.push(b.messages);
    if (state.failModels.has(b.model)) return new Response(`{"error":{"message":"${SECRET}"}}`, { status: 500 });
    if (state.answerThrows) {
      return new Response(new ReadableStream({ start(c) { c.error(new Error(SECRET)); } }), { status: 200 });
    }
    return new Response(sse(state.answerText ?? 'Review the records above.'), { status: 200 });
  }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function ask(message: string) {
  vi.resetModules();
  const { POST } = await import('./route');
  const res = await POST(new Request('https://getmindy.ai/api/app/chat', { method: 'POST', body: JSON.stringify({ email: ME, message }) }) as never);
  const raw = await res.text();
  const events = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  return { status: res.status, raw, events };
}

describe('B2: customer-safe errors', () => {
  it('every answer model failing shows the fixed message and no provider text', async () => {
    state.failModels = new Set(['gpt-6-luna']);
    const { raw, events } = await ask('How do I write a capability statement?');
    const err = events.find((e) => e.type === 'error');
    expect(err?.message).toBe(CUSTOMER_ERROR_MESSAGES.find((m) => m.startsWith("Mindy couldn't answer")));
    expect(raw).not.toMatch(/context_length|req_9f2|sk-live|AI 500|gpt-4o|gpt-6/);
  });

  it('an exception while streaming shows the fixed message and not the exception text', async () => {
    state.answerThrows = true;
    const { raw, events } = await ask('How do I write a capability statement?');
    expect(events.find((e) => e.type === 'error')?.code).toBe('stream_failed');
    expect(raw).not.toMatch(/context_length|req_9f2|sk-live/);
  });
});

describe('B2: supported fallback model', () => {
  it('primary failure falls back to openai:gpt-6-luna; the retired Groq 8B backup is never called', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra'); state.failModels = new Set(['gpt-6.1-terra']);
    const { events } = await ask('How do I write a capability statement?');
    expect(state.answerModels).toEqual(['gpt-6.1-terra', 'gpt-6-luna']);
    expect(state.answerUrls.every((u) => u.startsWith('https://api.openai.com/'))).toBe(true);
    expect(events.some((e) => e.type === 'token' && /Review the records/.test(e.content))).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
  });

  it('a missing GROQ_API_KEY no longer refuses the turn', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    const { status, events } = await ask('How do I write a capability statement?');
    expect(status).toBe(200);
    expect(events.some((e) => e.type === 'token')).toBe(true);
  });
});

describe('B2: tool selection and bounded results', () => {
  const OPP_Q = 'What janitorial opportunities are open in Florida right now?';

  it('an open-opportunity question is not offered get_expiring_contracts; a planner call to it is dropped', async () => {
    state.plannerCalls = [
      { id: 'c1', function: { name: 'get_expiring_contracts', arguments: '{"naics":"561720"}' } },
      { id: 'c2', function: { name: 'search_sam_opportunities', arguments: '{"query":"janitorial","state":"FL"}' } },
    ];
    await ask(OPP_Q);
    expect(state.offered[0]).toEqual(['search_sam_opportunities']);
    expect(state.executed).toEqual([['search_sam_opportunities']]);
  });

  it('a recompete question keeps get_expiring_contracts', async () => {
    await ask('Which janitorial contracts in Florida are expiring or up for recompete?');
    expect(state.offered[0]).toContain('get_expiring_contracts');
  });

  it('an oversized tool result is bounded before the answer call and reports shown-of-total', async () => {
    const results = Array.from({ length: 400 }, (_, i) => ({
      notice_id: `N${i}`, title: `Janitorial services ${i}`, description: 'x'.repeat(3000),
    }));
    state.toolContent = JSON.stringify({ ok: true, results, _meta: { grounded: true, source: 'sam_opportunities' } });
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{"query":"janitorial"}' } }];
    await ask(OPP_Q);
    const toolMsg = state.answerMessages[0].find((m) => m.role === 'tool')!;
    expect(state.toolContent.length).toBeGreaterThan(1_000_000);
    expect(toolMsg.content.length).toBeLessThanOrEqual(120_000);
    const parsed = JSON.parse(toolMsg.content);
    expect(parsed._meta).toEqual({ grounded: true, source: 'sam_opportunities' });
    expect(parsed._truncation.lists).toEqual([{ path: 'results', shown: parsed.results.length, total: 400 }]);
    expect(parsed.results[0].notice_id).toBe('N0');
  });

  it('a failed search is reported as a failed lookup, never as an empty result', async () => {
    state.toolStatus = 'failed';
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{"query":"janitorial"}' } }];
    const { events } = await ask(OPP_Q);
    expect(events.some((e) => e.type === 'notice' && e.code === 'lookup_failed')).toBe(true);
    const toolMsg = state.answerMessages[0].find((m) => m.role === 'tool')!;
    expect(toolMsg.content).toMatch(/Do not treat it as an empty result/);
  });
});

describe('B2: whole-request token budget', () => {
  it('an over-budget request is never sent to any model; the customer gets the fixed too-large message', async () => {
    profile.block = 'p'.repeat(400_000); // ~133K estimated tokens of instructions: over the 100K policy cap
    const { events, raw } = await ask('How do I write a capability statement?');
    expect(state.answerModels).toEqual([]); // no answer call was made
    expect(state.offered).toEqual([]);      // no planner call was made either
    expect(events.find((e) => e.type === 'error')?.code).toBe('request_too_large');
    expect(raw).not.toMatch(/est \d+|budget \d+|tokens/);
  });

  it('a large but fittable request is sent within budget', async () => {
    const results = Array.from({ length: 2000 }, (_, i) => ({ notice_id: `N${i}`, title: `T${i}`, description: 'x'.repeat(1500) }));
    state.toolContent = JSON.stringify({ ok: true, results });
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{"query":"janitorial"}' } }];
    await ask('What janitorial opportunities are open in Florida right now?');
    expect(state.answerModels).toEqual(['gpt-6-luna']);
    expect(JSON.stringify(state.answerMessages[0]).length / 3).toBeLessThan(100_000);
  });

  it('a GPT-6 primary is called with reasoning_effort none and max_completion_tokens', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra');
    const bodies: Array<Record<string, unknown>> = [];
    const orig = globalThis.fetch as unknown as (u: string, i: { body: string }) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return orig(u, init); }));
    await ask('How do I write a capability statement?');
    for (const b of bodies.filter((x) => x.model === 'gpt-6.1-terra')) {
      expect(b).toMatchObject({ reasoning_effort: 'none' });
      expect(b).not.toHaveProperty('temperature');
      expect(b).not.toHaveProperty('max_tokens');
    }
    expect(bodies.some((b) => b.model === 'gpt-6.1-terra')).toBe(true);
  });

  it('CHAT_ANSWER_REASONING_EFFORT sets the answer step\'s effort on a reasoning model; the planner stays at none', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra');
    vi.stubEnv('CHAT_ANSWER_REASONING_EFFORT', 'low');
    const bodies: Array<Record<string, unknown>> = [];
    const orig = globalThis.fetch as unknown as (u: string, i: { body: string }) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return orig(u, init); }));
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{}' } }];
    await ask('What janitorial opportunities are open in Florida right now?');
    const terra = bodies.filter((b) => b.model === 'gpt-6.1-terra');
    const answer = terra.filter((b) => b.stream === true);
    const planner = terra.filter((b) => b.stream !== true);
    expect(answer.length).toBeGreaterThan(0);
    expect(planner.length).toBeGreaterThan(0);
    for (const b of answer) expect(b).toMatchObject({ reasoning_effort: 'low' });
    for (const b of planner) expect(b).toMatchObject({ reasoning_effort: 'none' });
  });

  it('an unrecognised CHAT_ANSWER_REASONING_EFFORT is ignored (answer stays at none)', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra');
    vi.stubEnv('CHAT_ANSWER_REASONING_EFFORT', 'turbo');
    const bodies: Array<Record<string, unknown>> = [];
    const orig = globalThis.fetch as unknown as (u: string, i: { body: string }) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return orig(u, init); }));
    await ask('How do I write a capability statement?');
    const answer = bodies.filter((b) => b.model === 'gpt-6.1-terra' && b.stream === true);
    expect(answer.length).toBeGreaterThan(0);
    for (const b of answer) expect(b).toMatchObject({ reasoning_effort: 'none' });
  });

  it('Ask Mindy honours CHAT_OPENAI_MODEL (step-2 env): plans and answers on terra, luna answers on failure; PROPOSAL_CHAT_OPENAI_MODEL has no effect', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra'); vi.stubEnv('CHAT_ANSWER_FALLBACKS', 'openai:gpt-6-luna');
    vi.stubEnv('PROPOSAL_CHAT_OPENAI_MODEL', 'gpt-4o-mini');
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{}' } }];
    await ask('What janitorial opportunities are open in Florida right now?');
    expect(state.plannerModels).toEqual(['gpt-6.1-terra']);
    expect(state.answerModels).toEqual(['gpt-6.1-terra']);
    state.answerModels = []; state.plannerModels = [];
    state.failModels = new Set(['gpt-6.1-terra']);
    await ask('What janitorial opportunities are open in Florida right now?');
    expect(state.answerModels).toEqual(['gpt-6.1-terra', 'gpt-6-luna']);
  });
});

describe('B2: over-budget users, default (no silent downgrade since 2026-11-25)', () => {
  it('an over-budget user plans and answers on the configured model, not gpt-4o-mini', async () => {
    budget.over = true;
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra');
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{}' } }];
    await ask('What janitorial opportunities are open in Florida right now?');
    expect(state.plannerModels).toEqual(['gpt-6.1-terra']);
    expect(state.answerModels).toEqual(['gpt-6.1-terra']);
  });
});

describe('B2: over-budget users with the downgrade lever ON (CHAT_BUDGET_DOWNGRADE=true)', () => {
  beforeEach(() => { vi.stubEnv('CHAT_BUDGET_DOWNGRADE', 'true'); });
  it('with the proposed release env, an over-budget user plans and answers on gpt-6-luna (the downgrade default); a configured fallback still answers', async () => {
    budget.over = true;
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra'); vi.stubEnv('CHAT_ANSWER_FALLBACKS', 'openai:gpt-6.1-terra');
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{}' } }];
    await ask('What janitorial opportunities are open in Florida right now?');
    expect(state.plannerModels).toEqual(['gpt-6-luna']);
    expect(state.answerModels).toEqual(['gpt-6-luna']);
    state.answerModels = []; state.plannerModels = [];
    state.failModels = new Set(['gpt-6-luna']);
    await ask('What janitorial opportunities are open in Florida right now?');
    expect(state.answerModels).toEqual(['gpt-6-luna', 'gpt-6.1-terra']);
  });

  it('Incident A guard: an over-budget user with a huge tool result never sends the downgrade model more than its 128K window', async () => {
    budget.over = true;
    const results = Array.from({ length: 3000 }, (_, i) => ({ notice_id: `N${i}`, title: `T${i}`, description: 'x'.repeat(1500) }));
    state.toolContent = JSON.stringify({ ok: true, results }); // ~4.6M chars, far past 128K tokens
    state.plannerCalls = [{ id: 'c1', function: { name: 'get_expiring_contracts', arguments: '{}' } }];
    await ask('Which janitorial contracts are expiring in the next 24 months?');
    expect(state.answerModels[0]).toBe('gpt-6-luna');
    for (const msgs of state.answerMessages) {
      // 3 chars/token is the guard's conservative estimate; real tokenization is ≥ 3.5 chars/token for this text.
      expect(JSON.stringify(msgs).length / 3).toBeLessThan(100_000);
    }
    // The Incident A shape: a fixed part the per-result bound cannot shrink pushes the whole request past
    // the window. The whole-request guard must refuse to send it (not let gpt-4o-mini 400 on it).
    state.answerModels = [];
    profile.block = 'p'.repeat(330_000); // ≈110K estimated tokens on its own
    const { events } = await ask('Which janitorial contracts are expiring in the next 24 months?');
    expect(state.answerModels).toEqual([]);
    expect(events.find((e) => e.type === 'error')?.code).toBe('request_too_large');
  });

  it('the preview-only over-budget-terra config reproduces that path on a traced preview, and is ignored on production', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{}' } }];
    const mk = () => new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'over-budget-terra' }, body: JSON.stringify({ email: ME, message: 'What janitorial opportunities are open in Florida right now?' }) });
    vi.resetModules();
    await (await (await import('./route')).POST(mk() as never)).text();
    expect(state.plannerModels).toEqual(['gpt-6-luna']);
    expect(state.answerModels).toEqual(['gpt-6-luna']);
    state.plannerModels = []; state.answerModels = [];
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.resetModules();
    await (await (await import('./route')).POST(mk() as never)).text();
    expect(state.plannerModels).toEqual(['gpt-6-luna']); // header ignored: real (not over-budget) default
  });
});

describe('B2: staging usage trace', () => {
  it('trace_usage is emitted on preview with the flag, and never on production even with the flag', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true');
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect((await ask('How do I write a capability statement?')).events.some((e) => e.type === 'trace_usage')).toBe(true);
    vi.stubEnv('VERCEL_ENV', 'production');
    expect((await ask('How do I write a capability statement?')).events.some((e) => e.type === 'trace_usage')).toBe(false);
  });

  it('#3331: trace_usage lists each planner call with the output ceiling it sent, and the answer step its ceiling', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true');
    vi.stubEnv('VERCEL_ENV', 'preview');
    const tu = (await ask('How do I write a capability statement?')).events.find((e) => e.type === 'trace_usage') as unknown as {
      planner: { model: string; calls: Array<{ model: string; completion_tokens: number | null; max_tokens: number; finish_reason: string | null }> };
      answer: { max_tokens: number };
    };
    // One call per planner round that returned output; this mock reports no usage, so its size is unknown (null), never 0.
    expect(tu.planner.calls.length).toBeGreaterThan(0);
    for (const c of tu.planner.calls) {
      expect(c).toMatchObject({ model: tu.planner.model, completion_tokens: null, finish_reason: null });
      expect([1024, 4096, 8192]).toContain(c.max_tokens);
    }
    expect(tu.answer.max_tokens).toBe(2048);
  });
});

describe('Benchmark: preview-only Claude answer arm', () => {
  function anthropicSse(text: string) {
    const ev = (e: Record<string, unknown>) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
    return [
      ev({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 900, output_tokens: 1, cache_read_input_tokens: 100 } } }),
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
      ev({ type: 'content_block_stop', index: 0 }),
      ev({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } }),
      ev({ type: 'message_stop' }),
    ].join('');
  }
  const anthropicBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
  const claude = { plannerCutOff: false, answerFails: false, plannerCache: false };
  beforeEach(() => {
    anthropicBodies.length = 0;
    Object.assign(claude, { plannerCutOff: false, answerFails: false, plannerCache: false });
    vi.stubEnv('ANTHROPIC_API_KEY', 'ak');
    const orig = globalThis.fetch as unknown as (u: string, i: { body: string }) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string | URL, init: { body: string }) => {
      const url = String(u);
      if (!url.includes('api.anthropic.com')) return orig(url, init);
      const body = JSON.parse(init.body);
      anthropicBodies.push({ url, body });
      if (body.stream && claude.answerFails) return new Response('{"error":{"type":"overloaded_error"}}', { status: 529 });
      if (body.stream) return new Response(anthropicSse('Claude answered from the records.'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      // A planner reply cut off at max_tokens inside a tool call (#2970): a failed attempt whose output was still billed.
      if (claude.plannerCutOff) return new Response(JSON.stringify({ id: 'p', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'tool_use', id: 'tu1', name: 'search_sam_opportunities', input: {} }], stop_reason: 'max_tokens', usage: { input_tokens: 10, output_tokens: body.max_tokens } }), { status: 200 });
      const usage = claude.plannerCache ? { input_tokens: 10, cache_creation_input_tokens: 500, cache_read_input_tokens: 2000, output_tokens: 5 } : { input_tokens: 10, output_tokens: 5 };
      return new Response(JSON.stringify({ id: 'p', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'No tools needed.' }], stop_reason: 'end_turn', usage }), { status: 200 });
    }));
  });

  const LIMIT_NOTICE = /limit for in-depth answers|couldn't check this month's usage/;
  const askClaudeArm = async (arm: string) => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': arm }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
    const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))) as Array<{ type?: string; content?: string; text?: string }>;
    return { events, text: events.map((e) => e.content ?? e.text ?? '').join(''), claudeAnswers: anthropicBodies.filter((b) => b.body.stream).map((b) => b.body) };
  };

  it('a Claude arm (opus-5.6-low) with the month past the limit answers on the cheaper model, not Claude (Codex on #3613 at 984690465)', async () => {
    budget.over = true;
    const r = await askClaudeArm('opus-5.6-low');
    expect(r.claudeAnswers).toHaveLength(0);
    expect(anthropicBodies).toHaveLength(0);
    expect(state.answerModels.length).toBeGreaterThan(0);
    expect(r.text).toMatch(LIMIT_NOTICE);
  });

  it('control: the same Claude arm under the limit still answers on its own Claude model, with no limit notice', async () => {
    budget.over = false;
    const r = await askClaudeArm('opus-5.6-low');
    expect(r.claudeAnswers[0]).toMatchObject({ model: 'claude-opus-5-6' });
    expect(r.text).not.toMatch(LIMIT_NOTICE);
  });

  it('a Claude arm with no Anthropic key says why in the preview trace, and production never sees the notice (#3483 review)', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.resetModules();
    const send = async () => {
      const { POST } = await import('./route');
      const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'haiku-5.5-medium' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
      return (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    };
    const notices = (await send()).filter((e) => e.type === 'trace_usage').flatMap((e) => e.notices ?? []);
    expect(notices).toContain('staging_arm_dropped:planner:anthropic:no_api_key');
    expect(notices).toContain('staging_arm_dropped:answer:anthropic:no_api_key');
    expect(anthropicBodies).toHaveLength(0);
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.resetModules();
    const prod = await send();
    expect(prod.some((e) => e.type === 'trace_usage')).toBe(false);
    expect(JSON.stringify(prod)).not.toContain('staging_arm_dropped');
  });

  it('opus-5.5-high on a traced preview: Claude plans and answers at high effort, the answer streams, usage is costed', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'opus-5.5-high' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
    const raw = await res.text();
    const events = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    const planner = anthropicBodies.filter((b) => !b.body.stream);
    const answer = anthropicBodies.filter((b) => b.body.stream);
    expect(planner.length).toBeGreaterThan(0);
    for (const p of planner) {
      expect(p.body).toMatchObject({ model: 'claude-opus-5-5', output_config: { effort: 'high' }, tool_choice: { type: 'auto' } });
      expect(p.body).not.toHaveProperty('temperature');
    }
    expect(answer).toHaveLength(1);
    expect(answer[0].body).toMatchObject({ model: 'claude-opus-5-5', thinking: { type: 'adaptive' }, output_config: { effort: 'high' } });
    expect(answer[0].body).not.toHaveProperty('temperature');
    expect(state.answerModels).toEqual([]); // no OpenAI/Groq answer call
    expect(events.filter((e) => e.type === 'token').map((e) => e.content).join('')).toContain('Claude answered from the records.');
    const usage = events.find((e) => e.type === 'trace_usage');
    expect(usage.answer).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', fallback: false, finish_reason: 'stop', usage: { prompt_tokens: 1000, completion_tokens: 42, cached_input_tokens: 100 } });
    // #3331: the ceiling each call SENT (thinking headroom included), and each planner call's own output.
    expect(usage.answer.max_tokens).toBe(answer[0].body.max_tokens);
    expect(usage.planner.calls).toEqual(planner.map((p) => ({ model: 'claude-opus-5-5', completion_tokens: 5, max_tokens: p.body.max_tokens, finish_reason: 'end_turn' })));
  });

  // Eric 2026-12-22: standard chat moves off gpt-4o to Opus. Before this, production could plan on Claude but always
  // answered on OpenAI; CHAT_CLAUDE_ANSWER makes the Claude planner's model write the answer too.
  const askProd = async (message = 'How do I write a capability statement?') => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true');
    vi.stubEnv('CHAT_CLAUDE_MODEL', 'claude-opus-5-5');
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', body: JSON.stringify({ email: ME, message }) }) as never);
    return (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  };

  it('a cached Claude planner call keeps its cache reads and writes in the traced usage (whole prompt, not input_tokens alone)', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    claude.plannerCache = true;
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'opus-5.6-low' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
    const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    const calls = anthropicBodies.filter((b) => !b.body.stream).length;
    expect(calls).toBeGreaterThan(0);
    const tu = events.find((e) => e.type === 'trace_usage');
    expect(tu.planner.usage).toMatchObject({ prompt_tokens: 2510 * calls, completion_tokens: 5 * calls, cached_input_tokens: 2000 * calls, cache_write_tokens: 500 * calls });
  });

  it('an arm that pins its OpenAI model (terra-low) stays on OpenAI (planner and answer) when the preview turns Claude and CHAT_CLAUDE_ANSWER on', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true'); vi.stubEnv('CHAT_CLAUDE_MODEL', 'claude-opus-5-5'); vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true');
    vi.resetModules();
    const { POST } = await import('./route');
    await (await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'terra-low' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never)).text();
    // Neither its answer nor its planner runs on Claude.
    expect(anthropicBodies).toHaveLength(0);
    expect(state.answerModels).toEqual(['gpt-6.1-terra']);
  });

  it('the baseline arms (current, current-fixed-tools) answer as production would: on Claude when CHAT_CLAUDE_ANSWER is on, else on the OpenAI model', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true'); vi.stubEnv('CHAT_CLAUDE_MODEL', 'claude-opus-5-5'); vi.stubEnv('CHAT_CLAUDE_EFFORT', 'low');
    const askArm = async (arm: string) => {
      anthropicBodies.length = 0; state.answerModels = [];
      vi.resetModules();
      const { POST } = await import('./route');
      await (await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': arm }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never)).text();
      return { claudeAnswers: anthropicBodies.filter((b) => b.body.stream).map((b) => b.body), openaiAnswers: [...state.answerModels] };
    };
    vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true');
    for (const arm of ['current', 'current-fixed-tools']) {
      const r = await askArm(arm);
      expect(r.claudeAnswers).toHaveLength(1);
      expect(r.claudeAnswers[0]).toMatchObject({ model: 'claude-opus-5-5', output_config: { effort: 'low' } });
      expect(r.openaiAnswers).toEqual([]);
    }
    vi.stubEnv('CHAT_CLAUDE_ANSWER', 'false');
    const off = await askArm('current');
    expect(off.claudeAnswers).toHaveLength(0);
    expect(off.openaiAnswers).toEqual(['gpt-6-luna']);
    // An arm that names its own answer model keeps it, whatever production would do.
    vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true');
    const opus = await askArm('opus-5.5-high');
    expect(opus.claudeAnswers[0]).toMatchObject({ model: 'claude-opus-5-5', output_config: { effort: 'high' } });
  });

  it('production with CHAT_CLAUDE_ANSWER: Opus plans and answers, both cache the prompt, the planner gets thinking headroom', async () => {
    vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true');
    const events = await askProd();
    const planner = anthropicBodies.filter((b) => !b.body.stream);
    const answer = anthropicBodies.filter((b) => b.body.stream);
    expect(planner.length).toBeGreaterThan(0);
    for (const p of planner) {
      expect(p.body).toMatchObject({ model: 'claude-opus-5-5', tool_choice: { type: 'auto' } });
      // Opus 5.5 always thinks: without headroom a planner call could stop inside a tool call.
      expect(Number(p.body.max_tokens)).toBeGreaterThan(CLAUDE_THINKING_HEADROOM);
      const sys = p.body.system as Array<{ cache_control?: unknown }>;
      expect(sys[0].cache_control).toEqual({ type: 'ephemeral' });
    }
    expect(answer).toHaveLength(1);
    expect(answer[0].body).toMatchObject({ model: 'claude-opus-5-5', thinking: { type: 'adaptive' } });
    expect((answer[0].body.system as Array<{ cache_control?: unknown }>)[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(state.answerModels).toEqual([]);
    expect(events.filter((e) => e.type === 'token').map((e) => e.content).join('')).toContain('Claude answered from the records.');
    expect(events.some((e) => e.type === 'trace_usage')).toBe(false);
  });

  it('production with CHAT_CLAUDE_ANSWER: when Opus fails to answer, the OpenAI chat model answers', async () => {
    vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true');
    claude.answerFails = true;
    const events = await askProd();
    expect(anthropicBodies.filter((b) => b.body.stream)).toHaveLength(1);
    expect(state.answerModels[0]).toBe('gpt-6-luna');
    expect(events.filter((e) => e.type === 'token').length).toBeGreaterThan(0);
  });

  it('production CHAT_CLAUDE_EFFORT=low reaches the Claude planner and answer (Opus 5.6 low, Eric 2026-12-22)', async () => {
    vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true');
    vi.stubEnv('CHAT_CLAUDE_EFFORT', 'low');
    await askProd();
    const all = anthropicBodies.map((b) => b.body);
    expect(all.length).toBeGreaterThan(1);
    for (const b of all) expect(b).toMatchObject({ output_config: { effort: 'low' } });
  });

  it('production without CHAT_CLAUDE_ANSWER keeps today\'s routing: Claude may plan, the OpenAI model answers', async () => {
    await askProd();
    expect(anthropicBodies.filter((b) => !b.body.stream).length).toBeGreaterThan(0);
    expect(anthropicBodies.filter((b) => b.body.stream)).toHaveLength(0);
    expect(state.answerModels[0]).toBe('gpt-6-luna');
  });

  it('trace_usage carries planner_attempts and planner_fallback: false when the Claude planner answered', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    const tu = (await askOpus()).find((e) => e.type === 'trace_usage') as unknown as { planner_attempts: Array<{ provider: string; model: string; ok: boolean }>; planner_fallback: boolean };
    expect(tu.planner_fallback).toBe(false);
    expect(tu.planner_attempts.length).toBeGreaterThan(0);
    expect(tu.planner_attempts.every((a) => a.ok && a.provider === 'anthropic' && a.model === 'claude-opus-5-5')).toBe(true);
  });

  it('trace_usage reports planner_fallback: true with the failed attempt when the OpenAI chat model planned after Claude failed', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    claude.plannerCutOff = true;
    const tu = (await askOpus()).find((e) => e.type === 'trace_usage') as unknown as { planner_attempts: Array<{ provider: string; model: string; ok: boolean }>; planner_fallback: boolean };
    expect(tu.planner_fallback).toBe(true);
    expect(tu.planner_attempts[0]).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', ok: false });
    expect(tu.planner_attempts.some((a) => a.ok && a.model === 'gpt-6-luna')).toBe(true);
  });

  it('a turn whose planner call must use a tool drops the Claude effort setting only where forcing then holds (Haiku); Opus 5.5 cannot be forced, so it keeps effort and headroom', async () => {
    const askWith = async (arm: string, message: string) => {
      anthropicBodies.length = 0;
      vi.resetModules();
      const { POST } = await import('./route');
      await (await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': arm }, body: JSON.stringify({ email: ME, message }) }) as never)).text();
      return anthropicBodies.filter((b) => !b.body.stream)[0].body;
    };
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    const forcedAsk = 'Show me only open solicitations for HVAC in Texas, no recompetes';
    // Haiku 5.5 accepts a forced tool_choice: the call is forced and runs without effort (thinking off).
    const haiku = await askWith('haiku-5.5-medium', forcedAsk);
    expect(haiku.tool_choice).not.toEqual({ type: 'auto' });
    expect(haiku).not.toHaveProperty('output_config');
    // Opus 5.5 refuses forcing, so the call runs on auto either way: dropping effort would gain nothing and lose the
    // arm's effort and thinking headroom (Neon review of #3500).
    const opus = await askWith('opus-5.5-high', forcedAsk);
    expect(opus).toMatchObject({ tool_choice: { type: 'auto' }, output_config: { effort: 'high' } });
    const free = await askWith('opus-5.5-high', 'How do I write a capability statement?');
    expect(free).toMatchObject({ tool_choice: { type: 'auto' }, output_config: { effort: 'high' } });
    expect(opus.max_tokens).toBe(free.max_tokens);
  });

  // Codex on #3409: every planner attempt failed (Claude cut off inside a tool call, then gpt-4o failed). The recorded
  // call must still reach trace_usage, so the longest-output report flags the ceiling hit instead of skipping it.
  const askOpus = async () => {
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'opus-5.5-high' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
    return (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  };
  const expectPlannerCutOffTraced = (events: Array<Record<string, unknown>>) => {
    const planner = anthropicBodies.filter((b) => !b.body.stream);
    expect(planner.length).toBeGreaterThan(0);
    expect(state.plannerModels).toContain('gpt-6-luna');
    const tu = events.filter((e) => e.type === 'trace_usage');
    expect(tu.length).toBeGreaterThan(0);
    expect(tu[tu.length - 1].planner).toEqual({ provider: null, model: null, usage: null, calls: planner.map((p) => ({ model: 'claude-opus-5-5', completion_tokens: p.body.max_tokens, max_tokens: p.body.max_tokens, finish_reason: 'max_tokens' })) });
    const row = longestOutputs([{ id: 'cut:1', events: tu }]).rows.find((r) => r.step === 'planner' && r.model === 'claude-opus-5-5');
    expect(row?.ceiling_hits.map((h) => h.id)).toEqual(planner.map(() => 'cut:1'));
    expect(longestOutputLines(longestOutputs([{ id: 'cut:1', events: tu }])).join('\n')).toMatch(/longest output planner claude-opus-5-5: .*stopped at the ceiling: cut:1/);
  };

  it('no planner attempt succeeded: trace_usage still lists the cut-off planner call (answer path)', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    claude.plannerCutOff = true; state.plannerFailModels = new Set(['gpt-6-luna']);
    const events = await askOpus();
    expect(events.find((e) => e.type === 'trace_usage')?.answer).toBeTruthy();
    expectPlannerCutOffTraced(events);
  });

  it('no planner attempt succeeded and no answer model answered: the answer-unavailable trace lists it too', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    claude.plannerCutOff = true; claude.answerFails = true; state.plannerFailModels = new Set(['gpt-6-luna']); state.failModels = new Set(['gpt-6-luna']);
    const events = await askOpus();
    const tu = events.filter((e) => e.type === 'trace_usage');
    expect(tu[tu.length - 1].answer).toBeNull();
    expectPlannerCutOffTraced(events);
  });

  it('is never reachable on production: the header is ignored and CHAT_ANSWER_FALLBACKS cannot name Claude', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('CHAT_ANSWER_FALLBACKS', 'anthropic:claude-opus-5-5');
    state.failModels = new Set(['gpt-6-luna']);
    vi.resetModules();
    const { POST } = await import('./route');
    await (await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'opus-5.5-high' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never)).text();
    expect(anthropicBodies).toEqual([]);
    expect(state.answerModels).toEqual(['gpt-6-luna']);
  });
});

describe('B2: preview-only staging model selector', () => {
  it('is ignored without the trace gate (and therefore always on production)', async () => {
    vi.resetModules();
    const { POST } = await import('./route');
    const mk = () => new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'fallback-groq' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) });
    await (await POST(mk() as never)).text();
    expect(state.answerModels).toEqual(['gpt-6-luna']); // default config, header ignored
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'production');
    state.answerModels = [];
    vi.resetModules();
    await (await (await import('./route')).POST(mk() as never)).text();
    expect(state.answerModels).toEqual(['gpt-6-luna']);
  });

  it('on a traced preview, fallback-groq forces a real primary failure and Groq answers', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    state.failModels = new Set(['mindy-staging-forced-failure']);
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'fallback-groq' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
    const raw = await res.text();
    expect(state.answerModels).toEqual(['mindy-staging-forced-failure', 'openai/gpt-oss-120b']);
    expect(state.answerUrls[1]).toMatch(/^https:\/\/api\.groq\.com\//);
    expect(raw).toMatch(/"fallback":true/);
  });

  it('on a traced preview, fallback-mini forces a real primary failure and gpt-4o-mini answers (current planner)', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    state.failModels = new Set(['mindy-staging-forced-failure']);
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'fallback-mini' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
    const raw = await res.text();
    expect(state.answerModels).toEqual(['mindy-staging-forced-failure', 'gpt-4o-mini']);
    expect(state.answerUrls[1]).toMatch(/^https:\/\/api\.openai\.com\//);
    expect(raw).toMatch(/"fallback":true/);
    expect(raw).toMatch(/"answer_attempts":\[\{"provider":"openai","model":"mindy-staging-forced-failure"/);
  });

  it('when every answer model fails, a traced preview still emits trace_usage with each attempt (status + code, no provider text); production does not', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    state.failModels = new Set(['mindy-staging-forced-failure', 'gpt-4o-mini']);
    vi.resetModules();
    const mk = () => new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'fallback-mini' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) });
    const raw = await (await (await import('./route')).POST(mk() as never)).text();
    const events = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    const tu = events.find((e) => e.type === 'trace_usage');
    expect(tu?.answer).toBeNull();
    expect(tu?.answer_attempts?.map((a: { model: string }) => a.model)).toEqual(['mindy-staging-forced-failure', 'gpt-4o-mini']);
    expect(tu?.answer_attempts?.every((a: { status: number | null }) => typeof a.status === 'number')).toBe(true);
    expect(raw).not.toContain(SECRET); // provider free text never reaches the stream, trace included
    expect(events.find((e) => e.type === 'error')?.code).toBe('answer_unavailable');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.resetModules();
    const prodRaw = await (await (await import('./route')).POST(mk() as never)).text();
    expect(prodRaw).not.toMatch(/trace_usage|answer_attempts/);
  });

  it('an unknown config name is ignored', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.resetModules();
    const { POST } = await import('./route');
    await (await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'gpt-6-astra' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never)).text();
    expect(state.answerModels).toEqual(['gpt-6-luna']);
  });
});

describe('gpt-6-luna as the PLANNER (gpt-4o / gpt-4o-mini shut down 2027-01-14)', () => {
  const Q = 'What janitorial opportunities are open in Florida right now?';
  const call = { id: 'c1', function: { name: 'search_sam_opportunities', arguments: JSON.stringify({ keyword: 'janitorial', state: 'FL' }) } };

  it('as the planner fallback: terra fails, luna plans with GPT-6 params and its tool call runs', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra');
    vi.stubEnv('CHAT_PLANNER_FALLBACKS', 'openai:gpt-6-luna');
    vi.stubEnv('CHAT_ANSWER_FALLBACKS', 'openai:gpt-6-luna');
    state.plannerFailModels = new Set(['gpt-6.1-terra']);
    state.plannerCalls = [call];
    const { events } = await ask(Q);
    expect(state.plannerModels).toEqual(['gpt-6.1-terra', 'gpt-6-luna']);
    const luna = state.plannerBodies[1];
    expect(luna).toMatchObject({ model: 'gpt-6-luna', reasoning_effort: 'none' });
    expect(luna.max_completion_tokens).toBeGreaterThan(0);
    expect(luna).not.toHaveProperty('temperature');
    expect(luna).not.toHaveProperty('max_tokens');
    expect(Array.isArray(luna.tools) && (luna.tools as unknown[]).length).toBeTruthy();
    expect(luna.tool_choice).toBe('required'); // open-opportunity intent forces a tool, unchanged for luna
    expect(state.executed).toEqual([['search_sam_opportunities']]);
    expect(state.answerModels).toEqual(['gpt-6.1-terra']);
    expect(JSON.stringify(events)).not.toMatch(/req_9f2|sk-live|context_length/);
  });

  it('as the over-budget planner + answer (LLM_OPENAI_MODEL=gpt-6-luna): luna plans with GPT-6 params', async () => {
    budget.over = true;
    vi.stubEnv('CHAT_BUDGET_DOWNGRADE', 'true');
    vi.stubEnv('LLM_OPENAI_MODEL', 'gpt-6-luna');
    state.plannerCalls = [call];
    await ask(Q);
    expect(state.plannerModels).toEqual(['gpt-6-luna']);
    expect(state.plannerBodies[0]).toMatchObject({ model: 'gpt-6-luna', reasoning_effort: 'none' });
    expect(state.plannerBodies[0]).not.toHaveProperty('temperature');
    expect(state.executed).toEqual([['search_sam_opportunities']]);
    expect(state.answerModels).toEqual(['gpt-6-luna']);
  });

  it('CHAT_PLANNER_REASONING_EFFORT reaches the planner (GPT-6.2 Sol rejects \'none\')', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.2-sol');
    vi.stubEnv('CHAT_PLANNER_REASONING_EFFORT', 'medium');
    vi.stubEnv('CHAT_ANSWER_REASONING_EFFORT', 'medium');
    state.plannerCalls = [call];
    await ask(Q);
    expect(state.plannerBodies[0]).toMatchObject({ model: 'gpt-6.2-sol', reasoning_effort: 'medium' });
    expect(state.answerModels).toEqual(['gpt-6.2-sol']);
  });

  it('a reasoning planner\'s trace records the completion ceiling it sent (reasoning headroom included), not the base budget', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'sol-medium' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
    const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    const tu = events.find((e) => e.type === 'trace_usage') as { planner: { calls: Array<{ max_tokens: number }> } };
    const sent = state.plannerBodies.map((b) => b.max_completion_tokens as number);
    expect(sent.length).toBeGreaterThan(0);
    expect(state.plannerBodies[0]).toMatchObject({ model: 'gpt-6.2-sol', reasoning_effort: 'medium' });
    expect(sent.every((n) => n > 1024)).toBe(true);
    expect(tu.planner.calls.map((c) => c.max_tokens)).toEqual(sent);
  });

  it('CHAT_PLANNER_REASONING_EFFORT reaches the baseline arm but never an arm that pins its own OpenAI model (gpt-6-luna rejects any effort but none)', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.2-sol');
    vi.stubEnv('CHAT_PLANNER_REASONING_EFFORT', 'medium');
    const plannerEffort = async (arm: string) => {
      state.plannerBodies = [];
      vi.resetModules();
      const { POST } = await import('./route');
      await (await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': arm }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never)).text();
      return state.plannerBodies.map((b) => [b.model, b.reasoning_effort]);
    };
    expect(await plannerEffort('current')).toContainEqual(['gpt-6.2-sol', 'medium']);
    for (const [arm, model] of [['luna-low', 'gpt-6-luna'], ['luna-medium', 'gpt-6-luna'], ['terra-low', 'gpt-6.1-terra'], ['terra-medium', 'gpt-6.1-terra']]) {
      const sent = await plannerEffort(arm);
      expect(sent.length).toBeGreaterThan(0);
      for (const b of sent) expect(b).toEqual([model, 'none']);
    }
    expect(await plannerEffort('sol-medium')).toContainEqual(['gpt-6.2-sol', 'medium']);
  });

  it('production: CHAT_PLANNER_REASONING_EFFORT reaches only the configured primary, never a gpt-6-luna fallback, a budget downgrade or a luna canary', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.2-sol');
    vi.stubEnv('CHAT_PLANNER_REASONING_EFFORT', 'medium');
    const sent = () => state.plannerBodies.map((b) => [b.model, b.reasoning_effort]);
    // 1. The Sol primary fails; the luna fallback plans with 'none' (luna rejects any other effort with tools).
    vi.stubEnv('CHAT_PLANNER_FALLBACKS', 'openai:gpt-6-luna');
    state.plannerFailModels = new Set(['gpt-6.2-sol']);
    state.plannerCalls = [call];
    await ask(Q);
    expect(sent()).toEqual([['gpt-6.2-sol', 'medium'], ['gpt-6-luna', 'none']]);
    // 2. An over-budget turn downgraded to luna plans with 'none'.
    state.plannerFailModels = new Set(); state.plannerBodies = []; state.plannerModels = [];
    budget.over = true;
    vi.stubEnv('CHAT_BUDGET_DOWNGRADE', 'true');
    vi.stubEnv('LLM_OPENAI_MODEL', 'gpt-6-luna');
    await ask(Q);
    expect(sent()[0]).toEqual(['gpt-6-luna', 'none']);
    // 3. A luna canary account plans with 'none' while CHAT_PLANNER_REASONING_EFFORT is set for everyone else.
    budget.over = false; state.plannerBodies = [];
    vi.stubEnv('CHAT_BUDGET_DOWNGRADE', 'false');
    vi.stubEnv('CHAT_MODEL_CANARY_MODEL', 'gpt-6-luna');
    vi.stubEnv('CHAT_MODEL_CANARY_ALLOWLIST', ME);
    await ask(Q);
    expect(sent()[0]).toEqual(['gpt-6-luna', 'none']);
  });

  it('an arm that inherits the env planner model (fallback-mini) inherits its planner effort too', async () => {
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.2-sol');
    vi.stubEnv('CHAT_PLANNER_REASONING_EFFORT', 'medium');
    state.failModels = new Set(['mindy-staging-forced-failure']);
    vi.resetModules();
    const { POST } = await import('./route');
    await (await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'fallback-mini' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never)).text();
    expect(state.plannerBodies[0]).toMatchObject({ model: 'gpt-6.2-sol', reasoning_effort: 'medium' });
  });

  it('without CHAT_PLANNER_REASONING_EFFORT the planner keeps today\'s \'none\'', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.2-sol');
    state.plannerCalls = [call];
    await ask(Q);
    expect(state.plannerBodies[0]).toMatchObject({ model: 'gpt-6.2-sol', reasoning_effort: 'none' });
  });

  it('today\'s production env is unchanged: planner fallback stays gpt-4o', async () => {
    vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra');
    vi.stubEnv('CHAT_PLANNER_FALLBACKS', 'openai:gpt-4o');
    state.plannerFailModels = new Set(['gpt-6.1-terra']);
    state.plannerCalls = [call];
    await ask(Q);
    expect(state.plannerModels).toEqual(['gpt-6.1-terra', 'gpt-4o']);
    expect(state.plannerBodies[1]).toMatchObject({ temperature: 0 });
  });
});

describe('map "ask about this view": no place the customer did not give (2026-11-15 Birmingham defect)', () => {
  const VIEW_Q = '[Current map view \u2014 853+ Open Now opps in view. Location: the map area is in VA, MD, PA (plotted pins in view, most first: VA 312, MD 140, PA 90). Answer for THIS view when the question is about "these"/"this"/"here": use this location, not the user\'s saved profile locations, and do not choose a city the user did not name.]\n\nWhich agencies buy the most in this view?';

  it('a planner call with a profile state and an invented city runs on the view states, with no city', async () => {
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: JSON.stringify({ state: 'AL', city: 'Birmingham', metro_radius_miles: 30, naics: ['2362'] }) } }];
    await ask(VIEW_Q);
    expect(state.executedArgs).toHaveLength(1);
    expect(state.executedArgs[0]).not.toHaveProperty('city');
    expect(state.executedArgs[0]).not.toHaveProperty('metro_radius_miles');
    // The profile state AL is gone; the search is scoped to every state in view (none dropped).
    expect(String(state.executedArgs[0].state).split(',').sort()).toEqual(['MD', 'PA', 'VA']);
  });

  it('a state the view preamble names is kept', async () => {
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: JSON.stringify({ state: 'VA', naics: ['2362'] }) } }];
    await ask(VIEW_Q);
    expect(String(state.executedArgs[0].state).split(',').sort()).toEqual(['MD', 'PA', 'VA']);
  });

  it('the customer sees the map scope labeled as the MAP\'s, never "From your request"', async () => {
    state.toolContent = JSON.stringify({ contracts: [{ piid: 'A1', description: 'Janitorial services', place_of_performance_state: 'VA', period_of_performance_current_end: '2027-06-30', total_obligation: 500000 }], expiring_orders_in_window: [], _meta: { total: 1 } });
    state.plannerCalls = [{ id: 'c1', function: { name: 'get_expiring_contracts', arguments: JSON.stringify({ naics: '561720', months_window: 12 }) } }];
    const recompeteQ = VIEW_Q.replace('Which agencies buy the most in this view?', 'Which janitorial contracts expire in the next 12 months in this view?');
    const { raw } = await ask(recompeteQ);
    const shown = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))).filter((e) => e.type === 'token').map((e) => e.content).join('');
    expect(String(state.executedArgs[0].state).split(',').sort()).toEqual(['MD', 'PA', 'VA']);
    expect(shown).toContain('Scoped to the states on your map: VA, MD, PA.');
    expect(shown).not.toMatch(/From your request:[^\n]*states/);
    expect(shown).not.toMatch(/states VA, MD, PA from your request/);
  });

  it('a state the customer typed is still labeled "From your request"', async () => {
    state.toolContent = JSON.stringify({ contracts: [{ piid: 'A1', description: 'Janitorial services', place_of_performance_state: 'TX', period_of_performance_current_end: '2027-06-30', total_obligation: 500000 }], expiring_orders_in_window: [], _meta: { total: 1 } });
    state.plannerCalls = [{ id: 'c1', function: { name: 'get_expiring_contracts', arguments: JSON.stringify({ naics: '561720', months_window: 12 }) } }];
    const { raw } = await ask('Which janitorial contracts expire in the next 12 months in TX?');
    const shown = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))).filter((e) => e.type === 'token').map((e) => e.content).join('');
    expect(shown).toMatch(/From your request: [^\n]*states TX from your request/);
    expect(shown).not.toContain('on your map');
  });

  it('map industry filter: labeled "from your map\'s industry filter", never "for the work you named" or "chosen by Mindy"', async () => {
    state.toolContent = JSON.stringify({ contracts: [{ piid: 'A1', description: 'Office building renovation', place_of_performance_state: 'CA', period_of_performance_current_end: '2027-06-30', total_obligation: 900000 }], expiring_orders_in_window: [], _meta: { total: 1, applied_filters: { naics: ['236220'] } } });
    state.plannerCalls = [{ id: 'c1', function: { name: 'get_expiring_contracts', arguments: JSON.stringify({ months_window: 12 }) } }];
    const q = '[Current map view \u2014 40 Open Now opps in view; NAICS 236220. Location: the map is filtered to CA. Answer for THIS view when the question is about "these"/"this"/"here": use this location, not the user\'s saved profile locations, and do not choose a city the user did not name.]\n\nWhich contracts expire in the next 12 months here?';
    const { raw } = await ask(q);
    const shown = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))).filter((e) => e.type === 'token').map((e) => e.content).join('');
    expect(state.executedArgs[0]).toMatchObject({ naics: '236220', state: 'CA' });
    expect(shown).toContain("Industry codes 236220 from your map's industry filter.");
    expect(shown).toContain("Scoped to your map's state filter: CA.");
    expect(shown).not.toMatch(/for the work you named/);
    expect(shown).not.toMatch(/chosen by Mindy/);
    expect(shown).not.toMatch(/From your request:/);
  });

  it('a city the customer typed is kept', async () => {
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: JSON.stringify({ state: 'TN', city: 'Memphis' }) } }];
    await ask('Which offices buy janitorial services in Memphis, TN?');
    expect(state.executedArgs[0]).toMatchObject({ state: 'TN', city: 'Memphis' });
  });
});

describe('incumbent wording rule (2026-11-15 smoke: "it appears there is no incumbent")', () => {
  it('the answer model is told to name an incumbent only when identified and never to claim absence', async () => {
    await ask('Who is the incumbent on solicitation 70Z08726QKEYWEST?');
    const system = String(state.answerMessages[0]?.[0]?.content ?? '');
    expect(system).toContain('name one only when _meta.incumbent_finding is "identified"');
    expect(system).toContain('Never say "there is no incumbent"');
  });
});

describe('F1: a CURRENT_FIND question uses find_opportunities across three horizons (same contract as the MCP)', () => {
  const ERIC_Q = '[Current map view \u2014 995+ Open Now opps in view; in OH, VA, PA, DC. Location: the map area is in OH, VA, PA, DC, NC, AL (plotted pins in view, most first: OH 868, VA 90, PA 27, DC 2, NC 2, AL 1). Answer for THIS view when the question is about "these"/"this"/"here": use this location, not the user\'s saved profile locations, and do not choose a city the user did not name.]\n\nWhat open opportunities are there for janitorial services in Florida?';

  it("Eric's side-by-side question: only find_opportunities is offered (not the open-only search), and horizons the planner turned off come back", async () => {
    state.extraOffered = ['find_opportunities'];
    state.plannerCalls = [{ id: 'c1', function: { name: 'find_opportunities', arguments: JSON.stringify({ query: 'janitorial services', location: 'Florida', advanced: { naics: '561720' }, horizons: { open_now: true, coming_back: false, coming_soon: false } }) } }];
    await ask(ERIC_Q);
    expect(state.offered[0]).toEqual(['find_opportunities']);
    expect(state.executed).toEqual([['find_opportunities']]);
    // Same input Claude sends via the MCP: the customer's words, all three horizons, 25 rows, no planner-chosen NAICS.
    expect(state.executedArgs[0]).toEqual({ tool: 'find_opportunities', query: 'janitorial services', location: 'Florida', horizons: { open_now: true, coming_back: true, coming_soon: true }, limit_per_horizon: 25 });
    const system = String(state.answerMessages[0]?.[0]?.content ?? '');
    expect(system).toContain('FINDING OPPORTUNITIES (same contract as the Mindy MCP)');
    expect(system).toContain('Present three sections in this order: Open now, Coming back, Coming soon');
  });

  it('a follow-up refinement ("What about in Florida?") gets the same three-horizon FIND input', async () => {
    state.extraOffered = ['find_opportunities'];
    state.plannerCalls = [{ id: 'c1', function: { name: 'find_opportunities', arguments: JSON.stringify({ query: 'security guard', location: 'Florida' }) } }];
    vi.resetModules();
    const { POST } = await import('./route');
    await (await POST(new Request('https://getmindy.ai/api/app/chat', { method: 'POST', body: JSON.stringify({ email: ME, message: 'What about in Florida?', history: [{ role: 'user', content: 'What security guard opportunities are open right now?' }, { role: 'assistant', content: 'Here are open security guard opportunities.' }] }) }) as never)).text();
    expect(state.offered[0]).toEqual(['find_opportunities']);
    expect(state.executedArgs[0]).toMatchObject({ query: 'security guard', location: 'Florida', limit_per_horizon: 25 });
  });

  it('an answer that leaves out horizons is completed from the find_opportunities summary (counts only, never rows)', async () => {
    state.extraOffered = ['find_opportunities'];
    state.toolContent = JSON.stringify({ horizons: {}, summary: { open_now: { status: 'grounded', matched_count: 9 }, coming_back: { status: 'grounded', matched_count: 80, direct_match: 44, related_market_candidate: 36 }, coming_soon: { status: 'unavailable', matched_count: null } }, _meta: { grounded: true } });
    state.plannerCalls = [{ id: 'c1', function: { name: 'find_opportunities', arguments: JSON.stringify({ query: 'janitorial services', location: 'Florida' }) } }];
    const { events } = await ask(ERIC_Q); // the stub answer is "Review the records above." (no horizon headings)
    const shown = events.filter((e) => e.type === 'token').map((e) => e.content).join('');
    expect(shown).toContain('**Open now:** 9 open notices matched the search');
    expect(shown).toContain('**Coming back:** 80 expiring contracts matched (44 direct, 36 related-market, not confirmed); these are not open solicitations.');
    expect(shown).toContain('**Coming soon:** could not be checked this time (not a zero).');
  });

  it('an explicit open-only request keeps the open-only search and its horizons', async () => {
    state.extraOffered = ['find_opportunities'];
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: JSON.stringify({ keyword: 'janitorial', state: 'FL' }) } }];
    await ask('Show me only open solicitations for janitorial in FL');
    expect(state.offered[0]).toEqual(expect.arrayContaining(['search_sam_opportunities', 'find_opportunities']));
    expect(state.executed).toEqual([['search_sam_opportunities']]);
  });

  it('a recompete question is unchanged: every tool still offered', async () => {
    state.extraOffered = ['find_opportunities'];
    await ask('Which security guard contracts are expiring in the next 12 months?');
    expect(state.offered[0]).toEqual(['get_expiring_contracts', 'search_sam_opportunities', 'find_opportunities']);
  });

  it('the map view preamble alone does not make a question a FIND ("Open Now opps in view" is not the customer\'s words)', async () => {
    state.extraOffered = ['find_opportunities'];
    await ask(ERIC_Q.replace('What open opportunities are there for janitorial services in Florida?', 'Which agencies spend the most on facilities here?'));
    expect(state.offered[0]).toEqual(['get_expiring_contracts', 'search_sam_opportunities', 'find_opportunities']);
  });
});

describe('B2: tool-call markup never reaches the customer (2026-11-25)', () => {
  it('markup printed by the answer model is dropped from the streamed tokens; the rest of the answer arrives', async () => {
    state.answerText = 'Watch it for now. <invoke name="get_award_detail"><parameter name="piid">36C24823P1623</parameter></invoke> I can look it up as an award.';
    const { events, raw } = await ask('How do I write a capability statement?');
    const text = events.filter((e) => e.type === 'token').map((e) => e.content).join('');
    expect(text).toBe('Watch it for now.  I can look it up as an award.');
    expect(raw).not.toContain('<invoke');
  });
});

describe('per-account trace on production (ASK_MINDY_TRACE_ACCOUNTS, scheduled regression)', () => {
  const Q = 'How do I write a capability statement?';
  const traced = async () => (await ask(Q)).events.some((e) => e.type === 'trace_usage');
  it('production: the verified email listed exactly gets trace events; nobody else does', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', '');
    vi.stubEnv('ASK_MINDY_TRACE_ACCOUNTS', ` ${ME.toUpperCase()} `);
    expect(await traced()).toBe(true);
    vi.stubEnv('ASK_MINDY_TRACE_ACCOUNTS', 'regression@example.com');
    expect(await traced()).toBe(false);
  });
  it('a wildcard never turns it on for everyone; empty is off', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('ASK_MINDY_TRACE_ACCOUNTS', '*');
    expect(await traced()).toBe(false);
    vi.stubEnv('ASK_MINDY_TRACE_ACCOUNTS', '');
    expect(await traced()).toBe(false);
  });
  it('the staging model selector stays env-only: a trace account cannot switch models on production', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('ASK_MINDY_TRACE_ACCOUNTS', ME);
    const src = (await import('node:fs')).readFileSync((await import('node:path')).join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(src).toMatch(/stagingModelConfig\(request\.headers\.get\(STAGING_CONFIG_HEADER\), TRACE_EVENTS\)/);
  });
});

describe('B2: standard-chat model canary (CHAT_MODEL_CANARY_*, named accounts only)', () => {
  const canaryEnv = () => {
    vi.stubEnv('CHAT_MODEL_CANARY_MODEL', 'gpt-6-luna');
    vi.stubEnv('CHAT_MODEL_CANARY_EFFORT', 'low');
  };
  const captureBodies = () => {
    const bodies: Array<Record<string, unknown>> = [];
    const orig = globalThis.fetch as unknown as (u: string, i: { body: string }) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return orig(u, init); }));
    return bodies;
  };

  it('a named account plans and answers on the canary model at the canary effort', async () => {
    canaryEnv(); vi.stubEnv('CHAT_MODEL_CANARY_ALLOWLIST', ME.toUpperCase());
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true'); // pinned off for a canary turn, so no Claude planner runs first
    const bodies = captureBodies();
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{}' } }];
    await ask('What janitorial opportunities are open in Florida right now?');
    expect(state.plannerModels).toEqual(['gpt-6-luna']);
    expect(state.answerModels).toEqual(['gpt-6-luna']);
    const answerBodies = bodies.filter((x) => x.model === 'gpt-6-luna' && x.stream === true);
    expect(answerBodies.length).toBeGreaterThan(0);
    for (const b of answerBodies) expect(b).toMatchObject({ reasoning_effort: 'low' });
  });

  it('an account not named stays on the environment model', async () => {
    canaryEnv(); vi.stubEnv('CHAT_MODEL_CANARY_ALLOWLIST', 'someone-else@example.com'); vi.stubEnv('CHAT_OPENAI_MODEL', 'gpt-6.1-terra');
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_sam_opportunities', arguments: '{}' } }];
    await ask('What janitorial opportunities are open in Florida right now?');
    expect(state.plannerModels).toEqual(['gpt-6.1-terra']);
    expect(state.answerModels).toEqual(['gpt-6.1-terra']);
    expect(state.answerModels.length).toBeGreaterThan(0);
  });
});

describe('the spending-limit notice opens only an answer the limit moved (Gemini on #3613 at ab9c88ce3)', () => {
  const LIMIT = /limit for in-depth answers|couldn't check this month's usage/;
  const answerText = (events: Array<{ type?: string; content?: string; text?: string }>) => events.map((e) => e.content ?? e.text ?? '').join('');

  it('a canary account answered on its own OpenAI model, with Claude on in the deploy env and the month past the limit: no limit notice', async () => {
    budget.over = true;
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true'); vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true'); vi.stubEnv('CHAT_CLAUDE_MODEL', 'claude-opus-5-5');
    vi.stubEnv('CHAT_MODEL_CANARY_MODEL', 'gpt-6.1-terra'); vi.stubEnv('CHAT_MODEL_CANARY_ALLOWLIST', ME);
    const { events } = await ask('How do I write a capability statement?');
    expect(state.answerModels).toEqual(['gpt-6.1-terra']);
    expect(answerText(events)).not.toMatch(LIMIT);
  });

  it('an OpenAI-only preview arm (terra), with Claude on in the deploy env and the month past the limit: no limit notice', async () => {
    budget.over = true;
    vi.stubEnv('ASK_MINDY_TRACE_EVENTS', 'true'); vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true'); vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true'); vi.stubEnv('CHAT_CLAUDE_MODEL', 'claude-opus-5-5');
    vi.resetModules();
    const { POST } = await import('./route');
    const res = await POST(new Request('https://x/api/app/chat', { method: 'POST', headers: { 'x-ask-mindy-staging-config': 'terra' }, body: JSON.stringify({ email: ME, message: 'How do I write a capability statement?' }) }) as never);
    const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    expect(state.answerModels).toEqual(['gpt-6.1-terra']);
    expect(answerText(events)).not.toMatch(LIMIT);
  });

  it('control: an ordinary account with Claude on and the month past the limit is moved to the cheaper model and told so', async () => {
    budget.over = true;
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true'); vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true'); vi.stubEnv('CHAT_CLAUDE_MODEL', 'claude-opus-5-5');
    const { events } = await ask('How do I write a capability statement?');
    expect(state.answerModels.some((m) => m.startsWith('claude'))).toBe(false);
    expect(answerText(events)).toMatch(LIMIT);
  });
});

/**
 * #2970 "truncation everywhere", part B: the Ask Mindy chat route. Harness copied from
 * ask-mindy-research-mode.route.unit.test.ts. A reply cut off at max_tokens must never be shown as complete or run:
 *   - research mode's final step: the answer keeps its text and ends with the incomplete notice;
 *   - the figure and claim rewrites: a cut-off rewrite never replaces the answer;
 *   - the Claude planner: a tool call cut off inside its input is not run; the next planner answers.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { plannerResponse, answerStream, isPlannerCall, readSse, chatRequest, withinMs, type SseEvent } from './__fixtures__/route-harness';
import { RESEARCH_UNAVAILABLE_MESSAGE } from '@/lib/ask-mindy/research-mode';
import { turnUsage } from '@/lib/chat/eval/eval-run';

const reported = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/lib/llm/truncation', async (orig) => ({ ...(await orig<object>()), reportTruncation: async (e: Record<string, unknown>) => { reported.push(e); } }));
const h = vi.hoisted(() => ({
  runMcpTool: vi.fn(),
  runGate: vi.fn(),
  extract: vi.fn(),
  create: vi.fn(),
  overBudget: false,
  capUsed: 0,
  afterFns: [] as Array<() => unknown>,
  inserts: [] as Array<Record<string, unknown>>,
  genOpts: null as null | { provenance?: () => unknown[] },
  saves: [] as string[],
  releases: 0,
}));

vi.mock('@supabase/supabase-js', () => {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  for (const m of ['from', 'select', 'eq', 'in', 'order', 'limit', 'update', 'upsert', 'ilike', 'or', 'gte', 'lte', 'neq', 'is']) chain[m] = vi.fn(self);
  chain.insert = vi.fn((row: unknown) => { for (const r of Array.isArray(row) ? row : [row]) h.inserts.push(r as Record<string, unknown>); return chain; });
  chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
  chain.single = vi.fn(async () => ({ data: null, error: null }));
  chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
  return { createClient: () => chain };
});
vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: vi.fn(async (_r: unknown, email: string) => ({ authenticated: true, email })) }));
vi.mock('@/lib/access/resolve-access', () => ({ hasProAccess: vi.fn(async () => true) }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: vi.fn() }));
vi.mock('@/lib/proposal/loaders', () => ({ loadBidderProfile: async () => ({}), loadBidderProfileResult: async () => ({ status: 'empty' as const, profile: {} }), formatProfileForPrompt: () => '' }));
// The real recordLlmUsage (its true/false decides whether the spending hold is released); each save's job is logged.
vi.mock('@/lib/llm/usage-cost', async (orig) => {
  const real = await orig<typeof import('@/lib/llm/usage-cost')>();
  return {
    ...real,
    isUserOverBudget: vi.fn(async () => h.overBudget),
    recordLlmUsage: vi.fn(async (p: import('@/lib/llm/usage-cost').RecordLlmUsageParams) => { h.saves.push(p.job ?? p.tool); return real.recordLlmUsage(p); }),
  };
});
// The monthly spending ceiling (spend-ceiling.ts) reads the same month spend; mirror this file's budget state.
vi.mock('@/lib/llm/spend-ceiling', async (orig) => ({ ...(await orig<typeof import('@/lib/llm/spend-ceiling')>()), reserveSpendCeiling: vi.fn(async () => ({ state: (h.overBudget ? 'over' as const : 'under' as const), release: async () => { h.releases += 1; } })) }));
vi.mock('@/lib/chat/provider-events', () => ({ recordProviderEvent: vi.fn(async () => {}) }));
vi.mock('@/lib/chat/mentioned-notice', () => ({ resolveMentionedNotice: vi.fn(async () => ({ status: 'none' })), answerUsesNotice: () => false }));
vi.mock('@/lib/chat/card-chat-turns', () => ({ parseTurnId: () => null, claimCardTurn: vi.fn(), completeCardTurn: vi.fn(), failCardTurn: vi.fn() }));
vi.mock('@/lib/mcp/credits', async (orig) => ({ ...(await orig<typeof import('@/lib/mcp/credits')>()), logCall: vi.fn(async () => {}) }));
vi.mock('@/lib/mcp/tool-registry', async (orig) => ({ ...(await orig<typeof import('@/lib/mcp/tool-registry')>()), runMcpTool: h.runMcpTool }));
vi.mock('@/lib/ask-mindy/company-profile', async (orig) => ({ ...(await orig<typeof import('@/lib/ask-mindy/company-profile')>()), loadCompanyProfile: vi.fn(async () => ({ status: 'ok', workspace: 'own', profile: { companyName: 'Acme Clean', certifications: [{ name: 'WOSB', source: 'self_reported' }], unknown: [] } })) }));
vi.mock('@/lib/ask-mindy/intelligence-gate', async (orig) => ({ ...(await orig<typeof import('@/lib/ask-mindy/intelligence-gate')>()), runIntelligenceGate: h.runGate }));
vi.mock('@/lib/ask-mindy/gate-intent', async (orig) => ({ ...(await orig<typeof import('@/lib/ask-mindy/gate-intent')>()), extractWorkPhrase: h.extract }));

vi.mock('@/lib/ask-mindy/research-caps-deps', () => ({
  researchCapDeps: {
    facts: async () => ({ staff: false, appTier: 'pro', access: { level: 'pro', source: 'stripe' }, mcpPlan: null }),
    todaysTraces: async () => Array.from({ length: h.capUsed }, () => ({ engine: 'research_mode', call_count: 2 })),
  },
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => { h.afterFns.push(fn); } }));
// Captures create_document's options (provenance) while keeping the real tool.
vi.mock('@/lib/chat/generate-document-tool', async (orig) => {
  const real = await orig<typeof import('@/lib/chat/generate-document-tool')>();
  return { ...real, makeGenerateDocumentTool: (opts: Parameters<typeof real.makeGenerateDocumentTool>[0]) => { h.genOpts = opts as never; return real.makeGenerateDocumentTool(opts); } };
});
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create: (...a: unknown[]) => h.create(...a) }; } }));

const ENV_KEYS = ['OPENAI_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'ASK_MINDY_TRACE_EVENTS', 'VERCEL_ENV', 'ASK_MINDY_RESEARCH_EFFORT', 'ASK_MINDY_INTELLIGENCE_GATE', 'ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST', 'ASK_MINDY_RESEARCH_MODE', 'ASK_MINDY_RESEARCH_MODE_ALLOWLIST', 'ASK_MINDY_RESEARCH_MODEL', 'VAULT_GENERATED_FILES'] as const;
const saved: Record<string, string | undefined> = {};
const openaiCalls: string[] = [];
const openaiTools: string[] = [];
const openaiSystems: string[] = [];
const EMAIL = 'erika@example.com';
const Q = 'Give me a full assessment of Ridgeline Digital.';
type Block = Record<string, unknown>;
const reply = (content: Block[], stop: string) => ({ content, stop_reason: stop, usage: { input_tokens: 100, output_tokens: 50 } });

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'srk-test';
  for (const k of ENV_KEYS.slice(2)) delete process.env[k];
  openaiCalls.length = 0; openaiTools.length = 0; openaiSystems.length = 0; h.inserts.length = 0; h.overBudget = false; h.capUsed = 0; h.afterFns.length = 0; h.genOpts = null; h.saves.length = 0; h.releases = 0;
  reported.length = 0;
  h.runMcpTool.mockReset();
  h.runMcpTool.mockImplementation(async (name: string) => ({ result: { ok: true, grounded: true, tool: name, note: 'obligated $1.2M' }, credits: 0 }));
  h.runGate.mockReset(); h.extract.mockReset(); h.extract.mockImplementation(async () => 'digital marketing');
  h.create.mockReset();
  let step = 0;
  h.create.mockImplementation(async () => (++step === 1
    ? reply([{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu1', name: 'find_opportunities', input: { query: 'digital marketing' } }, { type: 'tool_use', id: 'tu2', name: 'search_contractors', input: { keyword: 'Ridgeline' } }], 'tool_use')
    : reply([{ type: 'text', text: 'Start with the Navy recruiting campaign ($1.2M awarded so far).' }], 'end_turn')));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    openaiCalls.push(String(url));
    const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
    for (const t of ((body.tools as Array<{ function?: { name?: string } }>) || [])) openaiTools.push(String(t.function?.name));
    for (const m of ((body.messages as Array<{ role?: string; content?: unknown }>) || [])) if (m.role === 'system') openaiSystems.push(String(m.content));
    return isPlannerCall(body) ? plannerResponse([]) : answerStream(['Existing path answer.']);
  }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function ask(message: string): Promise<SseEvent[]> {
  const { POST } = await import('./route');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return withinMs(readSse(await POST(chatRequest({ message, email: EMAIL }) as any)), 5000, 'chat stream');
}
const text = (ev: SseEvent[]) => ev.filter((e) => e.type === 'token').map((e) => (e as { content: string }).content).join('');
const flagOn = () => { process.env.ASK_MINDY_RESEARCH_MODE = 'true'; process.env.ASK_MINDY_RESEARCH_MODE_ALLOWLIST = EMAIL; };
const savedTrace = async () => { await new Promise((r) => setTimeout(r, 20)); return (h.inserts.find((r) => r.role === 'assistant') as { trace?: Record<string, unknown> } | undefined)?.trace; };

// The route's first import is slow (~5 s); load it once here so no test's 5 s stream limit pays for it.
beforeAll(async () => { await import('./route'); }, 60_000);

const NOTICE = 'cut off at the length limit and is incomplete';

describe('research mode: a reply cut off at max_tokens', () => {
  it('final step: the answer keeps its text, ends with the incomplete notice, and is traced + reported', async () => {
    flagOn();
    let step = 0;
    h.create.mockImplementation(async () => (++step === 1
      ? reply([{ type: 'tool_use', id: 'tu1', name: 'find_opportunities', input: { query: 'digital marketing' } }], 'tool_use')
      : reply([{ type: 'text', text: 'Start with the Navy recruiting campaign ($1.2M awarded so far). Then' }], 'max_tokens')));
    const ev = await ask(Q);
    expect(text(ev)).toContain('Start with the Navy recruiting campaign ($1.2M awarded so far). Then');
    expect(text(ev).trim().endsWith('_(This response was cut off at the length limit and is incomplete.)_')).toBe(true);
    expect(await savedTrace()).toMatchObject({ engine: 'research_mode', truncated: true });
    expect(reported).toEqual([expect.objectContaining({ site: 'ask_mindy.research', handling: 'notice' })]);
  });

  it('control: a complete final step carries no notice', async () => {
    flagOn();
    const ev = await ask(Q);
    expect(text(ev)).not.toContain(NOTICE);
    expect(reported).toEqual([]);
  });

  it('figure rewrite cut off: the original answer (with its disclosure) is kept, never the partial rewrite', async () => {
    flagOn();
    let step = 0;
    h.create.mockImplementation(async () => (++step === 1
      ? reply([{ type: 'text', text: 'The award is $9.9M, and the Navy renews it in June.' }], 'end_turn')
      : reply([{ type: 'text', text: 'The award' }], 'max_tokens')));
    const ev = await ask(Q);
    expect(h.create).toHaveBeenCalledTimes(2); // answer + one rewrite
    expect(text(ev)).toContain('The award is $9.9M, and the Navy renews it in June.');
    expect(await savedTrace()).toMatchObject({ figure_check: { untraceable: ['$9.9M'], disclosed: true } });
    expect(reported).toEqual([expect.objectContaining({ site: 'ask_mindy.research.figure_rewrite', handling: 'fallback' })]);
  });

  it('claim rewrite cut off: the grounded answer is kept and the correction still leads', async () => {
    flagOn();
    vi.stubEnv('ASK_MINDY_CLAIM_GUARD', 'true');
    vi.stubEnv('ASK_MINDY_CLAIM_GUARD_ALLOWLIST', EMAIL);
    h.runMcpTool.mockImplementation(async (name: string) => ({ result: { ok: true, grounded: true, tool: name, contracts: [{ piid: '36C24827C0008', set_aside_type: 'NO SET ASIDE USED.' }] }, credits: 0 }));
    let step = 0;
    h.create.mockImplementation(async () => {
      step++;
      if (step === 1) return reply([{ type: 'tool_use', id: 'tu1', name: 'get_expiring_contracts', input: { naics: '561720' } }], 'tool_use');
      if (step === 2) return reply([{ type: 'text', text: 'Pitch 36C24827C0008: it was set aside for SDVOSBs.' }], 'end_turn');
      return reply([{ type: 'text', text: 'Pitch 36C2' }], 'max_tokens');
    });
    const ev = await ask('Where should an SDVOSB team at the VA?');
    expect(h.create).toHaveBeenCalledTimes(3);
    expect(text(ev)).toMatch(/^Correction to the answer below, from the records:\n- 36C24827C0008 was not set aside for SDVOSB/);
    expect(text(ev)).toContain('Pitch 36C24827C0008: it was set aside for SDVOSBs.');
    expect(text(ev)).not.toMatch(/Pitch 36C2$/m);
    expect(reported).toEqual([expect.objectContaining({ site: 'ask_mindy.research.claim_rewrite', handling: 'fallback' })]);
    vi.unstubAllEnvs();
  });
});

describe('Claude planner: a tool call cut off at max_tokens is not run', () => {
  const anthropic = { reply: {} as Record<string, unknown>, calls: 0 };
  beforeEach(() => {
    anthropic.calls = 0;
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true');
    vi.stubEnv('ANTHROPIC_API_KEY', 'ak');
    const orig = globalThis.fetch as unknown as (u: string, i: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      if (!String(u).includes('api.anthropic.com')) return orig(String(u), init);
      anthropic.calls++;
      return new Response(JSON.stringify(anthropic.reply), { status: 200 });
    }));
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('stop_reason max_tokens inside tool_use: the partial input never runs; the OpenAI planner answers; reported', async () => {
    anthropic.reply = { content: [{ type: 'tool_use', id: 'tu1', name: 'find_opportunities', input: { query: 'digi' } }], stop_reason: 'max_tokens', usage: { input_tokens: 10, output_tokens: 1024 } };
    const ev = await ask(Q);
    expect(anthropic.calls).toBe(1);
    expect(h.runMcpTool).not.toHaveBeenCalled(); // the OpenAI planner (mocked) plans no tool
    expect(openaiCalls.some((u) => u.includes('api.openai.com'))).toBe(true);
    expect(text(ev)).toContain('Existing path answer.');
    expect(reported).toEqual([expect.objectContaining({ site: 'ask_mindy.planner', handling: 'next_provider', model: expect.any(String) })]);
  });

  it('control: a complete Claude tool call runs', async () => {
    anthropic.reply = { content: [{ type: 'tool_use', id: 'tu1', name: 'find_opportunities', input: { query: 'digital marketing' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 20 } };
    await ask(Q);
    expect(h.runMcpTool).toHaveBeenCalled();
    expect(reported).toEqual([]);
  });
});

// #3424: trace_usage (preview / trace accounts only) must never understate a turn's cost. A failed request that may
// still have been billed is priced or marked unknown; the customer's answer is unchanged.
const lastTraceUsage = (ev: SseEvent[]) => ev.filter((e) => e.type === 'trace_usage').pop() as Record<string, any> | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('trace_usage: a failed planner attempt that may have been billed is never dropped from the planner usage', () => {
  const anthropic = { respond: (): Promise<Response> => Promise.reject(new Error('unset')), calls: 0 };
  beforeEach(() => {
    anthropic.calls = 0;
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true');
    vi.stubEnv('ANTHROPIC_API_KEY', 'ak');
    vi.stubEnv('ASK_MINDY_TRACE_ACCOUNTS', EMAIL);
    const orig = globalThis.fetch as unknown as (u: string, i: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      if (!String(u).includes('api.anthropic.com')) return orig(String(u), init);
      anthropic.calls++;
      return anthropic.respond();
    }));
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('Claude planner cut off (billed), then the OpenAI planner answers: the planner usage is unpriced, never the OpenAI call alone', async () => {
    anthropic.respond = async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', id: 'tu1', name: 'find_opportunities', input: { query: 'digi' } }], stop_reason: 'max_tokens', usage: { input_tokens: 10, output_tokens: 1024 } }), { status: 200 });
    const ev = await ask(Q);
    expect(anthropic.calls).toBe(1);
    expect(text(ev)).toContain('Existing path answer.');
    const planner = lastTraceUsage(ev)?.planner;
    expect(planner).toMatchObject({ provider: 'openai', usage: null });
    expect(planner.calls).toEqual([expect.objectContaining({ completion_tokens: 1024, finish_reason: 'max_tokens' }), expect.objectContaining({ completion_tokens: 5 })]);
  });

  it('Claude planner timed out (no usage, may be billed), then the OpenAI planner answers: the planner usage is unpriced', async () => {
    anthropic.respond = async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
    const ev = await ask(Q);
    expect(text(ev)).toContain('Existing path answer.');
    expect(lastTraceUsage(ev)?.planner).toMatchObject({ provider: 'openai', usage: null });
  });

  it('control: Claude planner refused with an HTTP error (not billed): the OpenAI planner usage is the whole planner cost', async () => {
    anthropic.respond = async () => new Response('{"error":{"type":"overloaded_error"}}', { status: 529 });
    const ev = await ask(Q);
    expect(text(ev)).toContain('Existing path answer.');
    expect(lastTraceUsage(ev)?.planner).toMatchObject({ provider: 'openai', usage: { prompt_tokens: 10, completion_tokens: 5 } });
    // Timing marks (luna-low train run 2026-12-15): each planner call, then the answer request and its first token.
    const timings = lastTraceUsage(ev)?.timings;
    expect(timings.planner_calls.map((c: { ok: boolean }) => c.ok)).toEqual([false, true]);
    for (const c of timings.planner_calls) expect(c.ms).toBeGreaterThanOrEqual(0);
    expect(timings.answer_request_ms).toBeGreaterThanOrEqual(timings.planner_calls[1].start_ms);
    expect(timings.first_model_token_ms).toBeGreaterThanOrEqual(timings.answer_request_ms);
  });
});

describe('trace_usage: a failed research rewrite that may have been billed marks the per-request list incomplete', () => {
  beforeEach(() => { vi.stubEnv('ASK_MINDY_TRACE_ACCOUNTS', EMAIL); });
  afterEach(() => { vi.unstubAllEnvs(); });
  const timeout = () => Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' });
  const refused = () => Object.assign(new Error('400 credit_balance_too_low'), { status: 400 });
  const figureTurn = (fail: () => Error) => {
    let step = 0;
    h.create.mockImplementation(async () => {
      if (++step === 1) return reply([{ type: 'text', text: 'The award is $9.9M, and the Navy renews it in June.' }], 'end_turn');
      throw fail();
    });
  };

  it('figure rewrite timed out: requests is omitted (incomplete); the answer and its disclosure are unchanged', async () => {
    flagOn(); figureTurn(timeout);
    const ev = await ask(Q);
    expect(h.create).toHaveBeenCalledTimes(2);
    expect(text(ev)).toContain('The award is $9.9M, and the Navy renews it in June.');
    const answer = lastTraceUsage(ev)?.answer;
    expect(answer?.usage).toBeNull();
    expect(answer).not.toHaveProperty('requests');
    const event = lastTraceUsage(ev) as unknown as Record<string, unknown>;
    expect(turnUsage([event]).unpriced_steps).toBeGreaterThan(0);
  });

  it('control: figure rewrite refused with an HTTP error (not billed): requests lists the one billed request', async () => {
    flagOn(); figureTurn(refused);
    const ev = await ask(Q);
    expect(h.create).toHaveBeenCalledTimes(2);
    expect(lastTraceUsage(ev)?.answer?.requests).toEqual([expect.objectContaining({ prompt_tokens: 100, completion_tokens: 50 })]);
  });

  it.each([['timed out', timeout, false], ['refused with an HTTP error', refused, true]] as const)('claim rewrite %s: the per-request list is kept or marked incomplete; the correction still leads', async (_label, fail, complete) => {
    flagOn();
    vi.stubEnv('ASK_MINDY_CLAIM_GUARD', 'true');
    vi.stubEnv('ASK_MINDY_CLAIM_GUARD_ALLOWLIST', EMAIL);
    h.runMcpTool.mockImplementation(async (name: string) => ({ result: { ok: true, grounded: true, tool: name, contracts: [{ piid: '36C24827C0008', set_aside_type: 'NO SET ASIDE USED.' }] }, credits: 0 }));
    let step = 0;
    h.create.mockImplementation(async () => {
      step++;
      if (step === 1) return reply([{ type: 'tool_use', id: 'tu1', name: 'get_expiring_contracts', input: { naics: '561720' } }], 'tool_use');
      if (step === 2) return reply([{ type: 'text', text: 'Pitch 36C24827C0008: it was set aside for SDVOSBs.' }], 'end_turn');
      throw fail();
    });
    const ev = await ask('Where should an SDVOSB team at the VA?');
    expect(h.create).toHaveBeenCalledTimes(3);
    expect(text(ev)).toMatch(/^Correction to the answer below, from the records:\n- 36C24827C0008 was not set aside for SDVOSB/);
    const answer = lastTraceUsage(ev)?.answer;
    if (complete) expect(answer?.requests).toHaveLength(2);
    else {
      expect(answer).not.toHaveProperty('requests');
      expect(answer?.usage).toBeNull();
      expect(turnUsage([lastTraceUsage(ev) as unknown as Record<string, unknown>]).unpriced_steps).toBeGreaterThan(0);
    }
  });
});

describe('the spending hold on a research turn (Codex on #3666 at aef8ee733)', () => {
  const timeout = () => Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' });
  const refused = () => Object.assign(new Error('400 credit_balance_too_low'), { status: 400 });
  // The hold is released (or kept) once the turn's cost saves settle, after the stream closes.
  const settled = () => new Promise((r) => setTimeout(r, 100));
  const figureTurn = (fail: () => Error) => {
    let step = 0;
    h.create.mockImplementation(async () => {
      if (++step === 1) return reply([{ type: 'text', text: 'The award is $9.9M, and the Navy renews it in June.' }], 'end_turn');
      throw fail();
    });
  };

  it('a figure rewrite lost without a response is logged with an unknown cost, which keeps the hold', async () => {
    flagOn(); figureTurn(timeout);
    await ask(Q); await settled();
    expect(h.saves).toEqual(expect.arrayContaining(['research_mode', 'research_mode_figure_rewrite_failed']));
    expect(h.releases).toBe(0);
  });

  it('control: a figure rewrite refused with an HTTP error (not billed) releases the hold', async () => {
    flagOn(); figureTurn(refused);
    await ask(Q); await settled();
    expect(h.saves).not.toContain('research_mode_figure_rewrite_failed');
    expect(h.releases).toBe(1);
  });

  it('a claim rewrite lost without a response is logged with an unknown cost, which keeps the hold', async () => {
    flagOn();
    vi.stubEnv('ASK_MINDY_CLAIM_GUARD', 'true');
    vi.stubEnv('ASK_MINDY_CLAIM_GUARD_ALLOWLIST', EMAIL);
    h.runMcpTool.mockImplementation(async (name: string) => ({ result: { ok: true, grounded: true, tool: name, contracts: [{ piid: '36C24827C0008', set_aside_type: 'NO SET ASIDE USED.' }] }, credits: 0 }));
    let step = 0;
    h.create.mockImplementation(async () => {
      step++;
      if (step === 1) return reply([{ type: 'tool_use', id: 'tu1', name: 'get_expiring_contracts', input: { naics: '561720' } }], 'tool_use');
      if (step === 2) return reply([{ type: 'text', text: 'Pitch 36C24827C0008: it was set aside for SDVOSBs.' }], 'end_turn');
      throw timeout();
    });
    await ask('Where should an SDVOSB team at the VA?'); await settled();
    vi.unstubAllEnvs();
    expect(h.saves).toContain('research_mode_claim_rewrite_failed');
    expect(h.releases).toBe(0);
  });

  it('a research loop that loses a request after a priced step keeps the hold (its measured cost is still logged)', async () => {
    flagOn();
    let step = 0;
    h.create.mockImplementation(async () => {
      if (++step === 1) return reply([{ type: 'tool_use', id: 'tu1', name: 'find_opportunities', input: { query: 'digital marketing' } }], 'tool_use');
      throw timeout();
    });
    await ask(Q); await settled();
    // runResearchLoop returns what it gathered (research_mode) or throws (research_mode_failed); either row lists a lost request.
    const row = h.inserts.find((r) => r.job === 'research_mode' || r.job === 'research_mode_failed');
    expect(row?.cost_usd).toBeGreaterThan(0);
    expect(h.releases).toBe(0);
  });

  it('a research loop refused before any request ran (HTTP 529 on step 1) releases the hold: nothing was billed (Gemini on #3613 at ab9c88ce3)', async () => {
    flagOn();
    h.create.mockImplementation(async () => { throw Object.assign(new Error('529 overloaded'), { status: 529 }); });
    await ask(Q); await settled();
    expect(h.saves).toContain('research_mode_failed');
    expect(h.releases).toBe(1);
  });

  it('control: a tool that throws is caught by the executor, so the priced step is still logged with its cost', async () => {
    flagOn();
    h.runMcpTool.mockImplementation(async () => { throw new Error('executor crashed'); });
    let step = 0;
    h.create.mockImplementation(async () => {
      if (++step === 1) return reply([{ type: 'tool_use', id: 'tu1', name: 'find_opportunities', input: { query: 'digital marketing' } }], 'tool_use');
      return reply([{ type: 'text', text: 'Done.' }], 'end_turn');
    });
    await ask(Q); await settled();
    const row = h.inserts.find((r) => r.job === 'research_mode' || r.job === 'research_mode_failed');
    expect(row?.cost_usd).toBeGreaterThan(0);
  });

  it('control: a research turn whose every request is measured releases the hold once', async () => {
    flagOn();
    await ask(Q); await settled();
    expect(h.saves).toContain('research_mode');
    expect(h.releases).toBe(1);
  });
});

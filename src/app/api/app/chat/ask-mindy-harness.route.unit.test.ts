/**
 * Harness v2 in research mode, through the real chat route (Eric 2026-12-12). Harness copied from
 * ask-mindy-research-mode.route.unit.test.ts. Flag off: the research turn is unchanged. Flag on, on a preview, for an
 * allowlisted account: the harness model, the requirements in the per-turn system part, and the harness trace.
 * Production runs it only with ASK_MINDY_HARNESS_PRODUCTION set (allowlist or all); without it, whatever the flag says, never.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { plannerResponse, answerStream, isPlannerCall, readSse, chatRequest, withinMs, type SseEvent } from './__fixtures__/route-harness';
import { RESEARCH_UNAVAILABLE_MESSAGE } from '@/lib/ask-mindy/research-mode';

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
vi.mock('@/lib/llm/usage-cost', () => ({ isUserOverBudget: vi.fn(async () => h.overBudget), recordLlmUsage: vi.fn(async () => {}) }));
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

const ENV_KEYS = ['OPENAI_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'ASK_MINDY_TRACE_EVENTS', 'VERCEL_ENV', 'ASK_MINDY_RESEARCH_EFFORT', 'ASK_MINDY_INTELLIGENCE_GATE', 'ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST', 'ASK_MINDY_RESEARCH_MODE', 'ASK_MINDY_RESEARCH_MODE_ALLOWLIST', 'ASK_MINDY_RESEARCH_MODEL', 'VAULT_GENERATED_FILES', 'ASK_MINDY_HARNESS', 'ASK_MINDY_HARNESS_ALLOWLIST', 'ASK_MINDY_HARNESS_MODEL', 'ASK_MINDY_HARNESS_EFFORT', 'ASK_MINDY_TRACE_ACCOUNTS'] as const;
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
  openaiCalls.length = 0; openaiTools.length = 0; openaiSystems.length = 0; h.inserts.length = 0; h.overBudget = false; h.capUsed = 0; h.afterFns.length = 0; h.genOpts = null;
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

beforeAll(async () => { await import('./route'); }, 60_000);

const firstRequest = () => h.create.mock.calls[0][0] as { model: string; system: Array<{ text: string }>; output_config?: unknown };
const harnessOn = (vercelEnv = 'preview') => {
  flagOn();
  process.env.ASK_MINDY_HARNESS = 'true';
  process.env.ASK_MINDY_HARNESS_ALLOWLIST = EMAIL;
  process.env.VERCEL_ENV = vercelEnv;
};

describe('harness v2 in the research route', () => {
  it('flag off: the research model, no requirements, no harness trace', async () => {
    flagOn();
    await ask(Q);
    expect(firstRequest().model).toBe('claude-opus-5-5');
    expect(JSON.stringify(firstRequest().system)).not.toContain('minimum evidence requirements');
    expect(firstRequest().output_config).toEqual({ effort: 'high' });
    expect((await savedTrace())?.harness).toBeUndefined();
  });

  it('flag on, preview, allowlisted: the Haiku default, requirements + depth method per turn, no effort, harness trace', async () => {
    harnessOn();
    await ask(Q);
    const req = firstRequest();
    expect(req.model).toBe('claude-haiku-5-5');
    expect(req.system[0].text).not.toContain('minimum evidence requirements'); // the cached prefix is unchanged
    expect(req.system[1].text).toContain("Mindy's minimum evidence requirements for this question");
    expect(req.system[1].text).toContain('Research method:');
    expect(req).not.toHaveProperty('output_config');
    expect(await savedTrace()).toMatchObject({ engine: 'research_mode', model: 'claude-haiku-5-5', harness: { type: expect.any(String), model: 'claude-haiku-5-5' } });
  });

  it('the same flag on PRODUCTION does nothing', async () => {
    harnessOn('production');
    await ask(Q);
    expect(firstRequest().model).toBe('claude-opus-5-5');
    expect((await savedTrace())?.harness).toBeUndefined();
  });

  it('flag on but not allowlisted: unchanged', async () => {
    harnessOn();
    process.env.ASK_MINDY_HARNESS_ALLOWLIST = 'someone-else@govcongiants.com';
    await ask(Q);
    expect(firstRequest().model).toBe('claude-opus-5-5');
  });
});

/**
 * Per-request usage in the research trace (#3372, Codex: a summed usage cannot be priced for a model with a
 * long-context tier). Trace-only: an untraced turn's stream must stay byte-identical. The snapshot below was recorded
 * on #3355's head d97f00fb, before this change.
 */
describe('research trace_usage carries each request\'s usage (trace only)', () => {
  const stable = (ev: SseEvent[]) => JSON.stringify(ev, (k, v) => (k === 'sessionId' || k === 'session_id' || k === 'turnId' || (k === 'id' && typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v)) ? '<id>' : v));

  // Source timestamps (and the ledger signature over them) come from the clock: freeze Date only, timers stay real.
  const FROZEN = new Date('2031-03-04T05:06:07.000Z');
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(FROZEN); });
  afterEach(() => { vi.useRealTimers(); });

  it('untraced turn: the visible stream is byte-identical to before the change', async () => {
    flagOn();
    const ev = await ask(Q);
    expect(ev.some((e) => e.type === 'trace_usage')).toBe(false);
    expect(stable(ev)).toMatchSnapshot('untraced research stream');
  });

  it('untraced turn with the harness on (preview, allowlisted): byte-identical too', async () => {
    harnessOn();
    const ev = await ask(Q);
    expect(ev.some((e) => e.type === 'trace_usage')).toBe(false);
    expect(stable(ev)).toMatchSnapshot('untraced harness stream');
  });

  it('traced turn: one entry per model request, in order, beside the unchanged sum', async () => {
    flagOn();
    process.env.ASK_MINDY_TRACE_ACCOUNTS = EMAIL;
    const ev = await ask(Q);
    const tu = ev.find((e) => e.type === 'trace_usage') as unknown as { answer: { usage: Record<string, number>; requests?: Array<Record<string, number>> } };
    expect(tu.answer.requests).toEqual([
      { prompt_tokens: 100, completion_tokens: 50, cached_input_tokens: 0, cache_write_tokens: 0 },
      { prompt_tokens: 100, completion_tokens: 50, cached_input_tokens: 0, cache_write_tokens: 0 },
    ]);
    expect(tu.answer.usage).toMatchObject({ prompt_tokens: 200, completion_tokens: 100 });
  });

  it('a 100k+ multi-request Haiku turn is priced per request (Codex\'s example: $0.013), not as one long-tier request', async () => {
    flagOn();
    process.env.ASK_MINDY_TRACE_ACCOUNTS = EMAIL;
    process.env.ASK_MINDY_RESEARCH_MODEL = 'claude-haiku-5-5';
    const big = (content: Block[], stop: string) => ({ content, stop_reason: stop, usage: { input_tokens: 60_000, output_tokens: 1_000 } });
    let step = 0;
    h.create.mockImplementation(async () => (++step === 1
      ? big([{ type: 'tool_use', id: 'tu1', name: 'find_opportunities', input: { query: 'digital marketing' } }], 'tool_use')
      : big([{ type: 'text', text: 'Start with the Navy recruiting campaign ($1.2M awarded so far).' }], 'end_turn')));
    const ev = await ask(Q);
    const tu = ev.find((e) => e.type === 'trace_usage') as unknown as { answer: { model: string; usage: never; requests?: never[] } };
    expect(tu.answer.model).toBe('claude-haiku-5-5');
    const { costOf } = await vi.importActual<typeof import('@/lib/llm/usage-cost')>('@/lib/llm/usage-cost');
    expect(tu.answer.requests).toHaveLength(2);
    const perRequest = (tu.answer.requests ?? []).reduce((a, r) => a + costOf('claude-haiku-5-5', r), 0);
    expect(perRequest).toBeCloseTo(0.013, 5);
    // What the sum alone would have been charged: every token at the long-context rate.
    expect(costOf('claude-haiku-5-5', tu.answer.usage)).toBeCloseTo(0.065, 5);
  });
});

describe('harness: research tool calls carry no industry code the customer did not type (P9 study)', () => {
  const withCodeCall = () => {
    let step = 0;
    h.create.mockReset();
    h.create.mockImplementation(async () => (++step === 1
      ? reply([{ type: 'tool_use', id: 'tu1', name: 'search_past_contracts', input: { keyword: 'janitorial', naics: '561720,561210', state: 'GA' } }], 'tool_use')
      : reply([{ type: 'text', text: 'Start with the Navy recruiting campaign ($1.2M awarded so far).' }], 'end_turn')));
  };
  const argsSent = () => {
    const call = h.runMcpTool.mock.calls.find((c) => c[0] === 'search_past_contracts');
    return JSON.stringify(call?.slice(1) ?? null);
  };

  it('harness on: an untyped code is dropped and the drop is noted', async () => {
    harnessOn();
    withCodeCall();
    await ask('Who cleans federal offices in Georgia? I do janitorial.');
    expect(argsSent()).toContain('janitorial');
    expect(argsSent()).not.toContain('561720');
    expect(argsSent()).not.toContain('561210');
    expect((await savedTrace())?.args_dropped).toEqual(['search_past_contracts:naics:561720', 'search_past_contracts:naics:561210']);
  });

  it('harness on: a code the customer typed is kept', async () => {
    harnessOn();
    withCodeCall();
    await ask('Who has NAICS 561720 janitorial work in Georgia?');
    expect(argsSent()).toContain('561720');
    expect(argsSent()).not.toContain('561210');
  });

  it('harness on: a NAICS prefix the customer typed keeps the six-digit code under it (Codex P2)', async () => {
    harnessOn();
    withCodeCall();
    await ask('Who has NAICS 5617 janitorial work in Georgia?');
    expect(argsSent()).toContain('561720');
    expect(argsSent()).not.toContain('561210');
  });

  it('harness on: a prefix typed in an earlier message still counts on a follow-up (Codex P2)', async () => {
    harnessOn();
    withCodeCall();
    const { POST } = await import('./route');
    const history = [{ role: 'user', content: 'Find work under NAICS 5617' }, { role: 'assistant', content: 'Here is what I found.' }];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await withinMs(readSse(await POST(chatRequest({ message: 'Now show that same industry in Georgia', email: EMAIL, history }) as any)), 5000, 'chat stream');
    expect(argsSent()).toContain('561720');
    expect(argsSent()).not.toContain('561210');
  });

  it('harness off: the call is unchanged', async () => {
    flagOn();
    withCodeCall();
    await ask('Who cleans federal offices in Georgia? I do janitorial.');
    expect(argsSent()).toContain('561720,561210');
    expect((await savedTrace())?.args_dropped).toBeUndefined();
  });
});

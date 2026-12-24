/**
 * Standard chat on Claude (PR #3613 follow-up, Eric 2026-12-24): the planner's cached system block was written on
 * every question and never read (11:05Z trace: cache_write 56,135, cache_read 0), because it began with TODAY and held
 * the account's company profile. A different user could never read it, and the same user could not read it the next
 * day. The cached block must be the same bytes for every account and every day; the date and the profile still reach
 * the model, in the system text after the cache point.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { plannerResponse, answerStream, isPlannerCall, readSse, chatRequest, withinMs, type SseEvent } from './__fixtures__/route-harness';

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
// Each account has its own saved company profile, so the profile text differs per user.
vi.mock('@/lib/proposal/loaders', () => ({
  loadBidderProfile: async () => ({}),
  loadBidderProfileResult: async (email: string) => ({ status: 'ok' as const, profile: { companyName: email.startsWith('ann') ? 'Annex Janitorial LLC' : 'Brightway Facility Services' } }),
  formatProfileForPrompt: (p: { companyName?: string }) => (p.companyName ? `Company: ${p.companyName}` : ''),
}));
vi.mock('@/lib/llm/usage-cost', () => ({ isUserOverBudget: vi.fn(async () => h.overBudget), recordLlmUsage: vi.fn(async () => {}) }));
// The monthly spending ceiling (spend-ceiling.ts) reads the same month spend; mirror this file's budget state.
vi.mock('@/lib/llm/spend-ceiling', async (orig) => ({ ...(await orig<typeof import('@/lib/llm/spend-ceiling')>()), spendCeilingState: vi.fn(async () => (h.overBudget ? 'over' as const : 'under' as const)) }));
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

const ENV_KEYS = ['OPENAI_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'ASK_MINDY_TRACE_EVENTS', 'VERCEL_ENV', 'ASK_MINDY_RESEARCH_MODE', 'ASK_MINDY_RESEARCH_MODE_ALLOWLIST', 'ASK_MINDY_INTELLIGENCE_GATE', 'ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST', 'ASK_MINDY_RULES_LAYER'] as const;
const saved: Record<string, string | undefined> = {};
type SysBlock = { type: string; text: string; cache_control?: { type: string } };
type PlannerBody = { system: SysBlock[]; tools: unknown[] };
const plannerBodies: PlannerBody[] = [];
const ANN = 'ann@example.com';
const BEN = 'ben@example.com';
const Q = 'What open janitorial opportunities are there in Georgia?';

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'srk-test';
  for (const k of ENV_KEYS.slice(2)) delete process.env[k];
  vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true');
  vi.stubEnv('ANTHROPIC_API_KEY', 'ak');
  plannerBodies.length = 0; h.inserts.length = 0; h.overBudget = false; h.capUsed = 0; h.afterFns.length = 0; h.genOpts = null;
  h.runMcpTool.mockReset();
  h.runMcpTool.mockImplementation(async (name: string) => ({ result: { ok: true, grounded: true, tool: name, note: 'no rows' }, credits: 0 }));
  h.extract.mockReset(); h.extract.mockImplementation(async () => 'janitorial');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
    if (String(url).includes('api.anthropic.com')) {
      plannerBodies.push(body as unknown as PlannerBody);
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Nothing to search.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200 });
    }
    return isPlannerCall(body) ? plannerResponse([]) : answerStream(['Answer.']);
  }));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function ask(email: string, at: string): Promise<{ events: SseEvent[]; planner: PlannerBody }> {
  vi.setSystemTime(new Date(at));
  const before = plannerBodies.length;
  const { POST } = await import('./route');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const events = await withinMs(readSse(await POST(chatRequest({ message: Q, email }) as any)), 5000, 'chat stream');
  expect(plannerBodies.length).toBeGreaterThan(before);
  return { events, planner: plannerBodies[before] };
}
const cached = (b: PlannerBody) => b.system.filter((s) => s.cache_control);
const afterCachePoint = (b: PlannerBody) => b.system.slice(b.system.findIndex((s) => s.cache_control) + 1).map((s) => s.text).join('\n');

beforeAll(async () => { await import('./route'); }, 60_000);

describe('Claude planner: the cached system block is the same for every account and every day', () => {
  it('two accounts on two days send byte-identical cached text, with no date and no company profile in it', async () => {
    const a = await ask(ANN, '2026-12-24T15:00:00Z');
    const b = await ask(BEN, '2026-12-26T15:00:00Z');
    expect(cached(a.planner)).toHaveLength(1);
    expect(cached(b.planner)).toHaveLength(1);
    const textA = cached(a.planner)[0].text;
    expect(textA).not.toContain('2026-12-24');
    expect(textA).not.toContain('Annex Janitorial');
    expect(cached(b.planner)[0].text).toBe(textA);
  });

  it('the date and the profile still reach the planner, after the cache point', async () => {
    const a = await ask(ANN, '2026-12-24T15:00:00Z');
    const rest = afterCachePoint(a.planner);
    expect(rest).toContain('TODAY: 2026-12-24');
    expect(rest).toContain('Company: Annex Janitorial LLC');
    expect(rest).toContain('USER PROFILE');
  });

  it('control: the same question twice offers the same tools, byte for byte (tools render before the cache point)', async () => {
    const a = await ask(ANN, '2026-12-24T15:00:00Z');
    const b = await ask(ANN, '2026-12-24T15:01:00Z');
    expect(JSON.stringify(b.planner.tools)).toBe(JSON.stringify(a.planner.tools));
  });
});

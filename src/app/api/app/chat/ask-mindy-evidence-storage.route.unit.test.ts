/**
 * Quality-sample evidence at WRITE time (option A, HIGH data policy), through the real chat route. Harness copied from
 * ask-mindy-b2.route.unit.test.ts. The persisted trace carries tool evidence ONLY for an eligible owner (internal,
 * listed test, free plan) on a turn that touched no business information; a paid customer's turn never stores it.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { CUSTOMER_ERROR_MESSAGES } from '@/lib/chat/customer-errors';

let ME = 'pro@example.com';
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
const written: Array<Record<string, unknown>> = [];

vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: async (_r: unknown, email: string) => ({ authenticated: true, email }) }));
const access = vi.hoisted(() => ({ paid: new Set<string>() }));
vi.mock('@/lib/access/resolve-access', () => ({
  hasProAccess: async () => true,
  resolveAccessTriState: async (e: string) => (access.paid.has(e) ? { level: 'pro', source: 'stripe', trialEndsAt: null } : { level: 'free', source: 'free', trialEndsAt: null }),
}));
const scopeState = vi.hoisted(() => ({ kind: 'own' as 'own' | 'client' | 'unavailable' }));
vi.mock('@/lib/chat/chat-acting-scope', async (orig) => ({
  ...(await orig<object>()),
  resolveChatActingScope: async (email: string) =>
    scopeState.kind === 'client' ? { kind: 'client', email, workspaceId: 'ws-1', vaultEmail: 'client-ws@customer.invalid' }
      : scopeState.kind === 'unavailable' ? { kind: 'unavailable', email } : { kind: 'own', email },
}));
vi.mock('@/lib/mcp/payer', () => ({ resolvePayer: async () => ({ kind: 'personal' }) }));
vi.mock('@/lib/access/current-plan', () => ({ resolvePlan: async () => 'free' }));
const profile = { block: '' };
vi.mock('@/lib/proposal/loaders', () => ({ loadBidderProfile: async () => null, loadBidderProfileResult: async () => ({ status: 'empty' as const, profile: {} }), formatProfileForPrompt: () => profile.block }));
vi.mock('@/lib/llm/usage-cost', () => ({ isUserOverBudget: async () => budget.over, recordLlmUsage: async () => {} }));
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
  q.update = (row: Record<string, unknown>) => { written.push(row); return { eq: async () => ({ error: null }) }; };
  q.insert = async (row: unknown) => { for (const r of Array.isArray(row) ? row : [row]) written.push(r as Record<string, unknown>); return { error: null }; };
  q.maybeSingle = async () => ({ data: null, error: null });
  // A clean read (no private-docs marker on this session), so the route does not fail closed on it.
  q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
  return q;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => builder() }) }));
const privateMarker = vi.hoisted(() => ({ on: false }));
vi.mock('@vercel/kv', () => ({ kv: { get: async () => (privateMarker.on ? '1' : null), set: async () => 'OK' } }));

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

// The route's first import is slow (~5 s); load it once so no test pays it.
beforeAll(async () => { await import('./route'); }, 60_000);

const assistantTrace = async () => {
  await new Promise((r) => setTimeout(r, 30));
  const rows = written.filter((r) => r.role === 'assistant' || (r.trace && typeof r.trace === 'object'));
  return (rows.at(-1)?.trace ?? null) as Record<string, unknown> | null;
};

describe('chat route: evidence is stored only for eligible owners on non-business turns', () => {
  beforeEach(() => {
    written.length = 0;
    scopeState.kind = 'own';
    access.paid = new Set();
    state.toolContent = '{"ok":true,"results":[{"title":"Navy IT modernization"}]}';
    state.plannerCalls = [{ id: 'c1', function: { name: 'get_expiring_contracts', arguments: '{}' } }];
  });

  it('a free-plan customer on a market-data turn: the trace keeps the tool evidence (basis free_plan)', async () => {
    ME = 'free@customer.invalid';
    await ask('Which Navy IT contracts expire next year?');
    const t = await assistantTrace();
    expect(t?.evidence_basis).toBe('free_plan');
    expect(t?.evidence).toEqual(['get_expiring_contracts: {"ok":true,"results":[{"title":"Navy IT modernization"}]}']);
  });

  it('a PAID customer: no evidence is stored (evidence_skipped paid_plan)', async () => {
    ME = 'paid@customer.invalid';
    access.paid.add('paid@customer.invalid');
    await ask('Which Navy IT contracts expire next year?');
    const t = await assistantTrace();
    expect(t).not.toBeNull();
    expect(t).not.toHaveProperty('evidence');
    expect(t?.evidence_skipped).toBe('paid_plan');
    expect(JSON.stringify(written)).not.toContain('Navy IT modernization');
  });

  it('an internal owner on a turn that read the Vault: no evidence (business_info)', async () => {
    ME = 'analyst@govcongiants.com';
    state.extraOffered = ['search_my_vault'];
    state.plannerCalls = [{ id: 'c1', function: { name: 'search_my_vault', arguments: '{}' } }];
    await ask('What does my capability statement say about cyber?');
    const t = await assistantTrace();
    expect(t).not.toHaveProperty('evidence');
    expect(String(t?.evidence_skipped)).toMatch(/^business_info:tool:vault:search_my_vault/);
  });

  it('a conversation that read private documents stores no evidence for the rest of it (source:private_documents)', async () => {
    ME = 'analyst@govcongiants.com';
    privateMarker.on = true;
    await ask('Which Navy IT contracts expire next year?');
    expect((await assistantTrace())?.evidence_skipped).toBe('business_info:source:private_documents');
    privateMarker.on = false;
  });

  it.each(['client', 'unavailable'] as const)('a %s acting scope: no evidence is stored, even for an internal owner', async (kind) => {
    ME = 'analyst@govcongiants.com';
    scopeState.kind = kind;
    await ask('Which Navy IT contracts expire next year?');
    const t = await assistantTrace();
    expect(t).not.toBeNull();
    expect(t).not.toHaveProperty('evidence');
    expect(t?.evidence_skipped).toBe(`acting_scope:${kind}`);
    expect(JSON.stringify(written)).not.toContain('Navy IT modernization');
  });

  it('an internal owner on a market-data turn: evidence stored (basis internal), no plan read needed', async () => {
    ME = 'analyst@govcongiants.com';
    await ask('Which Navy IT contracts expire next year?');
    expect((await assistantTrace())?.evidence_basis).toBe('internal');
  });
});

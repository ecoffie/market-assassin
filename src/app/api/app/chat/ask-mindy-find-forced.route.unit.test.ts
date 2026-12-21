/**
 * Standard chat loop 2 (baseline 2026-12-13): a CURRENT_FIND turn forces find_opportunities on round 1, by name.
 * Before, only the OPP_INTENT regex forced a tool, so "We do commercial landscaping and want to work with the Army"
 * ran on tool_choice:auto (gpt-4o answered from memory, 0/3) and the "What about in Georgia?" follow-up called
 * get_buying_offices (0/3). Drives the REAL /api/app/chat handler with providers and tools mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ME = 'pro@example.com';

type ToolCall = { id: string; function: { name: string; arguments: string } };
const state: {
  /** Each planner invocation consumes the next queue entry (empty → no tool_calls). */
  plannerQueue: ToolCall[][];
  plannerBodies: Array<Record<string, unknown>>;
  answerBodies: Array<Record<string, unknown>>;
  executed: string[][];
  executedArgs: Array<Record<string, unknown>>;
  offered: string[][];
} = {} as never;

vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: async (_r: unknown, email: string) => ({ authenticated: true, email }) }));
vi.mock('@/lib/access/resolve-access', () => ({ hasProAccess: async () => true }));
vi.mock('@/lib/proposal/loaders', () => ({ loadBidderProfile: async () => null, loadBidderProfileResult: async () => ({ status: 'empty' as const, profile: {} }), formatProfileForPrompt: () => '' }));
vi.mock('@/lib/llm/usage-cost', () => ({ isUserOverBudget: async () => false, recordLlmUsage: async () => {} }));
vi.mock('@/lib/chat/provider-events', () => ({ recordProviderEvent: async () => {} }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));
vi.mock('@/lib/chat/tier0-tools', () => ({ makeTier0Tools: () => ({ execute: async () => ({}) }), TIER0_TOOL_DEFS: [], TIER0_TOOL_NAMES: new Set() }));

const OFFERED = [
  'lookup_solicitation',
  'get_solicitation_incumbent',
  'search_past_contracts',
  'find_capable_contractors',
  'search_federal_contacts',
  'get_solicitation_documents',
  'find_opportunities',
  'search_sam_opportunities',
];

vi.mock('@/lib/chat/chat-tool-executor', () => ({
  createChatToolExecutor: () => ({
    offeredToolDefs: () => OFFERED.map((name) => ({
      type: 'function',
      function: { name, description: name, parameters: { type: 'object', properties: {} } },
    })),
    executeRound: async (calls: ToolCall[]) => {
      state.executed.push(calls.map((c) => c.function.name));
      for (const c of calls) {
        try {
          state.executedArgs.push({ tool: c.function.name, ...JSON.parse(c.function.arguments || '{}') });
        } catch {
          state.executedArgs.push({ tool: c.function.name });
        }
      }
      return calls.map((c) => ({
        tool_call_id: c.id,
        content: JSON.stringify({ ok: true, grounded: true, tool: c.function.name }),
        argsRedacted: {},
        record: { tool: c.function.name, status: 'success', execution_id: 'x' },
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
  Object.assign(state, {
    plannerQueue: [],
    plannerBodies: [],
    answerBodies: [],
    executed: [],
    executedArgs: [],
    offered: [],
  });
  vi.stubEnv('OPENAI_API_KEY', 'ok');
  vi.stubEnv('GROQ_API_KEY', 'gk');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'srk');
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const b = JSON.parse(init.body) as Record<string, unknown>;
    if (!b.stream) {
      state.plannerBodies.push(b);
      state.offered.push(((b.tools as Array<{ function?: { name?: string } }>) ?? []).map((t) => String(t.function?.name)));
      const calls = state.plannerQueue.shift() ?? [];
      return new Response(JSON.stringify({
        choices: [{ message: { content: null, tool_calls: calls.length ? calls : undefined } }],
        usage: { prompt_tokens: 100, completion_tokens: 5 },
      }), { status: 200 });
    }
    state.answerBodies.push(b);
    return new Response(sse('Review the records above.'), { status: 200 });
  }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function ask(message: string, history: Array<{ role: string; content: string }> = []) {
  vi.resetModules();
  const { POST } = await import('./route');
  const res = await POST(new Request('https://getmindy.ai/api/app/chat', {
    method: 'POST',
    body: JSON.stringify({ email: ME, message, history }),
  }) as never);
  const raw = await res.text();
  const events = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  return { status: res.status, raw, events };
}

function tc(name: string, args: Record<string, unknown>, id?: string): ToolCall {
  return { id: id || `c_${name}`, function: { name, arguments: JSON.stringify(args) } };
}

const FIND_CHOICE = { type: 'function', function: { name: 'find_opportunities' } };

describe('CURRENT_FIND forces find_opportunities on round 1', () => {
  it('trade + buyer with no opportunity noun: round 1 is forced to find, not auto', async () => {
    state.plannerQueue = [[tc('find_opportunities', { query: 'commercial landscaping', agency: 'Army' })]];
    const { status, events } = await ask('We do commercial landscaping and want to work with the Army');
    expect(status).toBe(200);
    expect(state.plannerBodies[0].tool_choice).toEqual(FIND_CHOICE);
    expect(state.executed[0]).toEqual(['find_opportunities']);
    expect(events.some((e) => e.type === 'token')).toBe(true);
  });

  it('a short refinement inherits the find from the previous question and is forced too', async () => {
    state.plannerQueue = [[tc('find_opportunities', { query: 'commercial landscaping', agency: 'Army', states: ['GA'] })]];
    await ask('What about in Georgia?', [
      { role: 'user', content: 'We do commercial landscaping and want to work with the Army' },
      { role: 'assistant', content: 'Here is where I see the money for Army landscaping.' },
    ]);
    expect(state.plannerBodies[0].tool_choice).toEqual(FIND_CHOICE);
    expect(state.executed[0]).toEqual(['find_opportunities']);
  });

  it('only round 1 is forced: a second planner round stays auto', async () => {
    state.plannerQueue = [[tc('find_opportunities', { query: 'janitorial', agency: 'VA' })], []];
    await ask('I sell janitorial services and want to sell to the VA, and who is the contact for the top one');
    expect(state.plannerBodies[0].tool_choice).toEqual(FIND_CHOICE);
    for (const b of state.plannerBodies.slice(1)) expect(b.tool_choice).toBe('auto');
  });

  it('a recurring-delivery ask is not forced to find (re-run 2026-12-13 regression)', async () => {
    state.plannerQueue = [[]];
    await ask('Send me new HVAC bids in Texas every week');
    expect(state.plannerBodies[0].tool_choice).not.toEqual(FIND_CHOICE);
  });

  it('an alert set-up ask is forced to schedule_market_search when it is offered (re-run 2: skipped 1 of 3 on auto)', async () => {
    OFFERED.push('schedule_market_search');
    try {
      state.plannerQueue = [[tc('schedule_market_search', { query: 'HVAC', states: ['TX'], frequency: 'weekly' })]];
      await ask('Send me new HVAC bids in Texas every week');
      expect(state.plannerBodies[0].tool_choice).toEqual({ type: 'function', function: { name: 'schedule_market_search' } });
      expect(state.executed[0]).toEqual(['schedule_market_search']);
      for (const b of state.plannerBodies.slice(1)) expect(b.tool_choice).toBe('auto');
    } finally { OFFERED.pop(); }
  });

  it('an alert ask with no schedule tool offered gets the honest ALERTS note, not a forced write', async () => {
    state.plannerQueue = [[]];
    await ask('Send me new HVAC bids in Texas every week');
    expect(state.plannerBodies[0].tool_choice).not.toEqual({ type: 'function', function: { name: 'schedule_market_search' } });
    expect(JSON.stringify(state.plannerBodies[0].messages)).toContain('no alert can be created from this conversation');
  });

  const answerSystemText = () => JSON.stringify(state.answerBodies.at(-1)?.messages ?? []);

  it('tool not offered: the answer step gets only the "cannot set it up from here" note, never "offer to set it up"', async () => {
    state.plannerQueue = [[]];
    await ask('Send me new HVAC bids in Texas every week');
    const sys = answerSystemText();
    expect(sys).toContain('no alert can be created from this conversation');
    expect(sys).not.toContain('offer to set it up');
    expect(sys).not.toContain('ALERT STATUS');
  });

  it('tool offered but the planner skipped it: the answer step is told no alert was created', async () => {
    OFFERED.push('schedule_market_search');
    try {
      state.plannerQueue = [[tc('search_sam_opportunities', { keywords: 'HVAC' })]];
      await ask('Please set up an alert for drone services');
      const sys = answerSystemText();
      expect(sys).toContain('ALERT STATUS: no alert was created in this turn');
      expect(sys).not.toContain('no alert can be created from this conversation');
    } finally { OFFERED.pop(); }
  });

  it('tool offered and the alert write succeeded: no alert status note', async () => {
    OFFERED.push('schedule_market_search');
    try {
      state.plannerQueue = [[tc('schedule_market_search', { query: 'HVAC', states: ['TX'], frequency: 'weekly' })]];
      await ask('Send me new HVAC bids in Texas every week');
      expect(answerSystemText()).not.toContain('ALERT STATUS');
    } finally { OFFERED.pop(); }
  });

  it.each(['Email me the top 5 results as a list', 'Email me a draft of the outreach note', 'Send me the results as a CSV'])(
    'a one-off delivery ask never gets an alert note, with or without the schedule tool: %s', async (q) => {
      for (const withTool of [false, true]) {
        if (withTool) OFFERED.push('schedule_market_search');
        try {
          state.plannerQueue = [[]];
          state.answerBodies.length = 0;
          await ask(q);
          const sys = answerSystemText();
          expect(sys).not.toContain('ALERT STATUS');
          expect(sys).not.toContain('no alert can be created');
          expect(sys).not.toContain('offer to set it up');
        } finally { if (withTool) OFFERED.pop(); }
      }
    });

  it('a question about the previous answer is never forced to a tool, even when it names opportunities (#3487 review)', async () => {
    const history = [
      { role: 'user', content: 'We do commercial landscaping and want to work with the Army' },
      { role: 'assistant', content: 'Here is where I see the money: 1. Fort Bragg grounds maintenance ...' },
    ];
    state.plannerQueue = [[]];
    await ask('How did you rank those opportunities?', history);
    expect(state.plannerBodies[0]?.tool_choice ?? 'auto').toBe('auto');
    const offered = ((state.plannerBodies[0]?.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
    expect(offered).not.toContain('find_opportunities');
    // The same ask with a new search keeps forcing.
    state.plannerBodies.length = 0;
    state.plannerQueue = [[tc('find_opportunities', { query: 'landscaping', states: ['GA'] })]];
    await ask('How did you rank those opportunities? What about Georgia?', history);
    expect(state.plannerBodies[0].tool_choice).not.toBe('auto');
  });

  it('open-only and non-find turns are unchanged', async () => {
    state.plannerQueue = [[tc('search_sam_opportunities', { keywords: 'HVAC', state: 'TX' })]];
    await ask('Show me only open solicitations for HVAC in Texas, no recompetes');
    expect(state.plannerBodies[0].tool_choice).toBe('required');
    state.plannerBodies.length = 0;
    await ask('Hi, who are you?');
    expect(state.plannerBodies[0]?.tool_choice ?? 'auto').toBe('auto');
  });
});

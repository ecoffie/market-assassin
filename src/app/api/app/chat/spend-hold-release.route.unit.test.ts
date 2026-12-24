/**
 * The month must never dip between a turn's hold being released and its real cost being saved (coordinator,
 * 2026-12-24 13:50Z, the gap listed on #3666). Through the real route: the intelligence gate turn holds the month,
 * saves two cost rows that take 60 ms to land, and only then may release the hold. A save that fails keeps the hold
 * (it expires on its own after spend-reservation.ts RESERVATION_TTL_MS).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readSse, chatRequest, withinMs, isPlannerCall, plannerResponse, answerStream } from './__fixtures__/route-harness';
import { truncatedCall } from '@/lib/llm/truncation';

const h = vi.hoisted(() => ({
  runMcpTool: vi.fn(),
  runGate: vi.fn(),
  extract: vi.fn(),
  inserts: [] as Array<Record<string, unknown>>,
  log: [] as string[],
  saveMs: 60,
  saveOk: true,
  releases: 0,
  lifetimes: [] as Array<Promise<unknown>>,
}));

// On Vercel the function may stop once the response stream closes; after() is what keeps it alive. Each registered
// callback's promise is recorded, and it logs 'lifetime settled' when the extension ends.
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: vi.fn((task: unknown) => {
    const run = typeof task === 'function' ? (task as () => unknown)() : task;
    h.lifetimes.push(Promise.resolve(run).then(() => { h.log.push('lifetime settled'); }));
  }),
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
// A turn's real cost takes `saveMs` to land in llm_usage_log, and the save can fail (`saveOk`). It resolves the way
// recordLlmUsage does: true only for a saved row with a known cost (usageRow prices it).
vi.mock('@/lib/llm/usage-cost', async (orig) => {
  const real = await orig<typeof import('@/lib/llm/usage-cost')>();
  return {
    ...real,
    isUserOverBudget: vi.fn(async () => false),
    recordLlmUsage: vi.fn(async (p: import('@/lib/llm/usage-cost').RecordLlmUsageParams) => {
      const label = p.job ?? p.tool;
      h.log.push(`save start ${label}`);
      await new Promise((r) => setTimeout(r, h.saveMs));
      h.log.push(`save ${h.saveOk ? 'done' : 'failed'} ${label}`);
      return h.saveOk && real.usageRow(p).legacy.cost_usd !== null;
    }),
  };
});
// The turn holds $0.60 on the month before it runs; release() is what this file watches.
vi.mock('@/lib/llm/spend-ceiling', async (orig) => ({
  ...(await orig<typeof import('@/lib/llm/spend-ceiling')>()),
  reserveSpendCeiling: vi.fn(async () => ({ state: 'under' as const, release: async () => { h.releases += 1; h.log.push('release'); } })),
}));
vi.mock('@/lib/chat/provider-events', () => ({ recordProviderEvent: vi.fn(async () => {}) }));
vi.mock('@/lib/chat/mentioned-notice', () => ({ resolveMentionedNotice: vi.fn(async () => ({ status: 'none' })), answerUsesNotice: () => false }));
vi.mock('@/lib/chat/card-chat-turns', () => ({ parseTurnId: () => null, claimCardTurn: vi.fn(), completeCardTurn: vi.fn(), failCardTurn: vi.fn() }));
vi.mock('@/lib/mcp/credits', async (orig) => ({ ...(await orig<typeof import('@/lib/mcp/credits')>()), logCall: vi.fn(async () => {}) }));
vi.mock('@/lib/mcp/tool-registry', async (orig) => ({ ...(await orig<typeof import('@/lib/mcp/tool-registry')>()), runMcpTool: h.runMcpTool }));
vi.mock('@/lib/ask-mindy/company-profile', async (orig) => ({ ...(await orig<typeof import('@/lib/ask-mindy/company-profile')>()), loadCompanyProfile: vi.fn(async () => ({ status: 'ok', workspace: 'own', profile: { companyName: 'Acme Clean', certifications: [{ name: 'WOSB', source: 'self_reported' }], unknown: [] } })) }));
vi.mock('@/lib/ask-mindy/intelligence-gate', async (orig) => ({ ...(await orig<typeof import('@/lib/ask-mindy/intelligence-gate')>()), runIntelligenceGate: h.runGate }));
vi.mock('@/lib/ask-mindy/gate-intent', async (orig) => ({ ...(await orig<typeof import('@/lib/ask-mindy/gate-intent')>()), extractWorkPhrase: h.extract }));

const ENV_KEYS = ['OPENAI_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'ASK_MINDY_INTELLIGENCE_GATE', 'ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST'] as const;
const saved: Record<string, string | undefined> = {};
const EMAIL = 'erika@example.com';
const FL_Q = 'What open opportunities are there for janitorial services in Florida?';
const gateResult = {
  status: 'complete', attempts: 1,
  decision: { headline: 'Start with West Palm Beach.', pursuits: [], ruled_out: '', gaps: [], next_question: 'Are you small?' },
  evaluation: { pass: true, results: [], fix: [] },
  checks: [],
  report: null,
  answer: 'Start with West Palm Beach.',
  cost: { analystIn: 10, analystOut: 5, evalIn: 4, evalOut: 2 },
};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'srk-test';
  process.env.ASK_MINDY_INTELLIGENCE_GATE = 'true';
  process.env.ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST = EMAIL;
  h.inserts.length = 0;
  h.log.length = 0;
  h.saveMs = 60;
  h.saveOk = true;
  h.releases = 0;
  h.lifetimes.length = 0;
  h.runMcpTool.mockReset();
  h.runMcpTool.mockImplementation(async () => ({ result: { ok: true }, credits: 0 }));
  h.runGate.mockReset();
  h.runGate.mockImplementation(async () => gateResult);
  h.extract.mockReset();
  h.extract.mockImplementation(async () => 'janitorial services');
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test'); }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function ask() {
  const { POST } = await import('./route');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await withinMs(readSse(await POST(chatRequest({ message: FL_Q, email: EMAIL }) as any)), 5000, 'chat stream');
  await new Promise((r) => setTimeout(r, 300)); // anything still running after the stream closed
}

describe('the spending hold is released only after the turn\'s real cost is saved', () => {
  it('both cost rows are saved before the hold is released, and it is released once', async () => {
    await ask();
    const saves = h.log.filter((l) => l.startsWith('save start'));
    expect(saves.length).toBe(2);
    const releasedAt = h.log.indexOf('release');
    const lastSaved = Math.max(...h.log.map((l, i) => (l.startsWith('save done') ? i : -1)));
    expect(lastSaved).toBeGreaterThanOrEqual(0);
    expect(releasedAt).toBeGreaterThan(lastSaved);
    expect(h.releases).toBe(1);
  });

  it('a cost that fails to save keeps the hold (it expires after RESERVATION_TTL_MS), so the month does not drop by the estimate', async () => {
    h.saveOk = false;
    await ask();
    expect(h.log.some((l) => l.startsWith('save failed'))).toBe(true);
    expect(h.releases).toBe(0);
  });

  it('the function is kept alive (after()) until the hold is released, also on a turn that is not research', async () => {
    await ask();
    await Promise.all(h.lifetimes);
    expect(h.lifetimes.length).toBeGreaterThan(0);
    const releasedAt = h.log.indexOf('release');
    expect(releasedAt).toBeGreaterThanOrEqual(0);
    expect(h.log.lastIndexOf('lifetime settled')).toBeGreaterThan(releasedAt);
  });
});

/** An answer stream that sends one chunk and then breaks (a dropped provider connection) before any usage arrives. */
function breakingAnswerStream(): Response {
  const enc = new TextEncoder();
  return new Response(new ReadableStream({
    start(c) {
      c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Partial ' } }] })}\n\n`));
      setTimeout(() => c.error(new Error('socket reset (test)')), 20);
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('a standard turn that throws after a billed call (Reviewer B on #3666)', () => {
  let answer: () => Response = () => answerStream(['Hello ', 'there.']);
  beforeEach(() => {
    delete process.env.ASK_MINDY_INTELLIGENCE_GATE;
    delete process.env.ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST;
    process.env.CHAT_BUDGET_DOWNGRADE = 'true'; // the ceiling covers standard turns (planner-config.ts spendCeilingCoversStandard)
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      return isPlannerCall(body) ? plannerResponse([]) : answer();
    }));
  });
  afterEach(() => { delete process.env.CHAT_BUDGET_DOWNGRADE; });

  it('a completed answer: planner and answer rows are saved, then the hold is released once', async () => {
    answer = () => answerStream(['Hello ', 'there.']);
    await ask();
    expect(h.log.filter((l) => l.startsWith('save start'))).toEqual(expect.arrayContaining(['save start chat_tool_round', 'save start chat']));
    expect(h.releases).toBe(1);
    expect(h.log.indexOf('release')).toBeGreaterThan(h.log.lastIndexOf('save done chat'));
  });

  it('an answer stream that breaks mid-answer still logs the answer call, and its unknown cost keeps the hold', async () => {
    answer = breakingAnswerStream;
    await ask();
    expect(h.log).toContain('save start chat');
    expect(h.releases).toBe(0);
  });
});

describe('a planner call lost without a response (Reviewer B on #3666 at c62440263)', () => {
  beforeEach(() => {
    delete process.env.ASK_MINDY_INTELLIGENCE_GATE;
    delete process.env.ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST;
    process.env.CHAT_BUDGET_DOWNGRADE = 'true';
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      if (isPlannerCall(body)) throw new Error('connection lost (test)'); // may still be billed; usage unknown
      return answerStream(['Hello ', 'there.']);
    }));
  });
  afterEach(() => { delete process.env.CHAT_BUDGET_DOWNGRADE; });

  it('is logged with an unknown cost, which keeps the hold', async () => {
    await ask();
    expect(h.log).toContain('save start planner_failed');
    expect(h.releases).toBe(0);
  });
});

describe('an answer request lost without a response (Codex on #3666 at 480e79471)', () => {
  beforeEach(() => {
    delete process.env.ASK_MINDY_INTELLIGENCE_GATE;
    delete process.env.ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST;
    process.env.CHAT_BUDGET_DOWNGRADE = 'true';
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      if (isPlannerCall(body)) return plannerResponse([]);
      throw new Error('connection lost (test)'); // sent, so it may still be billed; usage unknown
    }));
  });
  afterEach(() => { delete process.env.CHAT_BUDGET_DOWNGRADE; });

  it('is logged with an unknown cost, so a priced planner row alone does not release the hold', async () => {
    await ask();
    expect(h.log).toContain('save done chat_tool_round');
    expect(h.log).toContain('save start answer_failed');
    expect(h.releases).toBe(0);
  });
});

describe('the intelligence gate: a lost or failed model call keeps the hold (Codex on #3666 at aef8ee733)', () => {
  it('a gate answer with a model call cut off by its deadline logs it with an unknown cost, which keeps the hold', async () => {
    h.runGate.mockImplementation(async () => ({ ...gateResult, cost: { ...gateResult.cost, lostCalls: 1 } }));
    await ask();
    expect(h.log).toContain('save start intelligence_gate_lost');
    expect(h.releases).toBe(0);
  });

  it('a gate that throws (its calls may be billed, none logged) keeps the hold, even when the fallback answer is priced', async () => {
    h.runGate.mockImplementation(async () => { throw new Error('socket hang up (test)'); });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      return isPlannerCall(body) ? plannerResponse([]) : answerStream(['Hello ', 'there.']);
    }));
    await ask();
    expect(h.log).toContain('save start intelligence_gate_failed');
    expect(h.releases).toBe(0);
  });
  it('a gate that throws after a priced round still logs that round\'s measured cost', async () => {
    h.runGate.mockImplementation(async () => { throw Object.assign(new Error('400 invalid request (test)'), { gateCost: { analystIn: 10, analystOut: 5, evalIn: 4, evalOut: 2 } }); });
    await ask();
    expect(h.log).toEqual(expect.arrayContaining(['save start intelligence_gate_analyst', 'save start intelligence_gate_evaluator', 'save start intelligence_gate_failed']));
    expect(h.releases).toBe(0);
  });
  it('a gate whose only failure was publishing the report (every model call measured) releases the hold once (Codex on #3613 at e742c01d5)', async () => {
    h.runGate.mockImplementation(async () => { throw Object.assign(new Error('report store down (test)'), { gatePhase: 'publish', gateCost: { analystIn: 10, analystOut: 5, evalIn: 4, evalOut: 2 } }); });
    // The turn falls through to the standard answer, whose calls are measured too.
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      return isPlannerCall(body) ? plannerResponse([]) : answerStream(['Hello ', 'there.']);
    }));
    await ask();
    expect(h.log).toEqual(expect.arrayContaining(['save start intelligence_gate_analyst', 'save start intelligence_gate_evaluator', 'save start intelligence_gate_failed']));
    expect(h.releases).toBe(1);
  });
  it('control: a publish failure after a lost model call keeps the hold (the lost call may be billed)', async () => {
    h.runGate.mockImplementation(async () => { throw Object.assign(new Error('report store down (test)'), { gatePhase: 'publish', gateCost: { analystIn: 10, analystOut: 5, evalIn: 4, evalOut: 2, lostCalls: 1 } }); });
    await ask();
    expect(h.releases).toBe(0);
  });
  it('a gate call cut off at max_tokens, with its usage and every earlier call measured, releases the hold once (Codex on #3613 at c9ce1190d)', async () => {
    h.runGate.mockImplementation(async () => { throw Object.assign(truncatedCall('ask_mindy.evaluator', 'intelligence_gate_evaluator_truncated', 'claude-sonnet-5-5', { input_tokens: 900, output_tokens: 4000 }, 4000), { gateCost: { analystIn: 10, analystOut: 5, evalIn: 0, evalOut: 0 } }); });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      return isPlannerCall(body) ? plannerResponse([]) : answerStream(['Hello ', 'there.']);
    }));
    await ask();
    expect(h.log).toEqual(expect.arrayContaining(['save start intelligence_gate_evaluator_truncated', 'save start intelligence_gate_analyst', 'save start intelligence_gate_failed']));
    expect(h.releases).toBe(1);
  });
  it('control: a truncated gate call after a lost model call keeps the hold', async () => {
    h.runGate.mockImplementation(async () => { throw Object.assign(truncatedCall('ask_mindy.evaluator', 'intelligence_gate_evaluator_truncated', 'claude-sonnet-5-5', { input_tokens: 900, output_tokens: 4000 }, 4000), { gateCost: { analystIn: 10, analystOut: 5, evalIn: 0, evalOut: 0, lostCalls: 1 } }); });
    await ask();
    expect(h.releases).toBe(0);
  });
  it('control: a truncated gate call whose usage the provider did not report keeps the hold (its cost is unknown, not $0)', async () => {
    h.runGate.mockImplementation(async () => { throw Object.assign(truncatedCall('ask_mindy.analyst', 'intelligence_gate_analyst_truncated', 'claude-opus-5-5', undefined, 8000), { gateCost: { analystIn: 0, analystOut: 0, evalIn: 0, evalOut: 0 } }); });
    await ask();
    expect(h.releases).toBe(0);
  });
});

describe('the intelligence gate: a model call that never ran logs nothing, so it cannot keep the hold (Codex on #3613 at 8a43dcac6)', () => {
  it('a gate answer whose evaluator never ran logs only the analyst, and the hold is released once', async () => {
    h.runGate.mockImplementation(async () => ({ ...gateResult, cost: { analystIn: 10, analystOut: 5, evalIn: 0, evalOut: 0 } }));
    await ask();
    expect(h.log).toContain('save start intelligence_gate_analyst');
    expect(h.log).not.toContain('save start intelligence_gate_evaluator');
    expect(h.releases).toBe(1);
  });

  it('a gate answer that called no model (e.g. measurement_failure before the analyst) logs no gate row, and the hold is released once', async () => {
    h.runGate.mockImplementation(async () => ({ ...gateResult, status: 'measurement_failure', cost: { analystIn: 0, analystOut: 0, evalIn: 0, evalOut: 0 } }));
    await ask();
    expect(h.log.filter((l) => l.startsWith('save start intelligence_gate'))).toEqual([]);
    expect(h.releases).toBe(1);
  });
});

describe('a Claude answer request lost without a response (Reviewer B on #3666 at aef8ee733)', () => {
  beforeEach(() => {
    delete process.env.ASK_MINDY_INTELLIGENCE_GATE;
    delete process.env.ASK_MINDY_INTELLIGENCE_GATE_ALLOWLIST;
    vi.stubEnv('CHAT_BUDGET_DOWNGRADE', 'true');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('CHAT_CLAUDE_ENABLED', 'true');
    vi.stubEnv('CHAT_CLAUDE_MODEL', 'claude-opus-5-5');
    vi.stubEnv('CHAT_CLAUDE_ANSWER', 'true');
    vi.stubEnv('ANTHROPIC_API_KEY', 'ak');
    vi.stubGlobal('fetch', vi.fn(async (u: string | URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      if (String(u).includes('api.anthropic.com')) {
        // The Claude answer stream: sent, then the connection drops before any reply (may still be billed).
        if (body.stream) throw new TypeError('fetch failed (test)');
        return new Response(JSON.stringify({ id: 'p', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'No tools needed.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200 });
      }
      return isPlannerCall(body) ? plannerResponse([]) : answerStream(['Hello ', 'there.']); // the OpenAI fallback answer, priced
    }));
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('is logged with an unknown cost, so the priced planner and fallback answer alone do not release the hold', async () => {
    await ask();
    expect(h.log).toContain('save start answer_failed');
    expect(h.releases).toBe(0);
  });
});

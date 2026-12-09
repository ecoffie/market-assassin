/**
 * Route-level regressions for private-docs fail-closed locking, persistence & watchdog timing
 * (Reviewer B on #2091, #3111):
 * 1. When all marker writes fail (eager KV lock write fails or times out + DB writes fail),
 *    pursuitDocs.load withholds all excerpts so ZERO private content reaches the model or SSE stream,
 *    and `message_count` never drifts.
 * 2. When the eager KV lock succeeds, it commits strictly BEFORE any private excerpt reaches the model
 *    or SSE stream, so a failed DB write or client disconnect never leaves an unlocked session.
 * 3. Watchdog firing DURING persistence of a sensitive turn awaits the bounded private-docs marker
 *    write before emitting `turn_timeout` + a single `done`, without letting the non-watchdog path
 *    emit a second `done`.
 * 4. `updateSessionCount` checks Supabase `{ error }` and retries so a brand-new session does not
 *    stay hidden at `message_count: 0`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { privateDocsKvKey } from '@/lib/chat/private-docs-marker';

const ME = 'owner@example.com';
const SID = '11111111-1111-4111-8111-111111111111';
const PID = '22222222-2222-4222-8222-222222222222';
const SECRET_FILENAME = 'secret-rfp.pdf';
const SECRET_TEXT = 'Confidential pricing ceiling is $4,250,000 for Building 12.';

type InsertBehavior = 'fail' | 'hang' | 'ok';
type KvBehavior = 'fail' | 'ok' | 'ok_then_fail' | 'hang' | 'null';

const state: {
  insertBehavior: InsertBehavior;
  kvBehavior: KvBehavior;
  kvStore: Map<string, unknown>;
  kvSets: Array<{ key: string; value: unknown }>;
  sessionUpdates: Array<Record<string, unknown>>;
  sessionRow: { id: string; user_email: string; message_count: number | null } | null;
  updateErrorsRemaining: number;
  releaseHungInsert: (() => void) | null;
  releaseHungKv: (() => void) | null;
  insertStarted: (() => void) | null;
  llmRequests: Array<Record<string, unknown>>;
  timeline: string[];
  plannerToolCall: { name: string; arguments: Record<string, unknown> };
  pursuitDocs: Array<{ filename: string; doc_kind: string | null; extracted_text: string }>;
  usageLogs: Array<{ tool?: string; usage?: unknown }>;
} = {
  insertBehavior: 'fail',
  kvBehavior: 'fail',
  kvStore: new Map(),
  kvSets: [],
  sessionUpdates: [],
  sessionRow: { id: SID, user_email: ME, message_count: 2 },
  updateErrorsRemaining: 0,
  releaseHungInsert: null,
  releaseHungKv: null,
  insertStarted: null,
  llmRequests: [],
  timeline: [],
  plannerToolCall: { name: 'search_my_pursuit_documents', arguments: { pursuit: PID, question: 'pricing ceiling' } },
  pursuitDocs: [{ filename: SECRET_FILENAME, doc_kind: 'rfp', extracted_text: SECRET_TEXT }],
  usageLogs: [],
};

vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (key: string) => state.kvStore.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown) => {
      const callIdx = state.kvSets.length;
      state.kvSets.push({ key, value });
      if (state.kvBehavior === 'fail') throw new Error('kv down');
      if (state.kvBehavior === 'null') return null;
      if (state.kvBehavior === 'hang') {
        await new Promise<void>((resolve) => {
          state.releaseHungKv = resolve;
        });
        return 'OK';
      }
      if (state.kvBehavior === 'ok_then_fail' && callIdx > 0) {
        throw new Error('kv degraded after lock');
      }
      state.kvStore.set(key, value);
      state.timeline.push('kv_lock_ok');
      return 'OK';
    }),
  },
}));

vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: async (_r: unknown, email: string) => ({
    authenticated: true,
    email,
    method: 'session',
  }),
}));
vi.mock('@/lib/access/resolve-access', () => ({ hasProAccess: async () => true }));
vi.mock('@/lib/proposal/loaders', () => ({
  loadBidderProfile: async () => null,
  loadBidderProfileResult: async () => ({ status: 'empty' as const, profile: {} }),
  formatProfileForPrompt: () => '',
  loadVaultContext: vi.fn(),
  ALL_VAULT_SECTIONS: [],
}));
vi.mock('@/lib/llm/usage-cost', () => ({
  isUserOverBudget: async () => false,
  recordLlmUsage: async (row: { tool?: string; usage?: unknown }) => { state.usageLogs.push(row); },
}));
vi.mock('@/lib/chat/provider-events', () => ({ recordProviderEvent: async () => {} }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));

function builder(table: string) {
  const q: Record<string, unknown> = {};
  let isCountHead = false;
  q.select = (_cols?: string, opts?: { count?: string; head?: boolean }) => {
    isCountHead = !!opts?.head;
    return q;
  };
  q.eq = () => q;
  q.not = () => q;
  q.contains = () => q;
  q.order = () => q;
  q.limit = async () => {
    if (table === 'pursuit_documents') {
      return {
        data: state.pursuitDocs,
        error: null,
      };
    }
    return { data: [], error: null };
  };
  q.maybeSingle = async () => {
    if (table === 'mindy_chat_sessions') {
      return { data: state.sessionRow, error: null };
    }
    if (table === 'user_pipeline') {
      return { data: { id: PID, user_email: ME, workspace_id: null }, error: null };
    }
    return { data: null, error: null };
  };
  q.update = (payload: Record<string, unknown>) => ({
    eq: async () => {
      if (table === 'mindy_chat_sessions') {
        state.sessionUpdates.push(payload);
        if (state.updateErrorsRemaining > 0) {
          state.updateErrorsRemaining -= 1;
          return { error: { message: 'transient session update error' } };
        }
        if (state.sessionRow && typeof payload.message_count === 'number') {
          state.sessionRow = { ...state.sessionRow, message_count: payload.message_count };
        }
      }
      return { error: null };
    },
  });
  q.insert = async (payload?: Record<string, unknown>) => {
    if (table === 'mindy_chat_sessions' && payload) {
      state.sessionRow = {
        id: String(payload.id ?? SID),
        user_email: String(payload.user_email ?? ME),
        message_count: typeof payload.message_count === 'number' ? payload.message_count : 0,
      };
      return { error: null };
    }
    if (table === 'mindy_chat_messages') {
      state.insertStarted?.();
      if (state.insertBehavior === 'ok') {
        return { error: null };
      }
      if (state.insertBehavior === 'hang') {
        await new Promise<void>((resolve) => {
          state.releaseHungInsert = resolve;
        });
        return { error: { message: 'db timed out' } };
      }
      return { error: { message: 'db down' } };
    }
    return { error: null };
  };
  q.then = (resolve: (v: unknown) => void) => {
    if (isCountHead) return resolve({ count: 2, error: null });
    return resolve({ data: [], error: null });
  };
  return q;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => builder(t) }),
}));

function sseBody(text: string) {
  const enc = new TextEncoder();
  const chunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`,
    'data: [DONE]\n\n',
  ];
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
}

function parseSseEvents(text: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const block of text.split('\n\n')) {
    const line = block.split('\n').find((x) => x.startsWith('data:'));
    if (!line) continue;
    try {
      events.push(JSON.parse(line.slice(5)));
    } catch {
      /* ignore */
    }
  }
  return events;
}

function extractToolPayload(requests: Array<Record<string, unknown>>): Record<string, unknown> | null {
  for (const req of requests) {
    const msgs = req.messages;
    if (!Array.isArray(msgs)) continue;
    for (const m of msgs) {
      if (m && typeof m === 'object' && (m as { role?: string }).role === 'tool') {
        const content = (m as { content?: string }).content;
        if (typeof content === 'string') {
          try {
            return JSON.parse(content) as Record<string, unknown>;
          } catch {
            /* ignore */
          }
        }
      }
    }
  }
  return null;
}

let plannerTurn = 0;

beforeEach(() => {
  plannerTurn = 0;
  state.insertBehavior = 'fail';
  state.kvBehavior = 'fail';
  state.kvStore.clear();
  state.kvSets = [];
  state.sessionUpdates = [];
  state.sessionRow = { id: SID, user_email: ME, message_count: 2 };
  state.updateErrorsRemaining = 0;
  state.releaseHungInsert = null;
  state.releaseHungKv = null;
  state.insertStarted = null;
  state.llmRequests = [];
  state.timeline = [];
  state.plannerToolCall = { name: 'search_my_pursuit_documents', arguments: { pursuit: PID, question: 'pricing ceiling' } };
  state.pursuitDocs = [{ filename: SECRET_FILENAME, doc_kind: 'rfp', extracted_text: SECRET_TEXT }];
  state.usageLogs = [];
  vi.stubEnv('GROQ_API_KEY', 'gk');
  vi.stubEnv('OPENAI_API_KEY', 'ok');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'srk');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_u: string, init: { body: string }) => {
      const b = JSON.parse(init.body) as Record<string, unknown>;
      state.llmRequests.push(b);
      if (b.stream) {
        state.timeline.push('answer_stream');
        const toolPayload = extractToolPayload([b]);
        const excerpts = Array.isArray(toolPayload?.excerpts)
          ? (toolPayload.excerpts as Array<{ text?: string }>)
          : [];
        const answerText = excerpts.length > 0
          ? `Summary from pursuit doc: ${excerpts[0]?.text ?? ''}`
          : 'Your pursuit documents could not be read right now.';
        return new Response(sseBody(answerText), { status: 200 });
      }
      plannerTurn += 1;
      if (plannerTurn === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call-1',
                      type: 'function',
                      function: {
                        name: state.plannerToolCall.name,
                        arguments: JSON.stringify(state.plannerToolCall.arguments),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 5, completion_tokens: 5 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'done planning' } }],
          usage: { prompt_tokens: 5, completion_tokens: 1 },
        }),
        { status: 200 },
      );
    }),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  state.releaseHungInsert?.();
  state.releaseHungKv?.();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function runSensitiveTurn() {
  vi.resetModules();
  const { POST } = await import('./route');
  const req = new Request('https://getmindy.ai/api/app/chat', {
    method: 'POST',
    body: JSON.stringify({
      email: ME,
      sessionId: SID,
      message: 'What is the pricing ceiling in my uploaded pursuit RFP?',
    }),
  });
  const res = await POST(req as never);
  const text = await res.text();
  return { res, text, events: parseSseEvents(text) };
}

describe('POST /api/app/chat private-docs fail-closed lock, persistence & watchdog route regressions', () => {
  it('withholds all private excerpts when all marker writes fail (KV lock write fails + DB writes fail): zero private content reaches model or SSE stream', async () => {
    state.insertBehavior = 'fail';
    state.kvBehavior = 'fail';

    const { res, text, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);

    // Eager KV lock write was attempted before releasing any excerpts.
    expect(state.kvSets).toContainEqual({ key: privateDocsKvKey(SID), value: '1' });

    // Tool result passed to the model failed closed as documents_unavailable with zero excerpts.
    const toolPayload = extractToolPayload(state.llmRequests);
    expect(toolPayload).toMatchObject({
      ok: false,
      error: 'documents_unavailable',
      count: 0,
      excerpts: [],
    });

    // Zero private document content or filename appears in any LLM request or the SSE stream.
    const serializedRequests = JSON.stringify(state.llmRequests);
    expect(serializedRequests).not.toContain(SECRET_TEXT);
    expect(serializedRequests).not.toContain('4,250,000');
    expect(serializedRequests).not.toContain(SECRET_FILENAME);
    expect(text).not.toContain(SECRET_TEXT);
    expect(text).not.toContain('4,250,000');
    expect(text).not.toContain(SECRET_FILENAME);

    expect(events.some((e) => e.type === 'done')).toBe(true);
    // message_count must never drift when inserts fail.
    expect(state.sessionUpdates).toEqual([]);
  });

  it('withholds all private excerpts when eager KV lock hangs past timeout or returns null', async () => {
    vi.stubEnv('CHAT_TOOL_TIMEOUT_MS', '80');
    state.insertBehavior = 'fail';
    state.kvBehavior = 'hang';

    const hung = await runSensitiveTurn();
    expect(hung.res.status).toBe(200);
    expect(extractToolPayload(state.llmRequests)).toMatchObject({
      ok: false,
      error: 'documents_unavailable',
      count: 0,
      excerpts: [],
    });
    expect(JSON.stringify(state.llmRequests)).not.toContain('4,250,000');
    expect(hung.text).not.toContain('4,250,000');

    // Reset and also verify an explicit null confirmation from KV fails closed.
    state.releaseHungKv?.();
    plannerTurn = 0;
    state.kvSets = [];
    state.llmRequests = [];
    state.timeline = [];
    state.kvBehavior = 'null';

    const nulled = await runSensitiveTurn();
    expect(nulled.res.status).toBe(200);
    expect(extractToolPayload(state.llmRequests)).toMatchObject({
      ok: false,
      error: 'documents_unavailable',
      count: 0,
      excerpts: [],
    });
    expect(JSON.stringify(state.llmRequests)).not.toContain('4,250,000');
    expect(nulled.text).not.toContain('4,250,000');
  }, 10_000);

  it('commits the durable KV lock strictly BEFORE returning private excerpts, and never drifts message_count when DB fails', async () => {
    state.insertBehavior = 'fail';
    state.kvBehavior = 'ok';

    const { res, text, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);

    const lockIdx = state.timeline.indexOf('kv_lock_ok');
    const streamIdx = state.timeline.indexOf('answer_stream');
    expect(lockIdx).toBeGreaterThan(-1);
    expect(streamIdx).toBeGreaterThan(lockIdx);
    expect(state.kvSets).toContainEqual({ key: privateDocsKvKey(SID), value: '1' });
    expect(text).toContain('4,250,000');
    expect(events.some((e) => e.type === 'done')).toBe(true);
    expect(events.some((e) => e.code === 'private_docs_marker_unpersisted')).toBe(false);
    // message_count must never drift when inserts fail.
    expect(state.sessionUpdates).toEqual([]);

    // Follow-up turn on the same session (even with zero DB rows) observes the committed KV lock and keeps search_web OFF.
    plannerTurn = 0;
    state.llmRequests = [];
    state.insertBehavior = 'ok';
    state.plannerToolCall = { name: 'search_web', arguments: { query: 'federal pricing benchmark' } };
    const followUp = await runSensitiveTurn();
    expect(followUp.res.status).toBe(200);
    expect(extractToolPayload(state.llmRequests)).toMatchObject({
      ok: false,
      available: false,
      disabled: true,
    });
  });

  it('watchdog firing during persistence waits for bounded fallback marker write before emitting turn_timeout and done', async () => {
    vi.stubEnv('CHAT_TURN_DEADLINE_MS', '60');
    state.insertBehavior = 'hang';
    state.kvBehavior = 'ok';

    const { res, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);

    // Eager lock + watchdog fallback wrote the KV marker before closing with turn_timeout + single done.
    expect(state.kvSets).toContainEqual({ key: privateDocsKvKey(SID), value: '1' });
    const errIdx = events.findIndex((e) => e.type === 'error' && e.code === 'turn_timeout');
    const doneEvents = events.filter((e) => e.type === 'done');
    expect(errIdx).toBeGreaterThan(-1);
    expect(doneEvents).toHaveLength(1);
    expect(events.findIndex((e) => e.type === 'done')).toBeGreaterThan(errIdx);
    expect(events.some((e) => e.code === 'private_docs_marker_unpersisted')).toBe(false);
  }, 10_000);

  it('watchdog firing during persistence when KV degrades AFTER eager lock still emits turn_timeout and a single done cleanly', async () => {
    vi.stubEnv('CHAT_TURN_DEADLINE_MS', '60');
    state.insertBehavior = 'hang';
    state.kvBehavior = 'ok_then_fail';

    const { res, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);

    // Eager lock already committed durably before any excerpts were emitted.
    expect(state.timeline.indexOf('kv_lock_ok')).toBeGreaterThan(-1);
    const errIdx = events.findIndex((e) => e.type === 'error' && e.code === 'turn_timeout');
    const doneEvents = events.filter((e) => e.type === 'done');
    expect(errIdx).toBeGreaterThan(-1);
    expect(doneEvents).toHaveLength(1);
    expect(events.findIndex((e) => e.type === 'done')).toBeGreaterThan(errIdx);
    expect(events.some((e) => e.code === 'private_docs_marker_unpersisted')).toBe(false);
  }, 10_000);

  it('records the answer\'s provider usage even when the watchdog fires while private-docs persistence hangs (Codex P2 @986a8790)', async () => {
    vi.stubEnv('CHAT_TURN_DEADLINE_MS', '60');
    state.insertBehavior = 'hang';
    state.kvBehavior = 'ok';

    const { res, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);
    expect(events.some((e) => e.type === 'error' && e.code === 'turn_timeout')).toBe(true);

    // The provider already generated and billed the answer: it must reach llm_usage_log exactly once.
    const chatUsage = state.usageLogs.filter((u) => u.tool === 'chat' && u.usage !== undefined);
    expect(chatUsage.length).toBeGreaterThanOrEqual(1);
    expect(chatUsage[chatUsage.length - 1].usage).toMatchObject({ completion_tokens: 5 });
    const answerUsage = state.usageLogs.filter((u) => (u.usage as { prompt_tokens?: number } | undefined)?.prompt_tokens === 10);
    expect(answerUsage).toHaveLength(1);
  }, 10_000);

  it('updateSessionCount checks Supabase { error } and retries so a brand-new session does not stay hidden at message_count: 0', async () => {
    state.insertBehavior = 'ok';
    state.kvBehavior = 'ok';
    state.sessionRow = null; // brand-new session starts at message_count: 0 on insert
    state.updateErrorsRemaining = 1; // first Supabase .update() returns { error }

    const { res, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);
    expect(events.some((e) => e.type === 'done')).toBe(true);
    // First update returned { error }; retry succeeded and moved message_count from 0 -> 2 so History lists it.
    expect(state.sessionUpdates).toHaveLength(2);
    expect(state.sessionRow?.message_count).toBe(2);
  });

  it('amendment-first excerpt ranking runs ONLY after the durable KV lock is confirmed (#3109)', async () => {
    const AMD_FILENAME = 'Amendment 0002.pdf';
    const AMD_TEXT = 'Amendment 0002: the confidential pricing ceiling is revised to $5,100,000.';
    state.pursuitDocs = [
      { filename: SECRET_FILENAME, doc_kind: 'solicitation', extracted_text: SECRET_TEXT },
      { filename: AMD_FILENAME, doc_kind: 'amendment', extracted_text: AMD_TEXT },
    ];

    // Lock failure: zero amendment text, filename, or amendment_note leaks to the model or stream.
    state.insertBehavior = 'fail';
    state.kvBehavior = 'fail';
    const lockedOut = await runSensitiveTurn();
    expect(lockedOut.res.status).toBe(200);
    const failedTool = extractToolPayload(state.llmRequests);
    expect(failedTool).toMatchObject({ ok: false, error: 'documents_unavailable', count: 0, excerpts: [] });
    expect(failedTool?.amendment_note).toBeUndefined();
    expect(JSON.stringify(state.llmRequests)).not.toContain('5,100,000');
    expect(JSON.stringify(state.llmRequests)).not.toContain(AMD_FILENAME);
    expect(lockedOut.text).not.toContain('5,100,000');

    // Lock succeeds: lock commits strictly before answer stream, and latest amendment leads with amendment_note.
    plannerTurn = 0;
    state.kvStore.clear();
    state.kvSets = [];
    state.llmRequests = [];
    state.timeline = [];
    state.insertBehavior = 'ok';
    state.kvBehavior = 'ok';
    const unlocked = await runSensitiveTurn();
    expect(unlocked.res.status).toBe(200);
    expect(state.timeline.indexOf('kv_lock_ok')).toBeGreaterThan(-1);
    expect(state.timeline.indexOf('answer_stream')).toBeGreaterThan(state.timeline.indexOf('kv_lock_ok'));
    const okTool = extractToolPayload(state.llmRequests);
    expect(okTool).toMatchObject({
      ok: true,
      excerpts: expect.arrayContaining([
        expect.objectContaining({ filename: AMD_FILENAME, amendment: 2 }),
      ]),
    });
    expect((okTool?.excerpts as Array<{ amendment?: number }>)[0]?.amendment).toBe(2);
    expect(String(okTool?.amendment_note ?? '')).toMatch(/latest amendment governs/);
    expect(unlocked.text).toContain('5,100,000');
  });
});

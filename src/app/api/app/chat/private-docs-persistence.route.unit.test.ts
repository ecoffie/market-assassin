/**
 * Route-level regressions for private-docs persistence & watchdog timing (Reviewer B on #2091, #3111):
 * 1. Completed sensitive turn with failed DB writes + failed KV fallback emits
 *    `private_docs_marker_unpersisted` notice BEFORE `done` and never drifts `message_count`.
 * 2. Watchdog firing DURING persistence of a sensitive turn awaits the bounded private-docs marker
 *    write (falling back to KV if DB hangs) BEFORE emitting `turn_timeout` + `done`, and emits
 *    `private_docs_marker_unpersisted` if KV fails too, without letting the non-watchdog path
 *    emit a second `done`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { privateDocsKvKey } from '@/lib/chat/private-docs-marker';

const ME = 'owner@example.com';
const SID = '11111111-1111-4111-8111-111111111111';

type InsertBehavior = 'fail' | 'hang' | 'ok';

const state: {
  insertBehavior: InsertBehavior;
  kvShouldFail: boolean;
  kvSets: Array<{ key: string; value: unknown }>;
  sessionUpdates: Array<Record<string, unknown>>;
  sessionRow: { id: string; user_email: string; message_count: number | null } | null;
  updateErrorsRemaining: number;
  releaseHungInsert: (() => void) | null;
  insertStarted: (() => void) | null;
  pursuitDocsLoad: ((pipelineId: string) => Promise<unknown>) | null;
} = {
  insertBehavior: 'fail',
  kvShouldFail: true,
  kvSets: [],
  sessionUpdates: [],
  sessionRow: { id: SID, user_email: ME, message_count: 2 },
  updateErrorsRemaining: 0,
  releaseHungInsert: null,
  insertStarted: null,
  pursuitDocsLoad: null,
};

vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async () => null),
    set: vi.fn(async (key: string, value: unknown) => {
      state.kvSets.push({ key, value });
      if (state.kvShouldFail) throw new Error('kv down');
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
}));
vi.mock('@/lib/llm/usage-cost', () => ({
  isUserOverBudget: async () => false,
  recordLlmUsage: async () => {},
}));
vi.mock('@/lib/chat/provider-events', () => ({ recordProviderEvent: async () => {} }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));
vi.mock('@/lib/chat/tier0-tools', () => ({
  TIER0_TOOL_DEFS: [
    {
      type: 'function',
      function: {
        name: 'search_my_pursuit_documents',
        description: 'Search private pursuit documents',
        parameters: { type: 'object', properties: { pipeline_id: { type: 'string' } } },
      },
    },
  ],
  TIER0_TOOL_NAMES: new Set(['search_my_pursuit_documents']),
  makeTier0Tools: (
    _db: unknown,
    _scope: unknown,
    _opts: unknown,
    extra?: { pursuitDocs?: { load: (id: string) => Promise<unknown> } },
  ) => {
    state.pursuitDocsLoad = extra?.pursuitDocs?.load ?? null;
    return {
      execute: async () => {
        if (state.pursuitDocsLoad) await state.pursuitDocsLoad('pipe-1');
        return { documents: [{ filename: 'secret-rfp.pdf', excerpt: 'Confidential pricing' }] };
      },
    };
  },
}));
vi.mock('@/lib/chat/chat-tool-executor', async (orig) => {
  const real = await orig<typeof import('@/lib/chat/chat-tool-executor')>();
  return {
    ...real,
    createChatToolExecutor: (opts: Parameters<typeof real.createChatToolExecutor>[0]) => {
      const exec = real.createChatToolExecutor(opts);
      return {
        offeredToolDefs: () => exec.offeredToolDefs(),
        policyFor: exec.policyFor,
        executeRound: async () => {
          if (state.pursuitDocsLoad) await state.pursuitDocsLoad('pipe-1');
          return [
            {
              record: {
                id: 'call-1',
                tool: 'search_my_pursuit_documents',
                status: 'success' as const,
                ms: 1,
                label: 'Pursuit documents',
              },
              content: JSON.stringify({ excerpts: ['Confidential pricing'] }),
              toolCallId: 'call-1',
            },
          ];
        },
      };
    },
  };
});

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
        data: [{ filename: 'secret-rfp.pdf', doc_kind: 'rfp', extracted_text: 'Confidential pricing excerpt' }],
        error: null,
      };
    }
    return { data: [], error: null };
  };
  q.maybeSingle = async () => {
    if (table === 'mindy_chat_sessions') {
      return { data: state.sessionRow, error: null };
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

let plannerTurn = 0;

beforeEach(() => {
  plannerTurn = 0;
  state.insertBehavior = 'fail';
  state.kvShouldFail = true;
  state.kvSets = [];
  state.sessionUpdates = [];
  state.sessionRow = { id: SID, user_email: ME, message_count: 2 };
  state.updateErrorsRemaining = 0;
  state.releaseHungInsert = null;
  state.insertStarted = null;
  state.pursuitDocsLoad = null;
  vi.stubEnv('GROQ_API_KEY', 'gk');
  vi.stubEnv('OPENAI_API_KEY', 'ok');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'srk');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_u: string, init: { body: string }) => {
      const b = JSON.parse(init.body);
      if (b.stream) {
        return new Response(sseBody('Here is the summary of your private pursuit document.'), { status: 200 });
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
                        name: 'search_my_pursuit_documents',
                        arguments: JSON.stringify({ pipeline_id: 'pipe-1' }),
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
      message: 'Summarize my uploaded pursuit RFP.',
    }),
  });
  const res = await POST(req as never);
  const text = await res.text();
  return { res, events: parseSseEvents(text) };
}

describe('POST /api/app/chat private-docs persistence & watchdog route regressions', () => {
  it('completed sensitive turn with failed DB writes and failed KV fallback emits private_docs_marker_unpersisted before done', async () => {
    state.insertBehavior = 'fail';
    state.kvShouldFail = true;

    const { res, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);

    const noticeIdx = events.findIndex(
      (e) => e.type === 'notice' && e.code === 'private_docs_marker_unpersisted',
    );
    const doneIdx = events.findIndex((e) => e.type === 'done');
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(doneIdx).toBeGreaterThan(noticeIdx);
    expect(state.kvSets).toContainEqual({ key: privateDocsKvKey(SID), value: '1' });
    // message_count must never drift when inserts fail.
    expect(state.sessionUpdates).toEqual([]);
  });

  it('watchdog firing during persistence waits for bounded fallback marker write before emitting turn_timeout and done', async () => {
    vi.stubEnv('CHAT_TURN_DEADLINE_MS', '60');
    state.insertBehavior = 'hang';
    state.kvShouldFail = false;

    const { res, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);

    // Watchdog wrote the KV fallback marker before closing with turn_timeout + done.
    expect(state.kvSets).toContainEqual({ key: privateDocsKvKey(SID), value: '1' });
    const errIdx = events.findIndex((e) => e.type === 'error' && e.code === 'turn_timeout');
    const doneEvents = events.filter((e) => e.type === 'done');
    expect(errIdx).toBeGreaterThan(-1);
    expect(doneEvents).toHaveLength(1);
    expect(events.findIndex((e) => e.type === 'done')).toBeGreaterThan(errIdx);
    expect(events.some((e) => e.code === 'private_docs_marker_unpersisted')).toBe(false);
  }, 10_000);

  it('watchdog firing during persistence emits private_docs_marker_unpersisted before turn_timeout and done when KV fallback also fails', async () => {
    vi.stubEnv('CHAT_TURN_DEADLINE_MS', '60');
    state.insertBehavior = 'hang';
    state.kvShouldFail = true;

    const { res, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);

    const noticeIdx = events.findIndex(
      (e) => e.type === 'notice' && e.code === 'private_docs_marker_unpersisted',
    );
    const errIdx = events.findIndex((e) => e.type === 'error' && e.code === 'turn_timeout');
    const doneIdx = events.findIndex((e) => e.type === 'done');
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(errIdx).toBeGreaterThan(noticeIdx);
    expect(doneIdx).toBeGreaterThan(errIdx);
  }, 10_000);

  it('updateSessionCount checks Supabase { error } and retries so a brand-new session does not stay hidden at message_count: 0', async () => {
    state.insertBehavior = 'ok';
    state.kvShouldFail = false;
    state.sessionRow = null; // brand-new session starts at message_count: 0 on insert
    state.updateErrorsRemaining = 1; // first Supabase .update() returns { error }

    const { res, events } = await runSensitiveTurn();
    expect(res.status).toBe(200);
    expect(events.some((e) => e.type === 'done')).toBe(true);
    // First update returned { error }; retry succeeded and moved message_count from 0 -> 2 so History lists it.
    expect(state.sessionUpdates).toHaveLength(2);
    expect(state.sessionRow?.message_count).toBe(2);
  });
});

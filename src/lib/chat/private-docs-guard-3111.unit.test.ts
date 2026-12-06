/**
 * #3111 follow-ups from #2091's Codex pre-check:
 * 1. Triple failure (full insert + marker retry + KV fallback all fail) reports privateDocsMarkerDurable: false
 *    so the route emits a notice before done and the client stops forwarding tainted history.
 * 2. Watchdog / error timing awaits the pending private-docs persist (or writes the KV fallback) bounded
 *    before sending `done`, so a fast follow-up cannot race ahead of the marker.
 * 3. message_count drift: mindy_chat_sessions.message_count is incremented ONLY after messages persist,
 *    and a newly created session whose first insert fails is cleaned up so no empty History entry remains.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as insertMod from './insert-exchange-messages';
import * as markerMod from './private-docs-marker';

const user = { session_id: 's1', role: 'user', content: 'q' };
const assistant = { session_id: 's1', role: 'assistant', content: 'a' };

function makeTable(results: Array<{ message: string } | null>) {
  let i = 0;
  return {
    insert: vi.fn(async () => ({ error: results[i++] ?? null })),
  };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('#3111 item 1: triple failure reports non-durable marker', () => {
  it('insertExchangeMessages returns { messagesPersisted: false, privateDocsMarkerDurable: false } when full insert, marker retry, and KV fallback all fail', async () => {
    const lost = vi.fn(async () => { throw new Error('kv down'); });
    const res = await insertMod.insertExchangeMessages(
      makeTable([{ message: 'db1' }, { message: 'db2' }]),
      user,
      assistant,
      { private_docs_read: true },
      lost,
    ) as unknown as { messagesPersisted: boolean; privateDocsMarkerDurable: boolean } | undefined;
    expect(res).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: false });
  });

  it('insertExchangeMessages returns { messagesPersisted: false, privateDocsMarkerDurable: true } when DB fails but KV fallback succeeds', async () => {
    const lost = vi.fn(async () => 'OK');
    const res = await insertMod.insertExchangeMessages(
      makeTable([{ message: 'db1' }, { message: 'db2' }]),
      user,
      assistant,
      { private_docs_read: true },
      lost,
    ) as unknown as { messagesPersisted: boolean; privateDocsMarkerDurable: boolean } | undefined;
    expect(res).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: true });
  });

  it('insertExchangeMessages returns { messagesPersisted: true, privateDocsMarkerDurable: true } when marker retry succeeds', async () => {
    const res = await insertMod.insertExchangeMessages(
      makeTable([{ message: 'trace too large' }, null]),
      user,
      assistant,
      { models: ['x'], private_docs_read: true },
    ) as unknown as { messagesPersisted: boolean; privateDocsMarkerDurable: boolean } | undefined;
    expect(res).toEqual({ messagesPersisted: true, privateDocsMarkerDurable: true });
  });

  it('chat route emits private_docs_marker_unpersisted notice before done on triple failure, and MindyChatPanel stops forwarding prior history', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    const panel = readFileSync(join(process.cwd(), 'src/components/app/panels/MindyChatPanel.tsx'), 'utf8');
    expect(route).toContain('PRIVATE_DOCS_MARKER_UNPERSISTED_CODE');
    expect(panel).toContain('private_docs_marker_unpersisted');
    expect(panel).toContain('excludeFromHistory');
  });
});

describe('#3111 item 2: watchdog awaits private-docs marker (bounded) before done', () => {
  it('awaitPrivateDocsMarkerBeforeDone awaits an in-flight private-docs persist and returns durable: true once it settles', async () => {
    const fn = (markerMod as Record<string, unknown>).awaitPrivateDocsMarkerBeforeDone as
      | ((opts: {
          privateDocsRead: boolean;
          pendingPersist: Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }> | null;
          writeFallbackMarker: () => Promise<unknown>;
          timeoutMs?: number;
        }) => Promise<{ durable: boolean }>)
      | undefined;
    expect(typeof fn).toBe('function');

    let finish!: (v: { messagesPersisted: boolean; privateDocsMarkerDurable: boolean }) => void;
    const pending = new Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }>((r) => { finish = r; });
    const kvFallback = vi.fn(async () => 'OK');
    const p = fn!({ privateDocsRead: true, pendingPersist: pending, writeFallbackMarker: kvFallback, timeoutMs: 500 });
    finish({ messagesPersisted: true, privateDocsMarkerDurable: true });
    expect(await p).toEqual({ durable: true });
    expect(kvFallback).not.toHaveBeenCalled();
  });

  it('when watchdog fires mid-stream before persist started, writes KV fallback before done', async () => {
    const fn = (markerMod as Record<string, unknown>).awaitPrivateDocsMarkerBeforeDone as (opts: {
      privateDocsRead: boolean;
      pendingPersist: Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }> | null;
      writeFallbackMarker: () => Promise<unknown>;
      timeoutMs?: number;
    }) => Promise<{ durable: boolean }>;
    const kvFallback = vi.fn(async () => 'OK');
    const res = await fn({ privateDocsRead: true, pendingPersist: null, writeFallbackMarker: kvFallback, timeoutMs: 200 });
    expect(res).toEqual({ durable: true });
    expect(kvFallback).toHaveBeenCalledTimes(1);
  });

  it('when in-flight persist hangs past timeoutMs, falls back to KV before returning', async () => {
    const fn = (markerMod as Record<string, unknown>).awaitPrivateDocsMarkerBeforeDone as (opts: {
      privateDocsRead: boolean;
      pendingPersist: Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }> | null;
      writeFallbackMarker: () => Promise<unknown>;
      timeoutMs?: number;
    }) => Promise<{ durable: boolean }>;
    const hanging = new Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }>(() => {});
    const kvFallback = vi.fn(async () => 'OK');
    const res = await fn({ privateDocsRead: true, pendingPersist: hanging, writeFallbackMarker: kvFallback, timeoutMs: 20 });
    expect(res).toEqual({ durable: true });
    expect(kvFallback).toHaveBeenCalledTimes(1);
  });

  it('when KV fallback also fails, returns durable: false without throwing', async () => {
    const fn = (markerMod as Record<string, unknown>).awaitPrivateDocsMarkerBeforeDone as (opts: {
      privateDocsRead: boolean;
      pendingPersist: Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }> | null;
      writeFallbackMarker: () => Promise<unknown>;
      timeoutMs?: number;
    }) => Promise<{ durable: boolean }>;
    const kvFallback = vi.fn(async () => { throw new Error('kv down'); });
    const res = await fn({ privateDocsRead: true, pendingPersist: null, writeFallbackMarker: kvFallback, timeoutMs: 50 });
    expect(res).toEqual({ durable: false });
  });

  it('chat route watchdog awaits awaitPrivateDocsMarkerBeforeDone before sending done', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    const wdStart = route.indexOf('const watchdog = setTimeout(');
    expect(wdStart).toBeGreaterThan(-1);
    const wdBlock = route.slice(wdStart, wdStart + 1800);
    expect(wdBlock).toContain('awaitPrivateDocsMarkerBeforeDone');
    expect(wdBlock).toMatch(/awaitPrivateDocsMarkerBeforeDone[\s\S]*?\.then\([\s\S]*?finalizeTimeout\(\)/);
  });
});

describe('#3111 item 3: message_count never drifts on a failed message insert', () => {
  it('existing session: message_count is NOT incremented when message insert fails', async () => {
    const persistChatExchange = (insertMod as Record<string, unknown>).persistChatExchange as
      | ((deps: {
          findSession: (id: string) => Promise<{ id: string; message_count: number | null } | null>;
          createSession: (row: { id: string; user_email: string; title: string | null; message_count: number; created_at: string; updated_at: string }) => Promise<{ error: { message: string } | null }>;
          updateSessionCount: (id: string, messageCount: number, updatedAt: string) => Promise<unknown>;
          deleteEmptySession: (id: string) => Promise<unknown>;
          messagesTable: insertMod.MessagesTable;
          onPrivateDocsMarkerLost?: () => Promise<unknown>;
        }, params: {
          email: string;
          sessionId: string;
          title: string | null;
          nowIso: string;
          userRow: Record<string, unknown>;
          assistantRow: Record<string, unknown>;
          trace?: Record<string, unknown>;
        }) => Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }>)
      | undefined;
    expect(typeof persistChatExchange).toBe('function');

    const updateSessionCount = vi.fn(async () => {});
    const deleteEmptySession = vi.fn(async () => {});
    const res = await persistChatExchange!({
      findSession: vi.fn(async () => ({ id: 's1', message_count: 4 })),
      createSession: vi.fn(async () => ({ error: null })),
      updateSessionCount,
      deleteEmptySession,
      messagesTable: makeTable([{ message: 'db err' }, { message: 'db err 2' }]),
    }, {
      email: 'u@x.com', sessionId: 's1', title: 'Hi', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { models: ['x'] },
    });
    expect(res.messagesPersisted).toBe(false);
    expect(updateSessionCount).not.toHaveBeenCalled();
    expect(deleteEmptySession).not.toHaveBeenCalled();
  });

  it('new session: created with message_count 0 and deleted if the first message insert fails (no empty History entry)', async () => {
    const persistChatExchange = (insertMod as Record<string, unknown>).persistChatExchange as Function;
    const createSession = vi.fn(async () => ({ error: null }));
    const updateSessionCount = vi.fn(async () => {});
    const deleteEmptySession = vi.fn(async () => {});
    const kvLost = vi.fn(async () => 'OK');
    const res = await persistChatExchange({
      findSession: vi.fn(async () => null),
      createSession,
      updateSessionCount,
      deleteEmptySession,
      messagesTable: makeTable([{ message: 'db err' }, { message: 'db err 2' }]),
      onPrivateDocsMarkerLost: kvLost,
    }, {
      email: 'u@x.com', sessionId: 's-new', title: 'Secret RFP', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { private_docs_read: true },
    });
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ id: 's-new', message_count: 0 }));
    expect(updateSessionCount).not.toHaveBeenCalled();
    expect(deleteEmptySession).toHaveBeenCalledWith('s-new');
    expect(kvLost).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: true });
  });

  it('new session: when session insert itself fails on a private-docs turn, still writes KV fallback marker', async () => {
    const persistChatExchange = (insertMod as Record<string, unknown>).persistChatExchange as Function;
    const kvLost = vi.fn(async () => 'OK');
    const messagesTable = makeTable([null]);
    const res = await persistChatExchange({
      findSession: vi.fn(async () => null),
      createSession: vi.fn(async () => ({ error: { message: 'sessions table down' } })),
      updateSessionCount: vi.fn(async () => {}),
      deleteEmptySession: vi.fn(async () => {}),
      messagesTable,
      onPrivateDocsMarkerLost: kvLost,
    }, {
      email: 'u@x.com', sessionId: 's-fail', title: 'Secret RFP', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { private_docs_read: true },
    });
    expect(messagesTable.insert).not.toHaveBeenCalled();
    expect(kvLost).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: true });
  });

  it('new session: on successful message insert, bumps message_count from 0 to 2', async () => {
    const persistChatExchange = (insertMod as Record<string, unknown>).persistChatExchange as Function;
    const updateSessionCount = vi.fn(async () => {});
    const deleteEmptySession = vi.fn(async () => {});
    const res = await persistChatExchange({
      findSession: vi.fn(async () => null),
      createSession: vi.fn(async () => ({ error: null })),
      updateSessionCount,
      deleteEmptySession,
      messagesTable: makeTable([null]),
    }, {
      email: 'u@x.com', sessionId: 's-ok', title: 'Hello', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { models: ['x'] },
    });
    expect(res).toEqual({ messagesPersisted: true, privateDocsMarkerDurable: true });
    expect(updateSessionCount).toHaveBeenCalledWith('s-ok', 2, '2024-01-01T00:00:00.000Z');
    expect(deleteEmptySession).not.toHaveBeenCalled();
  });
});

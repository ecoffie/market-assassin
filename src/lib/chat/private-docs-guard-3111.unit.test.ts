/**
 * #3111 follow-ups from #2091's Codex pre-check:
 * 1. Triple failure (full insert + marker retry + KV fallback all fail) reports privateDocsMarkerDurable: false
 *    so the route emits a notice before done and the client stops forwarding tainted history.
 * 2. Watchdog / error timing awaits the pending private-docs persist (or writes the KV fallback) bounded
 *    before sending `done`, and blocks non-watchdog branches from closing the stream once `turnTimedOut` is set.
 * 3. message_count drift: mindy_chat_sessions.message_count is updated ONLY after messages persist (using the exact
 *    DB count when available so concurrent turns never undercount), duplicate-key concurrent session creates continue
 *    to insert messages, failed first inserts never cascade-delete the session, and History hides 0-message stubs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { insertExchangeMessages, persistChatExchange, type MessagesTable } from './insert-exchange-messages';
import { awaitPrivateDocsMarkerBeforeDone } from './private-docs-marker';

const user = { session_id: 's1', role: 'user', content: 'q' };
const assistant = { session_id: 's1', role: 'assistant', content: 'a' };

function makeTable(results: Array<{ message: string } | null>): MessagesTable {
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
    const res = await insertExchangeMessages(
      makeTable([{ message: 'db1' }, { message: 'db2' }]),
      user,
      assistant,
      { private_docs_read: true },
      lost,
    );
    expect(res).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: false });
  });

  it('insertExchangeMessages returns { messagesPersisted: false, privateDocsMarkerDurable: true } when DB fails but KV fallback succeeds', async () => {
    const lost = vi.fn(async () => 'OK');
    const res = await insertExchangeMessages(
      makeTable([{ message: 'db1' }, { message: 'db2' }]),
      user,
      assistant,
      { private_docs_read: true },
      lost,
    );
    expect(res).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: true });
  });

  it('insertExchangeMessages returns { messagesPersisted: true, privateDocsMarkerDurable: true } when marker retry succeeds', async () => {
    const res = await insertExchangeMessages(
      makeTable([{ message: 'trace too large' }, null]),
      user,
      assistant,
      { models: ['x'], private_docs_read: true },
    );
    expect(res).toEqual({ messagesPersisted: true, privateDocsMarkerDurable: true });
  });

  it('chat route emits private_docs_marker_unpersisted notice before done on triple failure, and both MindyChatPanel and Map stop forwarding prior history', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    const panel = readFileSync(join(process.cwd(), 'src/components/app/panels/MindyChatPanel.tsx'), 'utf8');
    const mapRoute = readFileSync(join(process.cwd(), 'src/app/opportunity-map/route.ts'), 'utf8');
    expect(route).toContain('PRIVATE_DOCS_MARKER_UNPERSISTED_CODE');
    expect(route).toContain('if (privateDocsNoticeSent || clientGone || ended || (turnTimedOut && !fromWatchdog)) return;');
    expect(panel).toContain('private_docs_marker_unpersisted');
    expect(panel).toContain('excludeFromHistory');
    expect(mapRoute).toContain("ev.code==='private_docs_marker_unpersisted'");
    expect(mapRoute).toContain('privateDocsLockLost=true; sessionId=null; history=[];');
  });
});

describe('#3111 item 2: watchdog awaits private-docs marker (bounded) before done', () => {
  it('awaitPrivateDocsMarkerBeforeDone awaits an in-flight private-docs persist and returns durable: true once it settles', async () => {
    let finish!: (v: { messagesPersisted: boolean; privateDocsMarkerDurable: boolean }) => void;
    const pending = new Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }>((r) => { finish = r; });
    const kvFallback = vi.fn(async () => 'OK');
    const p = awaitPrivateDocsMarkerBeforeDone({ privateDocsRead: true, pendingPersist: pending, writeFallbackMarker: kvFallback, timeoutMs: 500 });
    finish({ messagesPersisted: true, privateDocsMarkerDurable: true });
    expect(await p).toEqual({ durable: true });
    expect(kvFallback).not.toHaveBeenCalled();
  });

  it('when watchdog fires mid-stream before persist started, writes KV fallback before done', async () => {
    const kvFallback = vi.fn(async () => 'OK');
    const res = await awaitPrivateDocsMarkerBeforeDone({ privateDocsRead: true, pendingPersist: null, writeFallbackMarker: kvFallback, timeoutMs: 200 });
    expect(res).toEqual({ durable: true });
    expect(kvFallback).toHaveBeenCalledTimes(1);
  });

  it('when in-flight persist hangs past timeoutMs, falls back to KV before returning', async () => {
    const hanging = new Promise<{ messagesPersisted: boolean; privateDocsMarkerDurable: boolean }>(() => {});
    const kvFallback = vi.fn(async () => 'OK');
    const res = await awaitPrivateDocsMarkerBeforeDone({ privateDocsRead: true, pendingPersist: hanging, writeFallbackMarker: kvFallback, timeoutMs: 20 });
    expect(res).toEqual({ durable: true });
    expect(kvFallback).toHaveBeenCalledTimes(1);
  });

  it('when KV fallback also fails, returns durable: false without throwing', async () => {
    const kvFallback = vi.fn(async () => { throw new Error('kv down'); });
    const res = await awaitPrivateDocsMarkerBeforeDone({ privateDocsRead: true, pendingPersist: null, writeFallbackMarker: kvFallback, timeoutMs: 50 });
    expect(res).toEqual({ durable: false });
  });

  it('chat route watchdog awaits awaitPrivateDocsMarkerBeforeDone before finalizeTimeout, and blocks non-watchdog sends once turnTimedOut is true', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(route).toContain('if (clientGone || ended || (turnTimedOut && !fromWatchdog)) return;');
    const wdStart = route.indexOf('const watchdog = setTimeout(');
    expect(wdStart).toBeGreaterThan(-1);
    const wdBlock = route.slice(wdStart, wdStart + 1800);
    expect(wdBlock).toContain('awaitPrivateDocsMarkerBeforeDone');
    expect(wdBlock).toMatch(/awaitPrivateDocsMarkerBeforeDone[\s\S]*?\.then\([\s\S]*?finalizeTimeout\(\)/);
  });
});

describe('#3111 item 3: message_count never drifts on a failed message insert', () => {
  it('existing session: message_count is NOT incremented when message insert fails', async () => {
    const updateSessionCount = vi.fn(async () => {});
    const res = await persistChatExchange({
      findSession: vi.fn(async () => ({ id: 's1', message_count: 4 })),
      createSession: vi.fn(async () => ({ error: null })),
      updateSessionCount,
      messagesTable: makeTable([{ message: 'db err' }, { message: 'db err 2' }]),
    }, {
      email: 'u@x.com', sessionId: 's1', title: 'Hi', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { models: ['x'] },
    });
    expect(res.messagesPersisted).toBe(false);
    expect(updateSessionCount).not.toHaveBeenCalled();
  });

  it('new session: created with message_count 0, never incremented when insert fails, and History hides 0-message rows', async () => {
    const createSession = vi.fn(async () => ({ error: null }));
    const updateSessionCount = vi.fn(async () => {});
    const kvLost = vi.fn(async () => 'OK');
    const res = await persistChatExchange({
      findSession: vi.fn(async () => null),
      createSession,
      updateSessionCount,
      messagesTable: makeTable([{ message: 'db err' }, { message: 'db err 2' }]),
      onPrivateDocsMarkerLost: kvLost,
    }, {
      email: 'u@x.com', sessionId: 's-new', title: 'Secret RFP', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { private_docs_read: true },
    });
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ id: 's-new', message_count: 0 }));
    expect(updateSessionCount).not.toHaveBeenCalled();
    expect(kvLost).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: true });

    const sessionsRoute = readFileSync(join(process.cwd(), 'src/app/api/app/chat-sessions/route.ts'), 'utf8');
    expect(sessionsRoute).toContain('.filter((s) => s.message_count !== 0)');
  });

  it('new session: when session insert fails (non-duplicate) on a private-docs turn, still writes KV fallback marker', async () => {
    const kvLost = vi.fn(async () => 'OK');
    const messagesTable = makeTable([null]);
    const res = await persistChatExchange({
      findSession: vi.fn(async () => null),
      createSession: vi.fn(async () => ({ error: { message: 'sessions table down' } })),
      updateSessionCount: vi.fn(async () => {}),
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

  it('concurrent first turn: duplicate-key session create re-verifies ownership, inserts messages for same owner, and refuses foreign owner', async () => {
    const updateSessionCount = vi.fn(async () => {});
    const messagesTable = makeTable([null]);
    const findSession = vi
      .fn<() => Promise<{ id: string; user_email?: string | null; message_count: number | null } | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 's-race', user_email: 'u@x.com', message_count: 0 });
    const res = await persistChatExchange({
      findSession,
      createSession: vi.fn(async () => ({ error: { code: '23505', message: 'duplicate key value violates unique constraint' } })),
      countSessionMessages: vi.fn(async () => 4),
      updateSessionCount,
      messagesTable,
    }, {
      email: 'u@x.com', sessionId: 's-race', title: 'Race', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { models: ['x'] },
    });
    expect(res).toEqual({ messagesPersisted: true, privateDocsMarkerDurable: true });
    expect(messagesTable.insert).toHaveBeenCalledTimes(1);
    expect(updateSessionCount).toHaveBeenCalledWith('s-race', 4, '2024-01-01T00:00:00.000Z');

    // Foreign owner winning the duplicate UUID race must NOT receive this account's private messages.
    const foreignMessages = makeTable([null]);
    const kvLost = vi.fn(async () => 'OK');
    const foreignFind = vi
      .fn<() => Promise<{ id: string; user_email?: string | null; message_count: number | null } | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 's-hijack', user_email: 'other@x.com', message_count: 0 });
    const blocked = await persistChatExchange({
      findSession: foreignFind,
      createSession: vi.fn(async () => ({ error: { code: '23505', message: 'duplicate key value violates unique constraint' } })),
      updateSessionCount: vi.fn(async () => {}),
      messagesTable: foreignMessages,
      onPrivateDocsMarkerLost: kvLost,
    }, {
      email: 'u@x.com', sessionId: 's-hijack', title: 'Secret', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { private_docs_read: true },
    });
    expect(blocked).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: true });
    expect(foreignMessages.insert).not.toHaveBeenCalled();
    expect(kvLost).toHaveBeenCalledTimes(1);
  });

  it('concurrent turns: uses exact DB message count when available instead of undercounting (existing + 2)', async () => {
    const updateSessionCount = vi.fn(async () => {});
    const res = await persistChatExchange({
      findSession: vi.fn(async () => ({ id: 's-ok', message_count: 10 })),
      createSession: vi.fn(async () => ({ error: null })),
      countSessionMessages: vi.fn(async () => 14),
      updateSessionCount,
      messagesTable: makeTable([null]),
    }, {
      email: 'u@x.com', sessionId: 's-ok', title: 'Hello', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { models: ['x'] },
    });
    expect(res).toEqual({ messagesPersisted: true, privateDocsMarkerDurable: true });
    expect(updateSessionCount).toHaveBeenCalledWith('s-ok', 14, '2024-01-01T00:00:00.000Z');
  });

  it('fails closed when findSession throws: refuses message insert and writes KV fallback marker for private-docs turns', async () => {
    const messagesTable = makeTable([null]);
    const kvLost = vi.fn(async () => 'OK');
    const res = await persistChatExchange({
      findSession: vi.fn(async () => { throw new Error('sessions lookup timeout'); }),
      createSession: vi.fn(async () => ({ error: null })),
      updateSessionCount: vi.fn(async () => {}),
      messagesTable,
      onPrivateDocsMarkerLost: kvLost,
    }, {
      email: 'u@x.com', sessionId: 's-err', title: 'Secret', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { private_docs_read: true },
    });
    expect(res).toEqual({ messagesPersisted: false, privateDocsMarkerDurable: true });
    expect(messagesTable.insert).not.toHaveBeenCalled();
    expect(kvLost).toHaveBeenCalledTimes(1);
  });

  it('updateSessionCount retry re-reads exact DB count so a concurrent turn is never undercounted', async () => {
    const countSessionMessages = vi.fn<() => Promise<number>>()
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(4); // concurrent Turn B saved while attempt 1 failed
    const updateSessionCount = vi.fn<(sid: string, count: number, updatedAt: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('transient write error'))
      .mockResolvedValueOnce(undefined);
    const res = await persistChatExchange({
      findSession: vi.fn(async () => null),
      createSession: vi.fn(async () => ({ error: null })),
      countSessionMessages,
      updateSessionCount,
      messagesTable: makeTable([null]),
    }, {
      email: 'u@x.com', sessionId: 's-retry', title: 'Hi', nowIso: '2024-01-01T00:00:00.000Z',
      userRow: user, assistantRow: assistant, trace: { models: ['x'] },
    });
    expect(res).toEqual({ messagesPersisted: true, privateDocsMarkerDurable: true });
    expect(updateSessionCount).toHaveBeenCalledTimes(2);
    expect(updateSessionCount.mock.calls[0]?.[1]).toBe(2);
    expect(updateSessionCount.mock.calls[1]?.[1]).toBe(4);
  });
});

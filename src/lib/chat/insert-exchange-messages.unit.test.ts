/**
 * Reviewer A on #2091: when the insert WITH the trace failed, the retry dropped the whole trace, including
 * private_docs_read. The next turn then found no marker and turned web search back on while private document
 * excerpts were still in the conversation. A retry must never write a turn that read private documents
 * without the marker.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { insertExchangeMessages, type MessagesTable } from './insert-exchange-messages';

const user = { session_id: 's1', role: 'user', content: 'q' };
const assistant = { session_id: 's1', role: 'assistant', content: 'a' };

function table(results: Array<{ message: string } | null>) {
  const calls: Record<string, unknown>[][] = [];
  const t: MessagesTable = {
    insert: vi.fn(async (rows: Record<string, unknown>[]) => {
      calls.push(rows);
      return { error: results[calls.length - 1] ?? null };
    }),
  };
  return { t, calls };
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('insertExchangeMessages', () => {
  it('a private-docs turn whose traced insert fails is retried WITH the marker, never without it', async () => {
    const { t, calls } = table([{ message: 'trace too large' }, null]);
    await insertExchangeMessages(t, user, assistant, { models: ['x'], big: 'y', private_docs_read: true });
    expect(calls).toHaveLength(2);
    for (const rows of calls) expect((rows[1] as { trace?: { private_docs_read?: boolean } }).trace?.private_docs_read).toBe(true);
  });

  it('if the marker retry also fails, no row is written without the marker and the fallback marker is written', async () => {
    const { t, calls } = table([{ message: 'boom' }, { message: 'boom again' }, null]);
    const lost = vi.fn(async () => 'OK');
    await insertExchangeMessages(t, user, assistant, { private_docs_read: true }, lost);
    expect(calls).toHaveLength(2);
    for (const rows of calls) expect((rows[1] as { trace?: { private_docs_read?: boolean } }).trace?.private_docs_read).toBe(true);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it('the fallback marker is not written when the marker retry succeeds, nor for ordinary turns', async () => {
    const lost = vi.fn(async () => 'OK');
    await insertExchangeMessages(table([{ message: 'x' }, null]).t, user, assistant, { private_docs_read: true }, lost);
    await insertExchangeMessages(table([{ message: 'x' }, { message: 'y' }]).t, user, assistant, { models: ['m'] }, lost);
    expect(lost).not.toHaveBeenCalled();
  });

  it('a failing fallback write is logged, never thrown into the chat turn', async () => {
    const lost = vi.fn(async () => { throw new Error('kv down'); });
    await expect(insertExchangeMessages(table([{ message: 'a' }, { message: 'b' }]).t, user, assistant, { private_docs_read: true }, lost)).resolves.toEqual({ messagesPersisted: false, privateDocsMarkerDurable: false });
  });

  it('an ordinary turn still falls back to a trace-less insert so the conversation is kept', async () => {
    const { t, calls } = table([{ message: 'column trace does not exist' }, null]);
    await insertExchangeMessages(t, user, assistant, { models: ['x'] });
    expect(calls).toHaveLength(2);
    expect(calls[1][1]).toEqual(assistant);
  });

  it('a successful first insert writes once, trace included', async () => {
    const { t, calls } = table([null]);
    await insertExchangeMessages(t, user, assistant, { private_docs_read: true });
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatchObject({ trace: { private_docs_read: true } });
  });
});

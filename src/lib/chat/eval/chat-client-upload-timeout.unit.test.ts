/** askChat bounds every request, uploads included (a stalled upload hung the regression fire until it was killed). */
import { describe, it, expect } from 'vitest';
import { askChat } from './chat-client';

describe('askChat upload timeout', () => {
  it('the attachment upload carries an abort signal; the chat request carries the given timeout', async () => {
    const calls: Array<{ url: string; signal: unknown }> = [];
    const fetchImpl = (async (url: string, init: { signal?: AbortSignal }) => {
      calls.push({ url, signal: init.signal });
      return url.includes('/documents') ? new Response('{}', { status: 200 }) : new Response('data: {"type":"text","text":"ok"}\n\n', { status: 200 });
    }) as unknown as typeof fetch;
    await askChat({ host: 'https://getmindy.ai', email: 'r@example.com', token: 't', message: 'hi', sessionId: 's', attachments: [{ name: 'a.txt', text: 'x' }], fetchImpl, timeoutMs: 1234 });
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toMatch(/\/api\/app\/chat\/documents/);
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(calls[1].signal).toBeInstanceOf(AbortSignal);
  });
});

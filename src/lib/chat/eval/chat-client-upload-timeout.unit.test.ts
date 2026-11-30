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

describe('one per-turn deadline for uploads + chat (Reviewer A on #2802)', () => {
  it('a slow upload plus a slow chat cannot exceed timeoutMs: the chat gets only what the upload left', async () => {
    const waits: number[] = [];
    const fetchImpl = (async (url: string, init: { signal?: AbortSignal }) => {
      const t0 = Date.now();
      // each request would take 400 ms, but honours its abort signal
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 400);
        init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); });
      });
      waits.push(Date.now() - t0);
      return url.includes('/documents') ? new Response('{}', { status: 200 }) : new Response('data: {"type":"text","text":"ok"}\n\n', { status: 200 });
    }) as unknown as typeof fetch;
    const t0 = Date.now();
    const turn = await askChat({ host: 'https://getmindy.ai', email: 'r@example.com', token: 't', message: 'hi', sessionId: 's', attachments: [{ name: 'a.txt', text: 'x' }], fetchImpl, timeoutMs: 600, uploadTimeoutMs: 60_000 });
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(600 + 150); // the whole turn stays inside its budget (plus scheduling slack)
    expect(turn.error).toMatch(/request: /); // the chat ran out of the shared budget, reported as an error, not a hang
  });
});

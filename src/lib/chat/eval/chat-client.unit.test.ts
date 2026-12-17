import { describe, it, expect } from 'vitest';
import { parseChatStream, askChat, isProviderQuotaFailure, PROVIDER_QUOTA_ERROR } from './chat-client';

const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}`).join('\n\n');

describe('parseChatStream', () => {
  it('reads tokens, trace evidence, actions, engine, session and stream errors', () => {
    const t = parseChatStream(sse([
      { type: 'session', sessionId: 's1' }, { type: 'mode', mode: 'research' },
      { type: 'trace', tools: [{ tool: 'get_expiring_contracts', status: 'success', result_excerpt: 'abc', result_chars: 10 }] },
      { type: 'action', id: 'a', name: 'map.save_search', needs_confirm: true }, { type: 'token', content: 'Hel' }, { type: 'token', content: 'lo' },
      { type: 'trace_usage', answer: { usage: { prompt_tokens: 5 } } },
    ]) + '\n: keep-alive\n');
    expect(t).toMatchObject({ answer: 'Hello', engine: 'research', sessionId: 's1', streamError: null, actions: [{ name: 'map.save_search', needs_confirm: true }] });
    expect(t.evidence).toEqual([expect.objectContaining({ tool: 'get_expiring_contracts', result_excerpt: 'abc', truncated: true })]);
    expect(t.usage).toHaveLength(1);
    expect(parseChatStream(sse([{ type: 'error', message: 'boom' }])).streamError).toBe('boom');
  });
  it('keeps each tool\'s run time and the route\'s timing marks, so a slow turn shows where its time went', () => {
    const t = parseChatStream(sse([
      { type: 'trace', tools: [{ tool: 'search_past_contracts', status: 'success', result_excerpt: 'x', result_chars: 1, latency_ms: 11800 }] },
      { type: 'token', content: 'ok' },
      { type: 'trace_usage', timings: { planner_calls: [{ start_ms: 40, ms: 900, ok: true }], answer_request_ms: 12900, first_model_token_ms: 13600 } },
    ]));
    expect(t.evidence[0].latency_ms).toBe(11800);
    expect(t.usage[0]).toMatchObject({ timings: { answer_request_ms: 12900, first_model_token_ms: 13600 } });
    expect(parseChatStream(sse([{ type: 'trace', tools: [{ tool: 'a', status: 'success' }] }])).evidence[0].latency_ms).toBeNull();
  });
  it('a turn_failed event marks the turn failed even though the apology arrives as tokens', () => {
    const quota = parseChatStream(sse([{ type: 'turn_failed', reason: 'provider_quota' }, { type: 'token', content: 'I could not finish this research.' }]));
    expect(quota.streamError).toBe(PROVIDER_QUOTA_ERROR);
    expect(isProviderQuotaFailure(quota.streamError)).toBe(true);
    const other = parseChatStream(sse([{ type: 'turn_failed', reason: 'provider_error' }]));
    expect(other.streamError).toBe('turn failed: provider_error');
    expect(isProviderQuotaFailure(other.streamError)).toBe(false);
    expect(isProviderQuotaFailure(null)).toBe(false);
  });
});

describe('askChat', () => {
  it('uploads attachments to the same session, then asks with the token; HTTP failures become errors', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('/documents')) return new Response('{}', { status: 201 });
      return new Response(sse([{ type: 'token', content: 'ok' }]), { status: 200 });
    }) as unknown as typeof fetch;
    const t = await askChat({ host: 'https://x', email: 'r@example.com', token: 'tok', message: 'q', sessionId: 'sid', attachments: [{ name: 'f.txt', text: 'SYNTHETIC' }], fetchImpl });
    expect(t).toMatchObject({ answer: 'ok', error: null });
    expect(calls[0].url).toBe('https://x/api/app/chat/documents?email=r%40example.com&session_id=sid');
    expect(JSON.parse(String(calls[1].init.body))).toMatchObject({ email: 'r@example.com', message: 'q', sessionId: 'sid' });
    expect((calls[1].init.headers as Record<string, string>)['x-mi-auth-token']).toBe('tok');
    const bad = await askChat({ host: 'https://x', email: 'e', token: 't', message: 'q', sessionId: 's', fetchImpl: (async () => new Response('', { status: 401 })) as unknown as typeof fetch });
    expect(bad.error).toBe('HTTP 401');
  });
});

describe('source ledger (multi-turn evals re-send it, as the app does)', () => {
  it('parseChatStream keeps the answer ledger; askChat returns it and sends history sources unchanged', async () => {
    const ledger = { v: 1, entries: [{ n: 1, id: '36C24825C0020' }] };
    expect(parseChatStream(sse([{ type: 'sources', ledger }, { type: 'token', content: 'a' }])).ledger).toEqual(ledger);
    expect(parseChatStream(sse([{ type: 'sources', ledger: [1] }])).ledger).toBeUndefined();
    expect(parseChatStream(sse([{ type: 'token', content: 'a' }]))).not.toHaveProperty('ledger');
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(sse([{ type: 'sources', ledger }, { type: 'token', content: 'ok' }]), { status: 200 });
    }) as unknown as typeof fetch;
    const history = [{ role: 'user' as const, content: 'q1' }, { role: 'assistant' as const, content: 'a1', sources: ledger }];
    const t = await askChat({ host: 'https://x', email: 'e', token: 't', message: 'q2', sessionId: 's', history, fetchImpl });
    expect(t.ledger).toEqual(ledger);
    expect(body.history).toEqual(history);
  });
});

describe('token expiry warning (5 days ahead)', () => {
  const tok = (expMs: number) => `${Buffer.from(JSON.stringify({ email: 'r@example.com', exp: expMs })).toString('base64url')}.sig`;
  const now = new Date('2026-11-29T00:00:00Z');
  it('silent until 5 days out; warns with the re-mint step; says expired after', async () => {
    const { tokenExpiry, tokenExpiryWarning } = await import('./chat-client');
    expect(tokenExpiry(tok(now.getTime() + 1000))?.toISOString()).toBe('2026-11-29T00:00:01.000Z');
    expect(tokenExpiryWarning(tok(now.getTime() + 10 * 86_400_000), now)).toBeNull();
    expect(tokenExpiryWarning(tok(now.getTime() + 5 * 86_400_000), now)).toMatch(/expires in 5 days\. Re-mint it with scripts\/provision-regression-account\.ts --mint-token/);
    expect(tokenExpiryWarning(tok(now.getTime() - 1), now)).toMatch(/has expired/);
    expect(tokenExpiryWarning('garbage', now)).toMatch(/could not be read/);
  });
});

import { describe, it, expect } from 'vitest';
import { judgeBenchmark, openRouterJudgeClient, isOpenRouterJudge } from './benchmark-judge';
import { judgeFamilyConflict } from './eval-run';

/** A fake fetch that answers OpenRouter-style and records the request bodies. */
function fakeFetch(replies: Array<{ body: unknown; status?: number; usage?: Record<string, number> | null; finish?: string }>) {
  const calls: Array<{ url: string; body: Record<string, any>; auth: string }> = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), auth: String((init.headers as Record<string, string>).authorization) });
    const r = replies.shift()!;
    const usage = r.usage === null ? undefined : (r.usage ?? { prompt_tokens: 100, completion_tokens: 20, cost: 0.0012 });
    const json = (r.status ?? 200) === 200
      ? { choices: [{ message: { content: '```json\n' + JSON.stringify(r.body) + '\n```' }, finish_reason: r.finish ?? 'stop' }], ...(usage ? { usage } : {}) }
      : { error: r.body };
    return { ok: (r.status ?? 200) === 200, status: r.status ?? 200, json: async () => json } as Response;
  }) as unknown as typeof fetch;
  return { f, calls };
}

const BASE = { answer: 'The incumbent is Acme Facilities.', evidence: '{"incumbent":"Acme Facilities"}' };
const EXTRACT = { facts: [{ fact: 'The incumbent is Acme Facilities', kind: 'incumbent', supported: true, evidence_quote: '"incumbent":"Acme Facilities"' }] };
const CHECK = { checks: [{ index: 0, status: 'present', answer_quote: 'Acme Facilities' }], invented_entities: [] };

describe('OpenRouter judge (a cross-family judge for Claude-answered cases)', () => {
  it('a <maker>/<model> id is an OpenRouter judge; a Claude answer has no family clash with it', () => {
    expect(isOpenRouterJudge('google/gemini-4-neon')).toBe(true);
    expect(isOpenRouterJudge('claude-sonnet-5-5')).toBe(false);
    expect(judgeFamilyConflict('google/gemini-4-neon', ['claude-opus-5-5'])).toBeNull();
    expect(judgeFamilyConflict('google/gemini-4-neon', ['gpt-6.1-terra'])).toBeNull();
    expect(judgeFamilyConflict('claude-sonnet-5-5', ['claude-opus-5-5'])).not.toBeNull();
  });

  it('judges a Claude answer: strict JSON schema request, fences stripped, OpenRouter charge passed as cost_usd', async () => {
    const { f, calls } = fakeFetch([{ body: EXTRACT }, { body: CHECK }]);
    const seen: Array<[string, unknown]> = [];
    const r = await judgeBenchmark(
      { ask: { answer: 'Acme Facilities holds it.', evidence: '{"incumbent":"Acme Facilities"}' }, baseline: BASE },
      { client: openRouterJudgeClient('test-key', f), model: 'google/gemini-4-neon', answeringModel: 'claude-haiku-5-5', onUsage: (m, u) => seen.push([m, u]) },
    );
    expect(r.checks.map((c) => c.status)).toEqual(['present']);
    expect(r.model).toBe('google/gemini-4-neon');
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(calls[0].auth).toBe('Bearer test-key');
    expect(calls[0].body.model).toBe('google/gemini-4-neon');
    expect(calls[0].body.response_format.type).toBe('json_schema');
    expect(calls[0].body.response_format.json_schema.strict).toBe(true);
    expect(calls[0].body.messages[0].role).toBe('system');
    expect(calls[0].body.usage).toEqual({ include: true });
    expect(seen[0]).toEqual(['google/gemini-4-neon', { input_tokens: 100, output_tokens: 20, cost_usd: 0.0012 }]);
  });

  it('a response without a reported charge leaves cost_usd unset (unmeasured, never $0)', async () => {
    const { f } = fakeFetch([{ body: CHECK, usage: { prompt_tokens: 5, completion_tokens: 1 } }]);
    const seen: unknown[] = [];
    await judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: null }, { client: openRouterJudgeClient('k', f), model: 'google/gemini-4-neon', onUsage: (_m, u) => seen.push(u) });
    expect(seen[0]).toEqual({ input_tokens: 5, output_tokens: 1 });
  });

  it('a non-finite reported charge is unmeasured, not a cost', async () => {
    const { f } = fakeFetch([{ body: CHECK, usage: { prompt_tokens: 5, completion_tokens: 1, cost: Number.NaN } }]);
    const seen: unknown[] = [];
    await judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: null }, { client: openRouterJudgeClient('k', f), model: 'google/gemini-4-neon', onUsage: (_m, u) => seen.push(u) });
    expect(seen[0]).toEqual({ input_tokens: 5, output_tokens: 1 });
  });

  it('a content-filtered reply is a refusal and fails the judge call', async () => {
    const { f } = fakeFetch([{ body: CHECK, finish: 'content_filter' }]);
    await expect(judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: null }, { client: openRouterJudgeClient('k', f), model: 'google/gemini-4-neon' })).rejects.toThrow('judge stopped: refusal');
  });

  it('an HTTP error, a truncated reply, or a missing key fails the judge call (the case stays ungraded)', async () => {
    const http = fakeFetch([{ body: { message: 'rate limited' }, status: 429 }]);
    await expect(judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: null }, { client: openRouterJudgeClient('k', http.f), model: 'google/gemini-4-neon' })).rejects.toThrow(/HTTP 429/);
    const cut = fakeFetch([{ body: CHECK, finish: 'length' }]);
    await expect(judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: null }, { client: openRouterJudgeClient('k', cut.f), model: 'google/gemini-4-neon' })).rejects.toThrow(/max_tokens/);
    const nokey = fakeFetch([]);
    await expect(judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: null }, { client: openRouterJudgeClient('', nokey.f), model: 'google/gemini-4-neon' })).rejects.toThrow(/OPENROUTER_API_KEY/);
    expect(nokey.calls).toHaveLength(0);
  });
});

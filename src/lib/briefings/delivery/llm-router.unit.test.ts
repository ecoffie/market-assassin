/** The caller's cancel signal reaches every provider, and a cancelled call never falls back to another paid model. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateBriefingJson } from './llm-router';

const KEYS = { 'api.openai.com': 'OPENAI_API_KEY', 'api.groq.com': 'GROQ_API_KEY', 'api.anthropic.com': 'ANTHROPIC_API_KEY' } as const;
const calls: Array<{ host: string; signal?: AbortSignal | null }> = [];
beforeEach(() => {
  calls.length = 0;
  vi.stubEnv('BRIEFING_ANTHROPIC_API_KEY', '');
  for (const k of Object.values(KEYS)) vi.stubEnv(k, 'fake');
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ host: new URL(url).host, signal: init.signal });
    return new Response('busy', { status: 429 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const run = (signal?: AbortSignal) => generateBriefingJson('weekly', 's', 'p', 100, signal);

it('without a signal every provider is tried as before, and only Groq carries its own time limit', async () => {
  await expect(run()).rejects.toThrow('All LLM providers failed');
  expect(new Set(calls.map((c) => c.host))).toEqual(new Set(Object.keys(KEYS)));
  for (const c of calls) expect(!!c.signal).toBe(c.host === 'api.groq.com');
});

it('with a signal, cancelling it cancels the request at every provider', async () => {
  const abort = new AbortController();
  await expect(run(abort.signal)).rejects.toThrow('All LLM providers failed');
  expect(new Set(calls.map((c) => c.host))).toEqual(new Set(Object.keys(KEYS)));
  abort.abort();
  for (const c of calls) expect(c.signal?.aborted).toBe(true);
});

it('once cancelled, no further provider is called', async () => {
  const abort = new AbortController();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push({ host: new URL(url).host }); abort.abort(); throw new Error('aborted'); }));
  await expect(run(abort.signal)).rejects.toThrow('cancelled by the caller');
  expect(calls).toHaveLength(1);
});

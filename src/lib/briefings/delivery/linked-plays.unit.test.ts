import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Router = typeof import('./llm-router');
const h = vi.hoisted(() => ({ answer: null as null | ((prompt: string) => Promise<string>), real: null as unknown }));
vi.mock('./llm-router', async (orig) => {
  const real = await orig<Router>();
  return { ...real, generateBriefingJson: async (...a: Parameters<Router['generateBriefingJson']>) => (h.answer ? { text: await h.answer(a[2]), provider: 'fake', model: 'fake' } : real.generateBriefingJson(...a)) };
});
import { fetchUntil, generateLinkedPlays, LINKED_PLAY_TIMEOUT_MS, playTargets, wantedByConfirmed } from './linked-plays';

const opp = (sourceId: string, over = {}) => ({ sourceId, title: 'Systems support', agency: 'Department of Education', incumbent: 'Example Holder LLC', value: 1, status: 'Expiring 2027-05-01', ...over });
const good = { strategyName: ' Team up ', suggestedOpener: 'Hello', whyTarget: ['Holds the work', 7, ''], whoToContact: 'BD Director' };
beforeEach(() => { for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); h.answer = null; });

describe('generateLinkedPlays', () => {
  it('stamps the record id and holder, and drops malformed list values', async () => {
    h.answer = async () => JSON.stringify({ ...good, sourceId: 'OTHER', targetCompany: 'Other Inc' });
    expect(await generateLinkedPlays([opp('A-1')])).toEqual([{
      sourceId: 'A-1', playNumber: 1, strategyName: 'Team up', targetCompany: 'Example Holder LLC', whyTarget: ['Holds the work'], whoToContact: [], suggestedOpener: 'Hello', followUpMessage: '',
    }]);
  });

  it('leaves out an answer with no strategy or opener, or that is not an object', async () => {
    for (const a of [JSON.stringify({ ...good, strategyName: '' }), JSON.stringify({ ...good, suggestedOpener: 5 }), 'null', '[]', 'sorry']) {
      h.answer = async () => a;
      expect(await generateLinkedPlays([opp('A-1')])).toEqual([]);
    }
  });

  it('removes a full date that is not in the record', async () => {
    h.answer = async () => JSON.stringify({ ...good, suggestedOpener: 'Ends 2027-05-01, meet on 2027-02-02' });
    expect((await generateLinkedPlays([opp('A-1')]))[0].suggestedOpener).toBe('Ends 2027-05-01, meet on (date not in source data)');
  });

  it('a call that never answers is abandoned at the time limit, and the others are kept', async () => {
    vi.useFakeTimers();
    h.answer = (p) => (p.includes('Slow work') ? new Promise<string>(() => undefined) : Promise.resolve(JSON.stringify(good)));
    const done = generateLinkedPlays([opp('SLOW', { title: 'Slow work' }), opp('A-1')]);
    await vi.advanceTimersByTimeAsync(LINKED_PLAY_TIMEOUT_MS);
    expect((await done).map((p) => p.sourceId)).toEqual(['A-1']);
  });

  it('REAL router: the time limit cancels the request and no fallback model is ever called', async () => {
    vi.useFakeTimers();
    for (const k of ['OPENAI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY']) vi.stubEnv(k, 'fake');
    const calls: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
      calls.push(init.signal!);
      init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
    })));
    const done = generateLinkedPlays([opp('A-1')], { timeoutMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toEqual([]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);
    expect(calls[0].aborted).toBe(true);
  });
});

it('playTargets: trims ids, takes each once, and needs a real holder that someone wants', () => {
  const rows = [opp(' A-1 ', { incumbent: ' Example Holder LLC ' }), opp('A-1'), opp('  '), opp('B', { incumbent: '' }), opp('C', { incumbent: 'Unknown' }), opp('D', { title: 'no' }), null];
  expect(playTargets(rows, (o) => o.title !== 'no').map((o) => [o.sourceId, o.incumbent])).toEqual([['A-1', 'Example Holder LLC']]);
  expect(playTargets({}, () => true)).toEqual([]);
});

it('wantedByConfirmed: a known agency on the list of a customer the template can reach', () => {
  const ed = opp('A-1');
  const c = (agencies: string[], naics = ['541511'], agencies_source = 'user_confirmed') => [{ naics_codes: naics, agencies, agencies_source }];
  expect(wantedByConfirmed(c(['Department of Education']), ['541512'])(ed)).toBe(true);
  expect(wantedByConfirmed(c(['Department of Veterans Affairs']), ['541512'])(ed)).toBe(false);
  expect(wantedByConfirmed(c(['not an agency']), ['541512'])(ed)).toBe(false);
  expect(wantedByConfirmed(c(['Department of Education'], ['236220']), ['541512'])(ed)).toBe(false);
  expect(wantedByConfirmed(c([], []), ['541512'])(ed)).toBe(false);
  expect(wantedByConfirmed(c(['Department of Education'], ['541512'], 'auto_seeded'), ['541512'])(ed)).toBe(false);
});

describe('fetchUntil', () => {
  it('sends normally before the deadline and keeps the caller\'s own signal', async () => {
    const send = vi.fn(async (_i: unknown, init?: RequestInit) => new Response(String(init!.signal!.aborted)));
    const own = new AbortController();
    const f = fetchUntil(Date.now() + 60_000, send as typeof fetch);
    expect(await (await f('https://x', { signal: own.signal })).text()).toBe('false');
    own.abort();
    expect(send.mock.calls[0][1]!.signal!.aborted).toBe(true);
  });

  it('cancels a request in flight at the deadline, and never sends one after it', async () => {
    vi.useFakeTimers();
    const send = vi.fn((_i: unknown, init?: RequestInit) => new Promise<Response>((_, no) => init!.signal!.addEventListener('abort', () => no(new Error('aborted')))));
    const f = fetchUntil(Date.now() + 1_000, send as typeof fetch);
    const first = expect(f('https://x')).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(1_000);
    await first;
    await expect(f('https://x')).rejects.toThrow('past the deadline');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('REAL audience lookup: a slow first query at the deadline starts no further query', async () => {
    vi.useFakeTimers();
    const { createClient } = await import('@supabase/supabase-js');
    const { fetchBriefingAudienceCandidates } = await import('./rollout');
    const sent: string[] = [];
    // A database that ignores cancellation: the first query answers 2 seconds after the deadline.
    const slow = ((url: string) => { sent.push(String(url)); return new Promise<Response>((r) => setTimeout(() => r(new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })), 12_000)); }) as typeof fetch;
    const db = createClient('https://fake.supabase.co', 'fake', { auth: { persistSession: false }, global: { fetch: fetchUntil(Date.now() + 10_000, slow) } });
    const done = fetchBriefingAudienceCandidates(db).then(() => 'ok', () => 'stopped');
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(sent).toHaveLength(1);
  });
});

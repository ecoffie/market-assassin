/**
 * Award-detail timeouts (Release Bay diagnosis, 2026-12-21): the PIID search and the detail fetch had no per-call time
 * box, so one hung USAspending call spent the route's whole maxDuration and the user got a platform 504
 * (FUNCTION_INVOCATION_TIMEOUT) instead of the route's "unavailable". A call that runs out of time must read as
 * UNAVAILABLE: never not_found (that would trigger the announced-award fallback) and never a narrower answer.
 */
import { describe, it, expect } from 'vitest';
import { fetchAwardDetailChecked, resolvePiidToIdChecked } from './award-detail';

/** A fetcher that never answers and ignores the abort signal: the worst case. */
const hangs = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;

const searchPage = (rows: Array<Record<string, unknown>>) => ({
  ok: true, status: 200, json: async () => ({ results: rows, page_metadata: { hasNext: false } }),
}) as unknown as Response;

const row = (id: string) => ({ 'Award ID': 'W912DY24C0012', generated_internal_id: id, 'Recipient Name': 'ACME' });

describe('resolvePiidToIdChecked: a hung USAspending search is unavailable within its budget', () => {
  it('a search that never answers returns unavailable, not not_found', async () => {
    const t0 = Date.now();
    const r = await resolvePiidToIdChecked('W912DY24C0012', hangs, {}, { budgetMs: 80, hedgeMs: 50 });
    expect(r.state).toBe('unavailable');
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('a hung second type group is unavailable, never "found" from the first group alone', async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      return calls === 1 ? searchPage([row('CONT_AWD_A')]) : new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const r = await resolvePiidToIdChecked('W912DY24C0012', fetcher, {}, { budgetMs: 200, hedgeMs: 50 });
    expect(r.state).toBe('unavailable');
  });

  it('a body read that never finishes is unavailable', async () => {
    const fetcher = (async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) })) as unknown as typeof fetch;
    const r = await resolvePiidToIdChecked('W912DY24C0012', fetcher, {}, { budgetMs: 80, hedgeMs: 50 });
    expect(r.state).toBe('unavailable');
  });

  it('aborts the request it gave up on', async () => {
    const seen: AbortSignal[] = [];
    const fetcher = ((_u: string, init?: RequestInit) => { seen.push(init!.signal!); return new Promise<Response>(() => {}); }) as unknown as typeof fetch;
    await resolvePiidToIdChecked('W912DY24C0012', fetcher, {}, { budgetMs: 80, hedgeMs: 50 });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toHaveLength(2); // both type groups, side by side
    expect(seen.every((s) => s.aborted)).toBe(true);
  });

  it('fast answers are unchanged: one exact match is found', async () => {
    let calls = 0;
    const fetcher = (async () => { calls += 1; return searchPage(calls === 1 ? [row('CONT_AWD_A')] : []); }) as unknown as typeof fetch;
    const r = await resolvePiidToIdChecked('W912DY24C0012', fetcher);
    expect(r).toMatchObject({ state: 'found', value: 'CONT_AWD_A' });
  });
});

describe('one retry inside the budget: USAspending answers fast or hangs, so a second attempt usually lands', () => {
  it('a search whose first attempt hangs is covered by a second and found', async () => {
    let contractCalls = 0;
    const fetcher = (async (_u: string, init?: RequestInit) => {
      if (String(init?.body).includes('IDV_')) return searchPage([]);
      contractCalls += 1;
      return contractCalls === 1 ? new Promise<Response>(() => {}) : searchPage([row('CONT_AWD_A')]);
    }) as unknown as typeof fetch;
    const r = await resolvePiidToIdChecked('W912DY24C0012', fetcher, {}, { budgetMs: 2_000, hedgeMs: 50 });
    expect(r).toMatchObject({ state: 'found', value: 'CONT_AWD_A' });
    expect(contractCalls).toBe(2);
  });

  // Measured 2026-12-23 on 10 real contracts: the contract search took a median of 11 s, 7 of 10 over the old 3 s cap.
  it('a SLOW answer is used, not thrown away: the search and the detail both wait past the hedge', async () => {
    const slow = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 150));
    const search = (async (_u: string, init?: RequestInit) => (String(init?.body).includes('IDV_') ? slow(searchPage([])) : slow(searchPage([row('CONT_AWD_A')])))) as unknown as typeof fetch;
    expect(await resolvePiidToIdChecked('W912DY24C0012', search, {}, { budgetMs: 1_000, hedgeMs: 50 })).toMatchObject({ state: 'found', value: 'CONT_AWD_A' });
    const detail = (async () => slow({ ok: true, status: 200, json: async () => ({ piid: 'W912DY24C0012' }) })) as unknown as typeof fetch;
    expect((await fetchAwardDetailChecked('CONT_AWD_A', detail, { timeoutMs: 1_000, hedgeMs: 50 })).state).toBe('found');
  });

  it('a detail fetch whose first attempt hangs is retried and found', async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      if (calls === 1) return new Promise<Response>(() => {});
      return { ok: true, status: 200, json: async () => ({ piid: 'W912DY24C0012', recipient: { recipient_name: 'ACME' } }) };
    }) as unknown as typeof fetch;
    const r = await fetchAwardDetailChecked('CONT_AWD_A', fetcher, { timeoutMs: 2_000, hedgeMs: 50 });
    expect(r.state).toBe('found');
    expect(calls).toBe(2);
  });

  it('retries at most once, and never past the budget', async () => {
    let calls = 0;
    const fetcher = (() => { calls += 1; return new Promise<Response>(() => {}); }) as unknown as typeof fetch;
    const t0 = Date.now();
    const r = await fetchAwardDetailChecked('CONT_AWD_A', fetcher, { timeoutMs: 600, hedgeMs: 50 });
    expect(r.state).toBe('unavailable');
    expect(calls).toBe(2);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('an HTTP error is an answer, not retried', async () => {
    let calls = 0;
    const fetcher = (async () => { calls += 1; return { ok: false, status: 500, json: async () => ({}) }; }) as unknown as typeof fetch;
    const r = await fetchAwardDetailChecked('CONT_AWD_A', fetcher, { timeoutMs: 2_000, hedgeMs: 50 });
    expect(r.state).toBe('unavailable');
    expect(calls).toBe(1);
  });
});

describe('fetchAwardDetailChecked: a hung detail call is unavailable within its time box', () => {
  it('a request that never answers is unavailable, not not_found', async () => {
    const t0 = Date.now();
    const r = await fetchAwardDetailChecked('CONT_AWD_A', hangs, { timeoutMs: 50 });
    expect(r.state).toBe('unavailable');
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('a body read that never finishes is unavailable', async () => {
    const fetcher = (async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) })) as unknown as typeof fetch;
    const r = await fetchAwardDetailChecked('CONT_AWD_A', fetcher, { timeoutMs: 50 });
    expect(r.state).toBe('unavailable');
  });

  it('a 404 is still a confirmed not_found', async () => {
    const fetcher = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
    expect((await fetchAwardDetailChecked('CONT_AWD_A', fetcher, { timeoutMs: 50 })).state).toBe('not_found');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseRobots, MIN_CRAWL_DELAY_S } from './robots';
import { parseProtestFeed, pubDateToIso, PROTEST_FEED_URL } from './feed';
import {
  EMPTY_STATE, ROBOTS_URL, planStep, runCollectorStep,
  type CollectorState, type CollectorStore,
} from './collector';
import type { DecisionRecord } from './dataset';

const UA = 'Mindy-Institute (hello@getmindy.ai)';
// The rules the user verified on gao.gov's robots.txt (2026-12-04), plus a blanket allow.
const GAO_ROBOTS = `User-agent: *
Crawl-delay: 420
Disallow: /legal/bid-protests/search?*
Disallow: /legal/bid-protests/search?
`;

describe('parseRobots', () => {
  it('blocks the docket search and allows feed and decision pages under the verified rules', () => {
    const p = parseRobots(GAO_ROBOTS, UA);
    expect(p.isAllowed('/legal/bid-protests/search?q=x')).toBe(false);
    expect(p.isAllowed('/rss/reportslegal.xml')).toBe(true);
    expect(p.isAllowed('/products/b-423456.2')).toBe(true);
    expect(p.crawlDelaySeconds).toBe(420);
  });
  it('uses the longest match, Allow winning a tie, and honours $ anchors', () => {
    const p = parseRobots('User-agent: *\nDisallow: /products/\nAllow: /products/b-*\nDisallow: /rss/*.xml$\n', UA);
    expect(p.isAllowed('/products/gao-26-1')).toBe(false);
    expect(p.isAllowed('/products/b-423456')).toBe(true);
    expect(p.isAllowed('/rss/x.xml')).toBe(false);
    expect(p.isAllowed('/rss/x.xml?y')).toBe(true);
  });
  it('prefers a group naming our agent over *', () => {
    const p = parseRobots('User-agent: *\nDisallow:\n\nUser-agent: mindy-institute\nDisallow: /\n', UA);
    expect(p.matchedAgent).toBe('mindy-institute');
    expect(p.isAllowed('/rss/a.xml')).toBe(false);
  });
  it('never waits less than the floor, and waits longer when the file asks', () => {
    expect(parseRobots('User-agent: *\nCrawl-delay: 5\n', UA).crawlDelaySeconds).toBe(MIN_CRAWL_DELAY_S);
    expect(parseRobots('User-agent: *\nCrawl-delay: 900\n', UA).crawlDelaySeconds).toBe(900);
  });
});

describe('parseProtestFeed', () => {
  it('accepts all published docket numbers and skips CRA opinions and reports in the recorded Legal Decisions feed', () => {
    const xml = readFileSync(new URL('./__fixtures__/gao-legal-decisions-2026-12-06.xml', import.meta.url), 'utf8');
    const { items, skipped } = parseProtestFeed(xml);
    expect(items.length + skipped).toBe(25);
    expect(items).toContainEqual(expect.objectContaining({
      url: 'https://www.gao.gov/products/b-424763%2Cb-424763.2',
      bNumbers: ['B-424763', 'B-424763.2'],
    }));
    expect(items.some(({ url }) => url.includes('b-338944') || url.includes('/gao-27-'))).toBe(false);
  });
  it('does not shift a late-evening date into the next UTC day', () => {
    expect(pubDateToIso('Tue, 13 Jan 2026 23:30:00 -0500')).toBe('2026-01-13');
    expect(pubDateToIso('garbage')).toBeNull();
  });
});

// ---- the one-request-per-run collector ----
const T0 = Date.parse('2026-01-15T12:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000);

function fakeFetch(routes: Record<string, { status: number; body?: string } | Error>) {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(url);
    const r = routes[url];
    if (r instanceof Error) throw r;
    if (!r) return new Response('not found', { status: 404 });
    return new Response(r.body ?? '', { status: r.status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function fakeStore(existing: string[] = []) {
  const stored: DecisionRecord[] = [];
  const store: CollectorStore = {
    async existingBNumbers(bs) { return new Set(bs.filter((b) => existing.includes(b) || stored.some((s) => s.b_numbers.includes(b)))); },
    async upsertDecision(r) { stored.push(r); },
  };
  return { store, stored };
}

const feed = readFileSync(new URL('./__fixtures__/gao-legal-decisions-2026-12-06.xml', import.meta.url), 'utf8');

describe('runCollectorStep', () => {
  it('stores RSS metadata once and never fetches a decision page', async () => {
    const f = fakeFetch({ [ROBOTS_URL]: { status: 200, body: GAO_ROBOTS }, [PROTEST_FEED_URL]: { status: 200, body: feed } });
    const { store, stored } = fakeStore(['B-424763.2']);
    let state: CollectorState = EMPTY_STATE;
    for (const seconds of [0, 60, 420, 840, 86400, 86820, 87240]) {
      state = (await runCollectorStep(state, { fetch: f.fn, store, now: at(seconds) })).state;
    }
    expect(f.calls).toEqual([ROBOTS_URL, PROTEST_FEED_URL, ROBOTS_URL, PROTEST_FEED_URL]);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.some((row) => row.b_numbers.includes('B-424763'))).toBe(false);
    expect(stored.every((row) => row.decision_text === null && row.raw_text)).toBe(true);
    expect(state.last_data_advance).toBe(at(420).toISOString());
  });
  it('fails closed if robots cannot be read', async () => {
    const f = fakeFetch({ [ROBOTS_URL]: { status: 403 } });
    const { store } = fakeStore();
    const first = await runCollectorStep(EMPTY_STATE, { fetch: f.fn, store, now: at(0) });
    const next = await runCollectorStep(first.state, { fetch: f.fn, store, now: at(420) });
    expect(next.action).toBe('blocked');
    expect(f.calls).toEqual([ROBOTS_URL]);
  });
  it('honors the last readable crawl delay even when robots rules expire', () => {
    const state = { ...EMPTY_STATE, robots_text: 'User-agent: *\nCrawl-delay: 900',
      robots_fetched_at: at(0).toISOString(), last_request_at: at(89400).toISOString() };
    expect(planStep(state, at(90000).getTime()).action).toBe('wait');
  });
  it('keeps the feed timeout attached while reading the body', async () => {
    const pending = new AbortController();
    const state = { ...EMPTY_STATE, robots_status: 200, robots_text: GAO_ROBOTS, robots_fetched_at: at(0).toISOString() };
    const { store } = fakeStore();
    const fetch: typeof globalThis.fetch = async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => controller.error(new Error('body timed out')), { once: true });
        queueMicrotask(() => pending.abort());
      },
    }));
    const result = await runCollectorStep(state, { fetch, store, now: at(420), signal: pending.signal });
    expect(result).toMatchObject({ action: 'feed', outcome: 'error' });
    expect(result.detail).toContain('body timed out');
    expect(result.state.last_successful_check).toBeNull();
  });
});

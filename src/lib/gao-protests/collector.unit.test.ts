import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseRobots, MIN_CRAWL_DELAY_S } from './robots';
import { buildCollectedRecord, collectorDecisionId, htmlToText, parseProtestFeed, pubDateToIso, PROTEST_FEED_URL } from './feed';
import {
  EMPTY_STATE, ROBOTS_URL, MAX_PAGE_ATTEMPTS, planStep, runCollectorStep,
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

const FEED = `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>Acme Federal Services, LLC</title><link>https://www.gao.gov/products/b-423456.2</link>
<description>Acme protests the award of a contract.</description><pubDate>Tue, 13 Jan 2026 16:02:11 -0500</pubDate><guid isPermaLink="false">/products/b-423456.2</guid></item>
<item><title><![CDATA[Smith &amp; Jones, Inc.]]></title><link>https://www.gao.gov/products/b-423500</link>
<description>Smith and Jones protests the issuance of an order.</description><pubDate>Wed, 14 Jan 2026 09:00:00 -0500</pubDate></item>
<item><title>A report, not a decision</title><link>https://www.gao.gov/products/gao-26-108092</link></item>
</channel></rss>`;

describe('parseProtestFeed', () => {
  it('keeps decision pages, skips anything else, and reads the date as written', () => {
    const { items, skipped } = parseProtestFeed(FEED);
    expect(skipped).toBe(1);
    expect(items).toEqual([
      { url: 'https://www.gao.gov/products/b-423456.2', bNumber: 'B-423456.2', title: 'Acme Federal Services, LLC', publishedDate: '2026-01-13' },
      { url: 'https://www.gao.gov/products/b-423500', bNumber: 'B-423500', title: 'Smith & Jones, Inc.', publishedDate: '2026-01-14' },
    ]);
  });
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

describe('buildCollectedRecord', () => {
  const item = { url: 'https://www.gao.gov/products/b-423456.2', bNumber: 'B-423456.2', title: 'Acme', publishedDate: '2026-01-13' };
  it('extracts the decision from "Matter of:" and drops scripts and navigation', () => {
    const html = '<html><script>var x=1</script><nav>Skip to main content</nav><main><p>Matter of: Acme</p><p>The protest is denied.</p></main></html>';
    expect(htmlToText(html)).not.toContain('var x');
    const r = buildCollectedRecord(item, html, '2026-01-14')!;
    expect(r).toMatchObject({
      text_status: 'decision_found', primary_b_number: 'B-423456', b_numbers: ['B-423456.2'],
      source_dataset: 'gao.gov', source_version: '2026-01-14', source_license: 'us-government-work', raw_fragment_count: 1,
    });
    expect(r.decision_text).toBe('Matter of: Acme\nThe protest is denied.');
    expect(r.id).toMatch(/^[0-9a-f]{32}$/);
  });
  it('labels a page without the opening as unrecognized, with no decision_text', () => {
    expect(buildCollectedRecord(item, '<p>Download PDF</p>', '2026-01-14')).toMatchObject({ text_status: 'unrecognized_page', decision_text: null });
  });
  it('refuses an item with no readable date rather than inventing one', () => {
    expect(buildCollectedRecord({ ...item, publishedDate: null }, '<p>Matter of: A</p>', '2026-01-14')).toBeNull();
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

const PAGE = '<main><p>Matter of: Acme</p><p>The protest is denied.</p></main>';
const routes = {
  [ROBOTS_URL]: { status: 200, body: GAO_ROBOTS },
  [PROTEST_FEED_URL]: { status: 200, body: FEED },
  'https://www.gao.gov/products/b-423456.2': { status: 200, body: PAGE },
  'https://www.gao.gov/products/b-423500': { status: 200, body: PAGE },
};

describe('runCollectorStep', () => {
  it('reads robots, then the feed, then one page per run, never two requests inside the crawl delay', async () => {
    const f = fakeFetch(routes);
    const { store, stored } = fakeStore(['B-423500']); // already seeded
    let s: CollectorState = EMPTY_STATE;
    const step = async (sec: number) => (s = (await runCollectorStep(s, { fetch: f.fn, store, now: at(sec) })).state);

    let r = await runCollectorStep(s, { fetch: f.fn, store, now: at(0) }); s = r.state;
    expect(r).toMatchObject({ action: 'robots', outcome: 'success' });

    r = await runCollectorStep(s, { fetch: f.fn, store, now: at(60) }); s = r.state;
    expect(r).toMatchObject({ action: 'wait', outcome: 'skipped' });

    r = await runCollectorStep(s, { fetch: f.fn, store, now: at(420) }); s = r.state;
    expect(r).toMatchObject({ action: 'feed', outcome: 'success' });
    expect(r.detail).toBe('feed: 2 items, 1 new, 1 skipped');
    expect(s.queue.map((q) => q.bNumber)).toEqual(['B-423456.2']);
    expect(s.last_successful_check).toBe(at(420).toISOString());
    expect(s.last_data_advance).toBeNull();

    r = await runCollectorStep(s, { fetch: f.fn, store, now: at(840) }); s = r.state;
    expect(r).toMatchObject({ action: 'page', outcome: 'success', stored: 'https://www.gao.gov/products/b-423456.2' });
    expect(stored).toHaveLength(1);
    expect(s.last_data_advance).toBe(at(840).toISOString());

    await step(1260);
    expect(planStep(s, at(1260).getTime()).action).toBe('idle');
    expect(f.calls).toEqual([ROBOTS_URL, PROTEST_FEED_URL, 'https://www.gao.gov/products/b-423456.2']);
  });

  it('keeps the last known long crawl delay while stale robots rules await refresh', () => {
    const now = at(90_000);
    const state = { ...EMPTY_STATE, robots_text: 'User-agent: *\nCrawl-delay: 900', robots_status: 200,
      robots_fetched_at: at(0).toISOString(), last_request_at: at(89_400).toISOString() };
    expect(planStep(state, now.getTime()).action).toBe('wait');
    expect(planStep(state, at(90_300).getTime()).action).toBe('robots');
  });

  it('counts a response-body timeout as an attempt and drops the page after three', async () => {
    const page = 'https://www.gao.gov/products/b-423456.2';
    let state: CollectorState = { ...EMPTY_STATE, robots_text: GAO_ROBOTS, robots_status: 200,
      robots_fetched_at: at(0).toISOString(), last_feed_at: at(0).toISOString(),
      queue: [{ ...parseProtestFeed(FEED).items[0], attempts: 0 }] };
    const { store, stored } = fakeStore();
    const fetch: typeof globalThis.fetch = async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true });
        queueMicrotask(() => pending.abort(new Error('body timed out')));
      },
    }));
    let pending: AbortController;
    for (let attempt = 1; attempt <= 3; attempt++) {
      pending = new AbortController();
      const result = await runCollectorStep(state, { fetch, store, now: at(420 * attempt), signal: pending.signal });
      expect(result.outcome).toBe('error');
      state = result.state;
      expect(state.queue[0]?.attempts).toBe(attempt < 3 ? attempt : undefined);
    }
    expect(state.dropped).toMatchObject([{ url: page, reason: expect.stringContaining('body timed out') }]);
    expect(stored).toEqual([]);
  });

  it('fails closed when robots.txt cannot be read, and fetches nothing else', async () => {
    const f = fakeFetch({ ...routes, [ROBOTS_URL]: { status: 403, body: 'Access Denied' } });
    const { store } = fakeStore();
    let r = await runCollectorStep(EMPTY_STATE, { fetch: f.fn, store, now: at(0) });
    expect(r).toMatchObject({ action: 'robots', outcome: 'error' });
    r = await runCollectorStep(r.state, { fetch: f.fn, store, now: at(500) });
    expect(r).toMatchObject({ action: 'blocked', outcome: 'error' });
    expect(f.calls).toEqual([ROBOTS_URL]);
  });

  it('treats a 404 robots.txt as no rules (RFC 9309) and still waits the floor delay', async () => {
    const f = fakeFetch({ ...routes, [ROBOTS_URL]: { status: 404 } });
    const { store } = fakeStore();
    const r = await runCollectorStep(EMPTY_STATE, { fetch: f.fn, store, now: at(0) });
    expect(r.outcome).toBe('success');
    expect(planStep(r.state, at(419).getTime()).action).toBe('wait');
    expect(planStep(r.state, at(420).getTime()).action).toBe('feed');
  });

  it('refuses the feed when robots.txt disallows it', async () => {
    const f = fakeFetch({ ...routes, [ROBOTS_URL]: { status: 200, body: 'User-agent: *\nDisallow: /rss/\n' } });
    const { store } = fakeStore();
    let r = await runCollectorStep(EMPTY_STATE, { fetch: f.fn, store, now: at(0) });
    r = await runCollectorStep(r.state, { fetch: f.fn, store, now: at(420) });
    expect(r).toMatchObject({ action: 'blocked', outcome: 'error' });
    expect(f.calls).toEqual([ROBOTS_URL]);
  });

  it('records a feed with no decision items as an error, not as "no new decisions"', async () => {
    const f = fakeFetch({ ...routes, [PROTEST_FEED_URL]: { status: 200, body: '<rss><channel></channel></rss>' } });
    const { store } = fakeStore();
    let r = await runCollectorStep(EMPTY_STATE, { fetch: f.fn, store, now: at(0) });
    r = await runCollectorStep(r.state, { fetch: f.fn, store, now: at(420) });
    expect(r).toMatchObject({ action: 'feed', outcome: 'error' });
    expect(r.state.last_successful_check).toBeNull();
  });

  it('retries a failing page behind the queue, then drops it after the last attempt', async () => {
    const f = fakeFetch({ ...routes, 'https://www.gao.gov/products/b-423456.2': { status: 500 } });
    const { store, stored } = fakeStore(['B-423500']);
    let s: CollectorState = EMPTY_STATE;
    let t = 0;
    for (let i = 0; i < 2 + MAX_PAGE_ATTEMPTS; i++, t += 420) s = (await runCollectorStep(s, { fetch: f.fn, store, now: at(t) })).state;
    expect(stored).toHaveLength(0);
    expect(s.queue).toHaveLength(0);
    expect(s.dropped).toEqual([{ url: 'https://www.gao.gov/products/b-423456.2', reason: 'HTTP 500', at: at(t - 420).toISOString() }]);
  });

  it('re-reads robots.txt after 24h before anything else', async () => {
    const f = fakeFetch(routes);
    const { store } = fakeStore();
    const r = await runCollectorStep(EMPTY_STATE, { fetch: f.fn, store, now: at(0) });
    expect(planStep(r.state, at(24 * 3600).getTime()).action).toBe('robots');
  });
});

describe('review round (Codex + Reviewer B)', () => {
  it('dedupes on the normalized B-number, not the URL: a seeded decision is never re-queued, and ids ignore the URL', async () => {
    // The seed stored B-423456.2 under some other URL shape; the feed's URL differs, the B-number does not.
    const f = fakeFetch(routes);
    const { store } = fakeStore(['B-423456.2', 'B-423500']);
    let s: CollectorState = EMPTY_STATE;
    s = (await runCollectorStep(s, { fetch: f.fn, store, now: at(0) })).state;
    const r = await runCollectorStep(s, { fetch: f.fn, store, now: at(420) });
    expect(r.detail).toBe('feed: 2 items, 0 new, 1 skipped');
    expect(r.state.queue).toEqual([]);
    expect(collectorDecisionId('B-423456.2')).toBe(collectorDecisionId('b-423456.2 '));
    expect(collectorDecisionId('B-423456.2')).not.toBe(collectorDecisionId('B-423456.3'));
  });
  it('never follows a redirect: every request is redirect:manual, a redirected page is retried (not stored), robots fails closed', async () => {
    const inits: Array<RequestInit | undefined> = [];
    const page = 'https://www.gao.gov/products/b-423456.2';
    const mk = (robotsStatus: number) => (async (url: string, init?: RequestInit) => {
      inits.push(init);
      if (url === ROBOTS_URL) return robotsStatus === 200 ? new Response(GAO_ROBOTS, { status: 200 }) : new Response('', { status: robotsStatus, headers: { location: 'https://elsewhere.example/robots.txt' } });
      if (url === PROTEST_FEED_URL) return new Response(FEED, { status: 200 });
      if (url === page) return new Response('', { status: 301, headers: { location: 'https://elsewhere.example/x' } });
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    const { store, stored } = fakeStore(['B-423500']);
    let s: CollectorState = EMPTY_STATE;
    for (const t of [0, 420, 840]) s = (await runCollectorStep(s, { fetch: mk(200), store, now: at(t) })).state;
    expect(stored).toHaveLength(0);
    expect(s.queue.map((q) => q.bNumber)).toEqual(['B-423456.2']); // back in the queue for a later retry
    expect(s.last_error).toMatch(/redirected \(HTTP 301\); not followed/);
    expect(inits.every((i) => i?.redirect === 'manual')).toBe(true);
    const r = await runCollectorStep(EMPTY_STATE, { fetch: mk(302), store, now: at(0) });
    expect(r).toMatchObject({ action: 'robots', outcome: 'error' });
    expect(r.state.robots_text).toBeNull();
    expect(r.state.robots_status).toBeNull(); // never mistaken for a 404 "no rules"
  });
});

describe('parseRobots: groups for the same agent are combined (RFC 9309)', () => {
  it('merges every group naming the matched agent, and the largest crawl delay wins', () => {
    const txt = ['User-agent: *', 'Disallow: /a', 'Crawl-delay: 420', '', 'User-agent: other', 'Disallow: /', '', 'User-agent: *', 'Disallow: /b', 'Crawl-delay: 600'].join('\n');
    const p = parseRobots(txt, 'Mindy-Institute (hello@getmindy.ai)');
    expect(p.isAllowed('/a/x')).toBe(false);
    expect(p.isAllowed('/b/x')).toBe(false); // from the SECOND * group (ignored before)
    expect(p.isAllowed('/c')).toBe(true);
    expect(p.crawlDelaySeconds).toBe(600);
  });
});

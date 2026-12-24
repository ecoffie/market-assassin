import { describe, expect, it } from 'vitest';
import { listedPageFailed, releaseStart, summarizeBatch1 } from './batch1';
import type { UrlCheck } from './types';

const A = 'https://getmindy.ai/top/a';
const B = 'https://getmindy.ai/top/b';
const C = 'https://getmindy.ai/psc/x'; // not listed
const listed = new Set([A, B]);
const crawl = (url: string, outcome: UrlCheck['outcome'], http_status: number | null): UrlCheck => ({ url, stratum: 'programmatic_other', source: 'crawl', outcome, http_status, latency_ms: 1, detail: {} });
const insp = (url: string, outcome: 'indexed' | 'crawled_not_indexed' | 'inspection_error', checked_at: string, lastCrawlTime: string | null) => ({ url, outcome, checked_at, detail: { lastCrawlTime } });

describe('releaseStart', () => {
  it('starts now for a new version, and carries over while the version is unchanged', () => {
    expect(releaseStart('v2', null, 'now')).toBe('now');
    expect(releaseStart('v2', {}, 'now')).toBe('now');
    expect(releaseStart('v2', { batch1: { version: 'v1', since: 'old' } }, 'now')).toBe('now');
    expect(releaseStart('v2', { batch1: { version: 'v2', since: 'old' } }, 'now')).toBe('old');
    expect(releaseStart('v2', { batch1: { version: 'v2' } }, 'now')).toBe('now');
  });
});

describe('summarizeBatch1', () => {
  const run = (inspections: ReturnType<typeof insp>[], crawls: UrlCheck[] = []) => summarizeBatch1({ version: 'v', since: '2020-12-26T00:00:00Z', now: new Date('2020-12-28T12:00:00Z'), listed, crawl: crawls, inspections });
  it('counts only listed pages, by their newest inspection', () => {
    const b = run([
      insp(A, 'crawled_not_indexed', '2020-12-27', '2020-12-20T00:00:00Z'),
      insp(A, 'indexed', '2020-12-29', '2020-12-28T00:00:00Z'),
      insp(B, 'crawled_not_indexed', '2020-12-29', '2020-12-28T00:00:00Z'),
      insp(C, 'indexed', '2020-12-29', '2020-12-28T00:00:00Z'),
    ]);
    expect(b).toMatchObject({ listed: 2, inspected: 2, indexed: 1, crawledSinceRelease: 2, crawledButRefused: 1 });
  });
  it('the weekly report is the Monday run', () => {
    expect(run([]).weekly).toBe(true);
    expect(summarizeBatch1({ version: 'v', since: '2020-12-26T00:00:00Z', now: new Date('2020-12-29T12:00:00Z'), listed, crawl: [], inspections: [] }).weekly).toBe(false);
  });
  it('a refusal from before the release is not a refusal of the released page', () => {
    expect(run([insp(A, 'crawled_not_indexed', '2020-12-29', '2020-07-01T00:00:00Z')])).toMatchObject({ crawledSinceRelease: 0, crawledButRefused: 0, inspected: 1 });
  });
  it('an unknown crawl time or an inspection error is never counted as crawled', () => {
    expect(run([insp(A, 'crawled_not_indexed', '2020-12-29', null), insp(B, 'inspection_error', '2020-12-29', null)])).toMatchObject({ crawledSinceRelease: 0, inspected: 1 });
    expect(run([{ url: A, outcome: 'indexed', checked_at: '2020-12-29', detail: null } as never])).toMatchObject({ indexed: 1, crawledSinceRelease: 0 });
  });
  it('a failing listed page alerts in the same run; an unlisted one does not', () => {
    const b = run([], [crawl(A, 'http_5xx', 500), crawl(B, 'ok', 200), crawl(C, 'http_404', 404)]);
    expect(b.failures).toEqual([{ url: A, outcome: 'http_5xx', status: 500 }]);
    const e = listedPageFailed(b);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ rule: 'listed_page_failed', severity: 'critical' });
    expect(e[0].message).toContain('HTTP 500');
    expect(listedPageFailed(run([], [crawl(A, 'transport_failure', null)]))[0].message).not.toContain('HTTP');
  });
});

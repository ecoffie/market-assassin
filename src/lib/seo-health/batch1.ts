/**
 * Batch 1 as its own group: the pages in sitemap-priority.xml, the only ones Google is offered.
 * Pure functions over what a run observed and stored. Observe-only, like the rest of the job.
 */
import type { Escalation } from './escalate';
import { CRAWL_FAILURES, type CrawlOutcome, type Outcome, type UrlCheck } from './types';

export interface InspectionDetailRow {
  url: string;
  outcome: Outcome;
  checked_at: string;
  detail: Record<string, unknown> | null;
}

export interface Batch1Summary {
  /** INDEX_LIST_VERSION of the deployed list. */
  version: string;
  /** Start of the first completed run that saw this version: the release date the counts use. */
  since: string;
  /** The Monday (UTC) run: the digest carries the group's weekly report. */
  weekly: boolean;
  listed: number;
  crawled: number;
  /** Every listed page that failed our crawl this run, after one re-check. */
  failures: Array<{ url: string; outcome: Outcome; status: number | null }>;
  /** Listed pages with a Google inspection in the last 7 days. The three counts below are out of these. */
  inspected: number;
  indexed: number;
  /** Google crawled the page after `since`. */
  crawledSinceRelease: number;
  /** Google crawled it after `since` and chose not to index it. */
  crawledButRefused: number;
}

/** `since` carries over from the previous completed run while the list version is unchanged. */
export function releaseStart(version: string, previous: Record<string, unknown> | null, nowIso: string): string {
  const prev = previous?.batch1 as Partial<Batch1Summary> | undefined;
  return prev?.version === version && typeof prev.since === 'string' ? prev.since : nowIso;
}

export const isListedFailure = (c: UrlCheck) => CRAWL_FAILURES.has(c.outcome as CrawlOutcome);

export function summarizeBatch1(input: {
  version: string;
  since: string;
  now: Date;
  listed: ReadonlySet<string>;
  crawl: UrlCheck[];
  inspections: InspectionDetailRow[];
}): Batch1Summary {
  const crawl = input.crawl.filter((c) => input.listed.has(c.url));
  const latest = new Map<string, InspectionDetailRow>();
  for (const r of input.inspections) {
    if (!input.listed.has(r.url) || r.outcome === 'inspection_error') continue;
    const cur = latest.get(r.url);
    if (!cur || r.checked_at > cur.checked_at) latest.set(r.url, r);
  }
  const rows = [...latest.values()];
  const crawledSince = rows.filter((r) => {
    const t = Date.parse(String(r.detail?.lastCrawlTime ?? ''));
    return Number.isFinite(t) && t >= Date.parse(input.since);
  });
  return {
    version: input.version,
    since: input.since,
    weekly: input.now.getUTCDay() === 1,
    listed: input.listed.size,
    crawled: crawl.length,
    failures: crawl.filter(isListedFailure).map((c) => ({ url: c.url, outcome: c.outcome, status: c.http_status })),
    inspected: rows.length,
    indexed: rows.filter((r) => r.outcome === 'indexed').length,
    crawledSinceRelease: crawledSince.length,
    crawledButRefused: crawledSince.filter((r) => r.outcome === 'crawled_not_indexed').length,
  };
}

/** A listed page failing today is an alert today: it already failed twice in this run. */
export function listedPageFailed(b: Batch1Summary): Escalation[] {
  return b.failures.map((f) => ({
    rule: 'listed_page_failed' as const,
    severity: 'critical' as const,
    key: `${f.url}|${f.outcome}`,
    message: `a page offered to Google failed twice in this run: ${f.outcome}${f.status ? ` (HTTP ${f.status})` : ''}`,
    evidence: { ...f },
  }));
}

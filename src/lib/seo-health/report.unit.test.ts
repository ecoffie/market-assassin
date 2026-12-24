import { describe, expect, it } from 'vitest';
import { buildDigest } from './report';

const batch1 = {
  version: 'v1', since: '2026-12-26T00:00:00Z', weekly: true, listed: 200, crawled: 200, inspected: 150, indexed: 12,
  crawledSinceRelease: 40, crawledButRefused: 9, failures: [{ url: 'https://getmindy.ai/top/x', outcome: 'http_5xx', status: 500 }],
};
const text = (summary: Record<string, unknown>) => JSON.stringify(buildDigest({ status: 'ok', summary, escalations: [], problems: [] }).blocks);

describe('the Batch 1 section of the digest', () => {
  it('states each count, its base and the failing page', () => {
    const t = text({ batch1 });
    for (const want of ['indexed 12', 'crawled since release 40', 'crawled but refused 9', '150 of 200', '/top/x 500', '1 failing']) expect(t).toContain(want);
  });
  it('other days: only when a listed page is failing', () => {
    expect(text({ batch1: { ...batch1, weekly: false } })).toContain('1 failing');
    expect(text({ batch1: { ...batch1, weekly: false, failures: [] } })).not.toContain('Batch 1');
  });
  it('is absent when the group was not measured, never a row of zeros', () => {
    expect(text({})).not.toContain('Batch 1');
  });
});

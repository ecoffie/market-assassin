/**
 * Every server path that evaluates a STORED saved search must merge the Filters-panel keys exactly like the
 * live map does (setAside+setAsideMulti, noticeType+noticeMulti). A path that forgets silently drops the
 * owner's set-aside / notice-type choice (#2338/#2339). Guards all five consumers, including the watchlist
 * snapshot and the watchlist brief.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const STORED_FILTER_CONSUMERS = [
  // The alert cron delegates to savedSearchOpenEvaluation (both engines) since #2043.
  'src/lib/saved-searches/open-evaluator.ts',
  'src/app/api/cron/snapshot-watchlist/route.ts',
  'src/app/api/app/watchlist-brief/route.ts',
  'src/app/api/app/saved-searches/route.ts',
  'src/lib/saved-searches/search-delivery-status.ts',
];

describe('the alert cron evaluates through the merging evaluator', () => {
  it('saved-search-alerts calls savedSearchOpenEvaluation and never parses stored filters itself', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/cron/saved-search-alerts/route.ts'), 'utf8');
    expect(src).toMatch(/savedSearchOpenEvaluation\(savedFilters/);
    expect(src).not.toMatch(/parseMapFilters\(\(k\) => savedFilters/);
  });
});

describe('stored saved-search filters are merged like the map on every server path', () => {
  for (const rel of STORED_FILTER_CONSUMERS) {
    it(rel, () => {
      const src = readFileSync(join(process.cwd(), rel), 'utf8').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
      // Both entry points that read a stored getter: the legacy parser and the canonical Map planner.
      const calls = src.match(/(?:parseMapFilters|mapsOpenRequest)\(/g) ?? [];
      expect(calls.length).toBeGreaterThan(0);
      const wrapped = src.match(/(?:parseMapFilters|mapsOpenRequest)\(withMergedNoticeType\(withMergedSetAside\(/g) ?? [];
      expect(wrapped.length).toBe(calls.length);
    });
  }
});

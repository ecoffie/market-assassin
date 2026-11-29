/**
 * INT-004 static guard: every current /app panel id (UnifiedSidebar's AppPanel type) is matched by some FEATURES
 * pattern, so a new panel cannot silently fall outside the feature-usage taxonomy again.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FEATURES } from './route';
import { matchesFeaturePattern } from '@/lib/analytics/feature-match';

function appPanelIds(): string[] {
  const src = readFileSync(join(__dirname, '../../../../components/app/UnifiedSidebar.tsx'), 'utf8');
  // the union ends at the first member written as `'id';` (comments in between may contain semicolons)
  const start = src.indexOf('export type AppPanel =');
  const end = src.slice(start).search(/\|\s*'[a-z0-9-]+';/);
  const block = src.slice(start, start + end + src.slice(start + end).indexOf(';') + 1);
  return [...block.matchAll(/\|\s*'([a-z0-9-]+)'/g)].map((m) => m[1]!);
}

describe('feature-usage taxonomy covers every AppPanel', () => {
  it('reads a non-trivial panel list', () => {
    expect(appPanelIds().length).toBeGreaterThan(20);
  });
  it('each panel id matches at least one FEATURES pattern', () => {
    const patterns = Object.values(FEATURES).flatMap((f) => (f as { patterns: string[] }).patterns);
    const uncovered = appPanelIds().filter((id) => !patterns.some((p) => matchesFeaturePattern(id, p)));
    expect(uncovered).toEqual([]);
  });
});

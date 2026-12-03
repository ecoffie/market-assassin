/** The briefing read window stays tolerant when labels move to the federal FY: fiscal_year >= currentFederalFY − 2. */
import { describe, it, expect, vi, afterEach } from 'vitest';

const gteCalls: Array<[string, number]> = [];
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const chain: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'in', 'order', 'eq']) chain[m] = () => chain;
    chain.gte = (col: string, v: number) => { gteCalls.push([col, v]); return chain; };
    chain.limit = async () => ({ data: [], error: null });
    return chain;
  },
}));

const { getIntelligenceForBriefing } = await import('./index');

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); gteCalls.length = 0; });

describe('getIntelligenceForBriefing fiscal_year window', () => {
  for (const [label, now, floor] of [['November 2026', '2026-11-28T12:00:00Z', 2025], ['June 2026', '2026-06-15T12:00:00Z', 2024]] as const) {
    it(`${label}: fiscal_year >= ${floor} (so rows labelled by the old calendar-year default stay visible)`, async () => {
      vi.useFakeTimers(); vi.setSystemTime(new Date(now));
      vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co');
      vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'k');
      await getIntelligenceForBriefing(['Department of Energy']);
      expect(gteCalls).toContainEqual(['fiscal_year', floor]);
    });
  }
});

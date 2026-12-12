/**
 * getUnifiedAgencyIntelligence: a FAILED cited-findings read is never collapsed to null ("nothing on file").
 * Codex pre-check on #2249: with no fallback records the function returned null, so understand_customer reported an
 * empty result and zero withheld claims during a reader outage.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const reader = vi.hoisted(() => ({
  mode: 'throw' as 'throw' | 'failed-flag' | 'empty',
  legacyMode: 'ok' as 'ok' | 'error' | 'throw',
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from() {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      q.select = chain; q.order = chain; q.eq = chain; q.in = chain; q.gte = chain; q.ilike = chain; q.or = chain;
      q.limit = async () => {
        if (reader.legacyMode === 'throw') throw new Error('legacy query boom');
        if (reader.legacyMode === 'error') return { data: null, error: { message: 'legacy query timeout' } };
        return { data: [], error: null };
      };
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
      return q;
    },
  }),
}));
vi.mock('@/lib/strategic-intel/sourced-pain-points', async (orig) => ({
  ...(await orig<typeof import('@/lib/strategic-intel/sourced-pain-points')>()),
  getAgencySourcedIntelligence: vi.fn(async () => {
    if (reader.mode === 'throw') throw new Error('reader down');
    return {
      agency: 'X', canonicalAgency: 'X', sourced: [], legacy: [], painPoints: [], priorities: [],
      meta: { sourcedCount: 0, legacyCount: 0, legacyPriorityCount: 0, provenanceAvailable: false, priorityBasis: 'static_file', sourcedReadFailed: reader.mode === 'failed-flag' },
    };
  }),
}));

beforeEach(() => {
  reader.legacyMode = 'ok';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
});

const AGENCY = 'Zzyzx Federal Bureau Of Nowhere'; // not in the static file: no fallback records

describe('a failed cited-findings read is returned, never null', () => {
  it('reader throws, no fallback → a result with sourcedReadFailed (not null)', async () => {
    reader.mode = 'throw';
    const { getUnifiedAgencyIntelligence } = await import('./index');
    const r = await getUnifiedAgencyIntelligence(AGENCY);
    expect(r).not.toBeNull();
    expect(r!.sourcedReadFailed).toBe(true);
  });

  it('reader reports sourcedReadFailed, no fallback → a result with sourcedReadFailed (not null)', async () => {
    reader.mode = 'failed-flag';
    const { getUnifiedAgencyIntelligence } = await import('./index');
    expect((await getUnifiedAgencyIntelligence(AGENCY))!.sourcedReadFailed).toBe(true);
  });

  it('a successful empty read with no fallback is still null (a real "nothing on file")', async () => {
    reader.mode = 'empty';
    const { getUnifiedAgencyIntelligence } = await import('./index');
    expect(await getUnifiedAgencyIntelligence(AGENCY)).toBeNull();
  });

  // #3049 item 2: a failed legacy GovInfo query must surface legacyReadFailed instead of silently returning [].
  it('legacy GovInfo query returns an error → result carries legacyReadFailed: true', async () => {
    reader.mode = 'empty';
    reader.legacyMode = 'error';
    const { getUnifiedAgencyIntelligence } = await import('./index');
    const r = await getUnifiedAgencyIntelligence('Department of Veterans Affairs');
    expect(r).not.toBeNull();
    expect(r!.legacyReadFailed).toBe(true);
  });

  it('legacy GovInfo query throws → result carries legacyReadFailed: true', async () => {
    reader.mode = 'empty';
    reader.legacyMode = 'throw';
    const { getUnifiedAgencyIntelligence } = await import('./index');
    const r = await getUnifiedAgencyIntelligence('Department of Veterans Affairs');
    expect(r).not.toBeNull();
    expect(r!.legacyReadFailed).toBe(true);
  });
});

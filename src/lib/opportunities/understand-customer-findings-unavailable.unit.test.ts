/**
 * understand_customer: when the cited-findings (GAO / IG) read FAILS, "no finding" is UNKNOWN — never reported as
 * "none on file" or zero withheld (Codex pre-check on #2249: the shared reader swallowed the failure).
 */
import { describe, it, expect, vi } from 'vitest';

const intel = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/agency-hierarchy/unified-search', () => ({ getAgency: vi.fn(async () => ({ name: 'United States Coast Guard' })) }));
vi.mock('@/lib/agency-intelligence', () => ({ getUnifiedAgencyIntelligence: vi.fn(async () => intel.value) }));

const { understandCustomer } = await import('./understand-customer');

describe('cited-findings read failure is unavailable, not none', () => {
  it('a failed read with no cited finding → status unavailable, degraded, no pain point stated', async () => {
    intel.value = { agencyName: 'United States Coast Guard', painPoints: [], priorities: ['Modernize the cutter fleet'], gaoReports: [], spendingPatterns: [], sources: [], painPointCitations: [], sourcedReadFailed: true };
    const r = await understandCustomer({ agency: 'Coast Guard' });
    const b = r.broader_agency_research_shows;
    expect(b.status).toBe('unavailable');
    expect(b.pain_points).toEqual([]);
    expect(b.note).toMatch(/UNAVAILABLE for this call/);
    expect(b.note).not.toMatch(/No cited GAO or Inspector General finding and no priorities on file/);
    expect(r._meta?.degraded ?? (r as { degraded?: boolean }).degraded).toBe(true);
    // No fallback claim was withheld, and the failed read leaves the uncited count unknown (never 0).
    expect(b.withheld_unsourced).toBeNull();
    // The host label says "could not be checked", never "nothing on file".
    expect(JSON.stringify(r)).not.toMatch(/No broader agency research on file/);
  });

  it('the research call throwing → withheld count is UNKNOWN (null), never 0', async () => {
    const { getUnifiedAgencyIntelligence } = await import('@/lib/agency-intelligence');
    vi.mocked(getUnifiedAgencyIntelligence).mockRejectedValueOnce(new Error('down'));
    const r = await understandCustomer({ agency: 'Coast Guard' });
    expect(r.broader_agency_research_shows.status).toBe('unavailable');
    expect(r.broader_agency_research_shows.withheld_unsourced).toBeNull();
  });

  it('a successful read with no cited finding is still "empty" (a real none), not unavailable', async () => {
    intel.value = { agencyName: 'United States Coast Guard', painPoints: [], priorities: [], gaoReports: [], spendingPatterns: [], sources: [], painPointCitations: [] };
    const r = await understandCustomer({ agency: 'Coast Guard' });
    expect(r.broader_agency_research_shows.status).toBe('empty');
  });
});

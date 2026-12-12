/**
 * understand_customer: when the cited-findings (GAO / IG) read FAILS, "no finding" is UNKNOWN — never reported as
 * "none on file" or zero withheld (Codex pre-check on #2249: the shared reader swallowed the failure).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const intel = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/agency-hierarchy/unified-search', () => ({ getAgency: vi.fn(async () => ({ name: 'United States Coast Guard' })) }));
vi.mock('@/lib/agency-intelligence', () => ({ getUnifiedAgencyIntelligence: vi.fn(async () => intel.value) }));

const { understandCustomer } = await import('./understand-customer');

beforeEach(async () => {
  vi.clearAllMocks();
  const { getUnifiedAgencyIntelligence } = await import('@/lib/agency-intelligence');
  vi.mocked(getUnifiedAgencyIntelligence).mockReset().mockImplementation(async () => intel.value as never);
});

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

  // #3049 item 2: legacy GovInfo query failure surfaces legacy_read_failed and never reports exact 0 withheld.
  it('legacy GovInfo read fails with 0 observed uncited claims → legacy_read_failed=true, withheld_unsourced=null, degraded=true', async () => {
    intel.value = {
      agencyName: 'United States Coast Guard',
      painPoints: ['Cutter maintenance backlog is delaying patrols'],
      priorities: [],
      gaoReports: [],
      spendingPatterns: [],
      sources: ['institute_gao'],
      painPointCitations: [{
        claim: 'Cutter maintenance backlog is delaying patrols',
        provenance: 'SOURCE_FACT',
        source_url: 'https://www.gao.gov/products/gao-25-106544',
        document_number: 'GAO-25-106544',
        published_at: '2025-04-10',
        institute_source_id: 'inst-1',
      }],
      legacyReadFailed: true,
    };
    const r = await understandCustomer({ agency: 'Coast Guard' });
    const b = r.broader_agency_research_shows;
    expect(b.status).toBe('grounded');
    expect(b.cited_findings).toHaveLength(1);
    expect(b.legacy_read_failed).toBe(true);
    expect(b.withheld_unsourced).toBeNull();
    expect(r._meta.degraded).toBe(true);
    expect(b.note).toMatch(/legacy GovInfo read failed/i);
  });

  it('legacy GovInfo read fails with 1 observed uncited claim → legacy_read_failed=true, withheld_unsourced=1 as lower bound ("at least")', async () => {
    intel.value = {
      agencyName: 'United States Coast Guard',
      painPoints: ['Aging fleet needs modernization'],
      priorities: ['Modernize cutters'],
      gaoReports: [],
      spendingPatterns: [],
      sources: ['static'],
      painPointCitations: [{
        claim: 'Aging fleet needs modernization',
        provenance: 'LEGACY_MANUAL',
        source_url: null,
        document_number: null,
        published_at: null,
        institute_source_id: null,
      }],
      legacyReadFailed: true,
    };
    const r = await understandCustomer({ agency: 'Coast Guard' });
    const b = r.broader_agency_research_shows;
    expect(b.legacy_read_failed).toBe(true);
    expect(b.withheld_unsourced).toBe(1);
    expect(b.withheld_unsourced_lower_bound).toBe(true);
    expect(r._meta.degraded).toBe(true);
    expect(b.note).toMatch(/at least 1 unsourced claim\(s\) withheld/i);
  });

  // #3049 item 4: truthy primary failure must NOT short-circuit the normalized-name fallback.
  it('primary lookup fails with no cited findings → tries normalized-name fallback and returns its cited findings', async () => {
    const { getUnifiedAgencyIntelligence } = await import('@/lib/agency-intelligence');
    const citedFallback = {
      agencyName: 'COAST GUARD',
      painPoints: ['Cutter maintenance backlog is delaying patrols'],
      priorities: [],
      gaoReports: [],
      spendingPatterns: [],
      sources: ['institute_gao'],
      painPointCitations: [{
        claim: 'Cutter maintenance backlog is delaying patrols',
        provenance: 'SOURCE_FACT',
        source_url: 'https://www.gao.gov/products/gao-25-106544',
        document_number: 'GAO-25-106544',
        published_at: '2025-04-10',
        institute_source_id: 'inst-1',
      }],
    };
    vi.mocked(getUnifiedAgencyIntelligence)
      .mockResolvedValueOnce({
        agencyName: 'United States Coast Guard',
        painPoints: [],
        priorities: [],
        gaoReports: [],
        spendingPatterns: [],
        sources: [],
        painPointCitations: [],
        sourcedReadFailed: true,
      } as never)
      .mockResolvedValueOnce(citedFallback as never);

    const r = await understandCustomer({ agency: 'Coast Guard' });
    expect(vi.mocked(getUnifiedAgencyIntelligence)).toHaveBeenCalledTimes(2);
    expect(r.broader_agency_research_shows.status).toBe('grounded');
    expect(r.broader_agency_research_shows.cited_findings).toHaveLength(1);
    expect(r.broader_agency_research_shows.cited_findings[0].document_number).toBe('GAO-25-106544');
  });

  it('primary lookup fails and normalized-name fallback returns null → keeps unavailable and degraded (never masks outage as empty)', async () => {
    const { getUnifiedAgencyIntelligence } = await import('@/lib/agency-intelligence');
    vi.mocked(getUnifiedAgencyIntelligence)
      .mockResolvedValueOnce({
        agencyName: 'United States Coast Guard',
        painPoints: [],
        priorities: [],
        gaoReports: [],
        spendingPatterns: [],
        sources: [],
        painPointCitations: [],
        sourcedReadFailed: true,
      } as never)
      .mockResolvedValueOnce(null);

    const r = await understandCustomer({ agency: 'Coast Guard' });
    expect(r.broader_agency_research_shows.status).toBe('unavailable');
    expect(r.broader_agency_research_shows.withheld_unsourced).toBeNull();
    expect(r._meta.degraded).toBe(true);
  });
});

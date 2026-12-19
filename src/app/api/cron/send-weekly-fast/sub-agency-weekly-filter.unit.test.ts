/**
 * REGRESSION (PR #3506 Finding 3 — discussion_r4969249439):
 * Sub-agency-only confirmed targets (NOAA, NIH, Navy) must NOT reject weekly
 * contracts that only store the parent toptier agency name, AND weekly contract
 * fetch + template generation must preserve `subAgency` so known sub-agencies
 * still stay scoped (e.g. Commerce/NIST is rejected for a NOAA-only user).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterByProfileAgencies } from '@/lib/alerts/agency-match';
import {
  opportunitySourceFromContract,
  opportunitiesFromSources,
  sanitizeWeeklyOpportunities,
} from '@/lib/briefings/opportunity-sanitize';
import {
  fetchContractsForProfile,
  scoreWeeklyContract,
  type WeeklyContract,
} from '@/lib/briefings/weekly-contracts';

const FUTURE_EXPIRATION = new Date(Date.now() + 180 * 86_400_000).toISOString().slice(0, 10);

describe('weekly briefings — sub-agency targets match parent-only contracts and preserve subAgency identity', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sub-agency-only confirmed targets (NOAA, NIH, Navy) match parent-only weekly contracts without admitting unrelated departments', () => {
    const parentOnlyWeeklyOpps = [
      { sourceId: 'doc-1', agency: 'Department of Commerce' },
      { sourceId: 'hhs-1', agency: 'Department of Health and Human Services' },
      { sourceId: 'dod-1', agency: 'Department of Defense' },
      { sourceId: 'va-1', agency: 'Department of Veterans Affairs' },
    ];

    const noaa = filterByProfileAgencies(
      parentOnlyWeeklyOpps,
      ['NOAA'],
      (opp) => ({ department: opp.agency }),
      {
        agenciesSource: 'user_confirmed',
        logContext: 'weekly-briefing',
        matchSubAgencyToParentWhenSubTierMissing: true,
      },
    );
    expect(noaa.applied).toBe(true);
    expect(noaa.rows.map((r) => r.sourceId)).toEqual(['doc-1']);

    const nih = filterByProfileAgencies(
      parentOnlyWeeklyOpps,
      ['NIH'],
      (opp) => ({ department: opp.agency }),
      {
        agenciesSource: 'user_confirmed',
        logContext: 'weekly-briefing',
        matchSubAgencyToParentWhenSubTierMissing: true,
      },
    );
    expect(nih.applied).toBe(true);
    expect(nih.rows.map((r) => r.sourceId)).toEqual(['hhs-1']);

    const navy = filterByProfileAgencies(
      parentOnlyWeeklyOpps,
      ['Navy'],
      (opp) => ({ department: opp.agency }),
      {
        agenciesSource: 'user_confirmed',
        logContext: 'weekly-briefing',
        matchSubAgencyToParentWhenSubTierMissing: true,
      },
    );
    expect(navy.applied).toBe(true);
    expect(navy.rows.map((r) => r.sourceId)).toEqual(['dod-1']);
  });

  it('when subAgency IS present on weekly contracts, sub-agency targets keep only matching sub-agency and reject sibling sub-agencies', () => {
    const weeklyWithSubAgency = [
      {
        sourceId: 'noaa-1',
        agency: 'Department of Commerce',
        subAgency: 'National Oceanic and Atmospheric Administration',
      },
      {
        sourceId: 'nist-1',
        agency: 'Department of Commerce',
        subAgency: 'National Institute of Standards and Technology',
      },
      {
        sourceId: 'nih-1',
        agency: 'Department of Health and Human Services',
        subAgency: 'National Institutes of Health',
      },
      {
        sourceId: 'fda-1',
        agency: 'Department of Health and Human Services',
        subAgency: 'Food and Drug Administration',
      },
      {
        sourceId: 'navy-1',
        agency: 'Department of Defense',
        subAgency: 'Department of the Navy',
      },
      {
        sourceId: 'army-1',
        agency: 'Department of Defense',
        subAgency: 'Department of the Army',
      },
    ];

    const noaa = filterByProfileAgencies(
      weeklyWithSubAgency,
      ['NOAA'],
      (opp) => ({ department: opp.agency, subTier: opp.subAgency }),
      { agenciesSource: 'user_confirmed', matchSubAgencyToParentWhenSubTierMissing: true },
    );
    expect(noaa.rows.map((r) => r.sourceId)).toEqual(['noaa-1']);

    const nih = filterByProfileAgencies(
      weeklyWithSubAgency,
      ['NIH'],
      (opp) => ({ department: opp.agency, subTier: opp.subAgency }),
      { agenciesSource: 'user_confirmed', matchSubAgencyToParentWhenSubTierMissing: true },
    );
    expect(nih.rows.map((r) => r.sourceId)).toEqual(['nih-1']);

    const navy = filterByProfileAgencies(
      weeklyWithSubAgency,
      ['Navy'],
      (opp) => ({ department: opp.agency, subTier: opp.subAgency }),
      { agenciesSource: 'user_confirmed', matchSubAgencyToParentWhenSubTierMissing: true },
    );
    expect(navy.rows.map((r) => r.sourceId)).toEqual(['navy-1']);

    // Sub-agency-only strings in `agency` (no separate `subAgency`) must NOT falsely match a sibling sub-agency
    const siblingSubAgencyOnly = [
      { sourceId: 'nist-only', agency: 'NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY' },
      { sourceId: 'navsea-only', agency: 'NAVAL SEA SYSTEMS COMMAND' },
    ];
    expect(
      filterByProfileAgencies(
        siblingSubAgencyOnly,
        ['NOAA'],
        (opp) => ({ department: opp.agency }),
        { agenciesSource: 'user_confirmed', matchSubAgencyToParentWhenSubTierMissing: true },
      ).rows,
    ).toEqual([]);
    expect(
      filterByProfileAgencies(
        siblingSubAgencyOnly,
        ['Army'],
        (opp) => ({ department: opp.agency }),
        { agenciesSource: 'user_confirmed', matchSubAgencyToParentWhenSubTierMissing: true },
      ).rows,
    ).toEqual([]);
  });

  it('fetchContractsForProfile preserves awarding subtier agency from USASpending through opportunitySourceFromContract and sanitizeWeeklyOpportunities', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('spending_by_award')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                'Award ID': 'DOC-NOAA-001',
                'Recipient Name': 'OCEAN TECH LLC',
                'Start Date': '2024-01-01',
                'End Date': FUTURE_EXPIRATION,
                'Award Amount': 5_000_000,
                'Awarding Agency': 'Department of Commerce',
                'Awarding Sub Agency': 'National Oceanic and Atmospheric Administration',
                generated_internal_id: 'CONT_AWD_NOAA_001',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          piid: 'DOC-NOAA-001',
          description: 'Satellite telemetry and weather data modernization',
          awarding_agency: {
            toptier_agency: { name: 'Department of Commerce' },
            subtier_agency: { name: 'National Oceanic and Atmospheric Administration' },
          },
          recipient: { recipient_name: 'OCEAN TECH LLC' },
          total_obligation: 5_000_000,
          latest_transaction_contract_data: {
            naics: '541512',
            number_of_offers_received: '2',
            type_set_aside_description: 'SMALL BUSINESS',
          },
          period_of_performance: { end_date: FUTURE_EXPIRATION },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const contracts = await fetchContractsForProfile({
      savedNaics: ['541512'],
      expandedNaics: ['541512'],
      pscCodes: [],
      keywords: [],
      agencies: ['NOAA'],
    });

    expect(fetchMock).toHaveBeenCalled();
    expect(contracts).toHaveLength(1);
    expect(contracts[0].agency).toBe('Department of Commerce');
    expect((contracts[0] as WeeklyContract & { subAgency?: string }).subAgency).toBe(
      'National Oceanic and Atmospheric Administration',
    );
    expect(contracts[0].matchFactors).toContain('Agency');

    const source = opportunitySourceFromContract(contracts[0], ['541512']);
    expect(source).not.toBeNull();
    expect((source as { subAgency?: string } | null)?.subAgency).toBe(
      'National Oceanic and Atmospheric Administration',
    );

    const rows = opportunitiesFromSources(source ? [source] : []);
    expect((rows[0] as { subAgency?: string })?.subAgency).toBe(
      'National Oceanic and Atmospheric Administration',
    );

    const sanitized = sanitizeWeeklyOpportunities(rows, source ? [source] : []);
    expect(sanitized.kept).toHaveLength(1);
    expect((sanitized.kept[0] as { subAgency?: string }).subAgency).toBe(
      'National Oceanic and Atmospheric Administration',
    );
  });

  it('scoreWeeklyContract awards Agency factor when contract.subAgency matches a sub-agency target', () => {
    const c: WeeklyContract & { subAgency?: string } = {
      contractNumber: 'NIH-001',
      contractName: 'Biomedical Cloud Hosting',
      agency: 'Department of Health and Human Services',
      subAgency: 'National Institutes of Health',
      incumbent: 'BIO INC',
      value: 4_000_000,
      naicsCode: '541512',
      expirationDate: FUTURE_EXPIRATION,
      daysUntilExpiration: 180,
      setAside: 'NONE',
      description: 'Cloud hosting for clinical research',
    };
    const scored = scoreWeeklyContract(c, {
      savedNaics: ['541512'],
      pscCodes: [],
      keywords: [],
      agencies: ['NIH'],
    });
    expect(scored.matchFactors).toContain('Agency');
  });

  it('send-weekly-fast passes subAgency and enables parent-only sub-agency fallback in filterByProfileAgencies', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/app/api/cron/send-weekly-fast/route.ts', 'utf8');
    expect(src).toMatch(/subTier:\s*opp\.subAgency/);
    expect(src).toMatch(/matchSubAgencyToParentWhenSubTierMissing:\s*true/);
  });
});

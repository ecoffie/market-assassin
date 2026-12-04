/**
 * MarketScope retrieval-contract tests.
 *
 * Mutation targets (must FAIL CLOSED):
 * - Silent agency drop on empty history is impossible
 * - Expansion only via expandMarketScope (recorded)
 * - Office DoDAAC vs installation-context classification
 * - USSF/DAF hierarchy does not reject office-matched 30 CONS evidence
 * - CA+NAICS suppliers are labeled statewide capacity, not office supply
 * - SABER phrase coverage is not equated with the entire NAICS market
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  classifyAwardAgainstScope,
  checkOfficeConsistency,
  buildSection9,
} from './section-9-history';
import { buildSection5 } from './section-5-taxonomy';
import { buildSection11 } from './section-11-suppliers';
import { buildSection12 } from './section-12-rule-of-two';
import { normalizeRequirement } from './normalizer';
import {
  expandMarketScope,
  extractDodaac,
  marketCapacityLabel,
  marketScopeFromRequirement,
} from './market-scope';
import type { CorporateFamilyResolution, EvidenceRef } from './types';
import { value } from './grounding';

const calls = vi.hoisted(() => ({ impl: null as null | ((t: string, a: Record<string, unknown>) => unknown) }));

vi.mock('./mindy-client', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    callTool: vi.fn(async (tool: string, args: Record<string, unknown>) => {
      const result = calls.impl ? calls.impl(tool, args) : undefined;
      const evidence = { source: `Mindy MCP ${tool}`, retrievedAt: new Date().toISOString(), query: args };
      if (result instanceof Error) return { tool, args, evidence, error: result.message, ok: false };
      return { tool, args, evidence, result, ok: true };
    }),
  };
});

beforeEach(() => { calls.impl = null; });

const VANDENBERG = normalizeRequirement({
  title: 'Small-business market for construction / SABER-type work at Vandenberg Space Force Base',
  agency: 'Department of the Air Force',
  sub_agency: 'United States Space Force',
  office: 'FA4610 / 30 CONS',
  installation: 'Vandenberg Space Force Base',
  naics: '236220',
  psc: 'Z2JZ',
  keyword: 'SABER',
  place_of_performance_state: 'CA',
  description: 'SABER-type construction at Vandenberg Space Force Base.',
}).normalized;

describe('MarketScope identity', () => {
  it('parses FA4610 from office text without treating 30 CONS as a DoDAAC', () => {
    expect(extractDodaac('FA4610 / 30 CONS')).toBe('FA4610');
    expect(extractDodaac('30 CONS')).toBeUndefined();
  });

  it('expandMarketScope records the removed dimension and does not mutate the original', () => {
    const from = marketScopeFromRequirement(VANDENBERG);
    const { scope, record } = expandMarketScope({
      from,
      remove: ['contracting_office'],
      reason: 'explicit test expansion',
      strictResultCount: 0,
      expandedResultCount: 12,
      provenance: 'unit-test',
    });
    expect(from.contractingOfficeCode).toBe('FA4610');
    expect(scope.contractingOfficeCode).toBeUndefined();
    expect(record.removed).toEqual(['contracting_office']);
    expect(record.strictResultCount).toBe(0);
  });
});

describe('buyer vs installation classification', () => {
  const scope = marketScopeFromRequirement(VANDENBERG);

  it('FA461022F0114 is in-scope buyer history', () => {
    expect(classifyAwardAgainstScope(scope, {
      awardId: 'FA461022F0114',
      awardingAgency: 'Department of Defense',
      awardingSubAgency: 'Department of the Air Force',
      awardingOffice: 'FA4610 30 CONS PK',
      description: 'Renovate Backup Satellite Operations Center, Vandenberg',
    })).toBe('in_scope');
  });

  it('W912PL26CA005 is installation-context, not DAF/30 CONS buyer history', () => {
    expect(classifyAwardAgainstScope(scope, {
      awardId: 'W912PL26CA005',
      awardingAgency: 'Department of Defense',
      awardingSubAgency: 'Department of the Army',
      awardingOffice: 'W075 ENDIST LOS ANGELES',
      description: 'AETC FTU at Vandenberg Space Force Base',
      popCity: 'Vandenberg SFB',
    })).toBe('contextual');
  });

  it('office consistency fails USACE PIID against FA4610', () => {
    const c = checkOfficeConsistency('FA4610', { awardId: 'W912PL26CA005', awardingOffice: 'W075 ENDIST LOS ANGELES' });
    expect(c?.passed).toBe(false);
  });
});

describe('§9 silent expansion is impossible', () => {
  it('does not retry search_past_contracts without agency when the agency-scoped call is empty', async () => {
    const tools: string[] = [];
    const argsLog: Array<Record<string, unknown>> = [];
    calls.impl = (t, a) => {
      tools.push(t);
      argsLog.push(a);
      if (t === 'search_past_contracts') {
        return { awards: [], _meta: { grounded: false, degraded: false, count: 0 } };
      }
      return { incumbent: null, _meta: { grounded: false, degraded: false } };
    };
    const req = normalizeRequirement({
      title: 'JOMIS',
      agency: 'Defense Health Agency',
      naics: '541512',
      psc: 'DA01',
      keyword: 'modeling',
      description: 'DHA modeling.',
      solicitation_number: 'DHA_JOMIS_JMP_20260813',
    }).normalized;
    const s = await buildSection9(req, '541512');
    const past = tools.filter((t) => t === 'search_past_contracts');
    expect(past).toHaveLength(1);
    expect(argsLog[0].agency).toBe('Defense Health Agency');
    expect(s.expansions).toEqual([]);
    expect(s.awardsFinding.state).toBe('unknown');
    expect(JSON.stringify(s.awardsFinding)).toMatch(/NOT removed/);
    expect(s.retrievalManifests.some((m) => m.consumed_scope.department === 'Defense Health Agency')).toBe(true);
  });

  it('queries awarding_office_code when a DoDAAC is present and never drops it', async () => {
    calls.impl = (t) => {
      if (t === 'search_past_contracts') {
        throw new Error('search_past_contracts must not be used as the buyer-history path when a DoDAAC is present');
      }
      return {
        incumbent: {
          awardId: 'W912PL26CA005',
          recipientName: 'Korte',
          description: 'AETC FTU at Vandenberg Space Force Base',
          awardingAgency: 'Department of Defense',
          awardingSubAgency: 'Department of the Army',
          awardingOffice: 'W075 ENDIST LOS ANGELES',
          naicsCode: '236220',
          matchConfidence: 'high',
          usaSpendingUrl: 'https://www.usaspending.gov/award/W912',
        },
        _meta: { grounded: true, degraded: false },
      };
    };
    const s = await buildSection9(VANDENBERG, '236220', {
      officeAwardLookup: async () => ({
        ok: true,
        asOf: '2026-07-23',
        retrievedAt: '2026-09-13T00:00:00.000Z',
        query: { awarding_office_code: 'FA4610' },
        rows: [{
          piid: 'FA461022F0114',
          recipientName: 'CM Construction',
          recipientUei: 'CM1234567890',
          awardAmount: 10_100_000,
          description: 'Renovate Backup Satellite Operations Center, Vandenberg',
          startDate: '2022-09-29',
          endDate: '2026-07-23',
          awardingAgency: 'Department of Defense',
          awardingSubAgency: 'Department of the Air Force',
          awardingOffice: 'FA4610 30 CONS PK',
          awardingOfficeCode: 'FA4610',
          naicsCode: '236220',
          pscCode: 'Z2JZ',
          popState: 'CA',
          popCity: 'Vandenberg SFB',
          awardType: 'DELIVERY ORDER',
          awardId: 'CONT_AWD_FA461022F0114',
          asOf: '2026-07-23',
        }],
      }),
    });
    expect(s.calls.some((c) => c.tool === 'search_past_contracts')).toBe(false);
    expect(s.awards.map((a) => a.contractNumber.state === 'value' ? a.contractNumber.value : '')).toContain('FA461022F0114');
    expect(s.awards.every((a) => a.evidenceClass === 'in_scope')).toBe(true);
    expect(s.expansions).toEqual([]);
    expect(s.predecessorEvidenceClass).toBe('contextual');
    expect(s.predecessorStatus).toBe('degraded');
    expect(JSON.stringify(s.predecessor)).toMatch(/INSTALLATION CONTEXT/);
    expect(JSON.stringify(s.predecessorCandidate)).toMatch(/W912PL26CA005/);
    const officeManifest = s.retrievalManifests.find((m) => m.tool === 'bq.awards.awarding_office_code');
    expect(officeManifest?.consumed_scope.contracting_office).toBe('FA4610');
    expect(officeManifest?.expanded_scope).toEqual({});
    expect(officeManifest?.unsupported_scope.department).toBeTruthy();
    for (const key of Object.keys(officeManifest!.requested_scope)) {
      const dim = key as keyof typeof officeManifest.consumed_scope;
      expect(
        officeManifest!.consumed_scope[dim] || officeManifest!.unsupported_scope[dim],
        `${key} disappeared from the office-history manifest`,
      ).toBeTruthy();
    }
  });

  it('office-matched DAF 30 CONS evidence is not rejected because service is USSF', async () => {
    calls.impl = () => ({
      incumbent: {
        awardId: 'FA461022F0114',
        recipientName: 'CM Construction',
        description: 'Renovate Backup Satellite Operations Center Vandenberg construction',
        awardingAgency: 'Department of Defense',
        awardingSubAgency: 'Department of the Air Force',
        awardingOffice: 'FA4610 30 CONS PK',
        naicsCode: '236220',
        matchConfidence: 'high',
        usaSpendingUrl: 'https://www.usaspending.gov/award/FA4610',
      },
      _meta: { grounded: true, degraded: false },
    });
    const s = await buildSection9(VANDENBERG, '236220', {
      officeAwardLookup: async () => ({
        ok: true, asOf: null, retrievedAt: '2026-09-13T00:00:00.000Z', query: {}, rows: [],
      }),
    });
    expect(s.predecessorEvidenceClass).toBe('in_scope');
    expect(s.predecessorChecks.find((c) => c.name === 'agency consistency')?.passed).toBe(true);
    expect(s.predecessorChecks.find((c) => c.name === 'contracting office')?.passed).toBe(true);
    expect(s.predecessorStatus).not.toBe('unknown');
  });
});

describe('§5 phrase market is not the entire NAICS market', () => {
  it('records that SABER coverage is a phrase market', async () => {
    calls.impl = (t) => {
      if (t === 'get_keyword_coverage') {
        return {
          coverage: {
            totalMarket: 96_800_000,
            coveragePct: 0.9,
            allNaics: [{ code: '236220', name: 'Commercial Building Construction', amount: 73e6, pct: 0.759 }],
            topPsc: { code: 'Z2JZ', name: 'Repair or Alteration of Other Utilities' },
          },
          _meta: { grounded: true, degraded: false },
        };
      }
      return { keywords: ['saber'], _meta: { grounded: true, degraded: false } };
    };
    const s = await buildSection5(VANDENBERG);
    expect(s.naicsBasis.state).toBe('value');
    expect((s.naicsBasis as { value: string }).value).toMatch(/PHRASE market/);
    expect((s.naicsBasis as { value: string }).value).toMatch(/not the entire NAICS 236220 federal market/);
    expect(s.marketBasis).toMatch(/not a census of the entire primary-NAICS market/);
    expect(s.retrievalManifests[0].consumed_scope.phrase).toBe('SABER');
    expect(s.retrievalManifests[0].unsupported_scope.contracting_office).toBeTruthy();
  });
});

describe('§11/§12 statewide capacity is not office supply', () => {
  const EV: EvidenceRef = {
    source: 'Mindy MCP assess_market_depth',
    retrievedAt: '2026-09-13T00:00:00.000Z',
    query: { naics: '236220', state: 'CA' },
  };

  function family(uei: string): CorporateFamilyResolution {
    return {
      canonical: { familyKey: `family:${uei}`, displayName: uei },
      memberUeis: [uei],
      method: 'self_null_or_absent_parent',
      confidence: 'medium',
      evidence: {
        source: 'injected_fixture',
        query: { uei },
        parentUeiDistinct: [],
        support: [],
        retrievedAt: EV.retrievedAt,
        warehouseAsOf: '2026-09-01',
      },
      asOf: '2026-09-01',
      rawUei: uei,
      ruleOfTwoEligible: true,
    };
  }

  it('labels CA + 236220 as statewide market-capacity and keeps RoT undetermined on a truncated sample', async () => {
    const s11 = await buildSection11(VANDENBERG, '236220', {
      depthOk: true,
      depthEvidence: EV,
      depthResult: {
        businesses: [
          { uei: 'UEI000000001', legalBusinessName: 'Alpha', tier: 'capable', state: 'CA', totalObligated: 1, awardCount: 1 },
          { uei: 'UEI000000002', legalBusinessName: 'Beta', tier: 'capable', state: 'CA', totalObligated: 1, awardCount: 1 },
        ],
        matching_uei_count: 96,
        eligible_population: 2442,
        sample_coverage: 0.039,
        _meta: { grounded: true, degraded: false },
      },
      resolveFamily: async (uei) => family(uei),
    });
    expect(s11.scopeLabel).toMatch(/California small-business capacity for NAICS 236220/);
    expect(s11.evidenceClass).toBe('contextual');
    expect(s11.observedDimensions).toEqual(['naics', 'geography']);
    expect(s11.retrievalManifests[0].unsupported_scope.contracting_office).toBeTruthy();
    expect(s11.retrievalManifests[0].consumed_scope.contracting_office).toBeUndefined();
    expect(s11.effortsToLocate.state).toBe('value');
    expect((s11.effortsToLocate as { value: string }).value).toMatch(/does not filter by contracting office/);

    const s12 = await buildSection12(VANDENBERG, '236220', s11, {
      goalingOk: true,
      goalingResult: {
        agency: 'Department of the Air Force',
        fiscal_year: 2025,
        goals: [],
        _meta: { grounded: false },
      },
    });
    expect(s12.determination).toMatchObject({ state: 'value', value: 'undetermined' });
    expect(s12.recommendation.state).toBe('value');
    expect((s12.recommendation as { value: string }).value).toMatch(/Insufficient evidence to support a set-aside/);
    expect((s12.recommendation as { value: string }).value).toMatch(/California small-business capacity/);
    expect((s12.recommendation as { value: string }).value).toMatch(/did not filter by contracting office FA4610/);
    expect(s12.observedDimensions).not.toContain('contracting_office');
  });

  it('marketCapacityLabel never claims an office census', () => {
    expect(marketCapacityLabel(marketScopeFromRequirement(VANDENBERG), '236220')).toBe(
      'California small-business capacity for NAICS 236220',
    );
  });
});

describe('VA office 36C250 buyer history (hosted acceptance 2026-10-07)', () => {
  it('queries the real office code, never the word "OFFICE", and labels each award\'s relevance', async () => {
    calls.impl = () => ({ incumbent: null, _meta: { grounded: false, degraded: false } });
    const req = normalizeRequirement({
      title: 'IT help desk support for the VA medical center in Cleveland, Ohio',
      agency: 'Department of Veterans Affairs',
      office: '36C250 250-NETWORK CONTRACT OFFICE 10 (36C250)',
      keyword: 'IT help desk support',
      description: 'IT help desk support for the VA medical center in Cleveland, Ohio',
      naics: '541512',
      place_of_performance_state: 'OH',
    }).normalized;
    const seen: string[] = [];
    const s = await buildSection9(req, '541512', {
      officeAwardLookup: async (q) => {
        seen.push(q.officeCode);
        return {
          ok: true,
          asOf: '2026-07-23',
          retrievedAt: '2026-10-07T00:00:00.000Z',
          query: { awarding_office_code: q.officeCode },
          rows: [
            { piid: '36C25020P0593', recipientName: 'MEDIALINK', recipientUei: 'X', obligatedNet: 265_593, currentValue: 265_593, ceiling: 400_000, description: 'MEDIALINK TELEHEALTH FOR THE CLEVELAND VAMC', startDate: '2020-01-01', endDate: '2021-01-01', awardingAgency: 'Department of Veterans Affairs', awardingSubAgency: 'Department of Veterans Affairs', awardingOffice: '36C250', awardingOfficeCode: '36C250', naicsCode: '541512', pscCode: 'DA01', popState: 'OH', popCity: 'Cleveland', awardType: 'PURCHASE ORDER', awardId: 'CONT_AWD_36C25020P0593', asOf: '2026-07-23' },
            { piid: '36C25099P0001', recipientName: 'HELPCO', recipientUei: 'Y', obligatedNet: null, currentValue: null, ceiling: null, description: 'IT HELP DESK SUPPORT SERVICES', startDate: '2024-01-01', endDate: '2025-01-01', awardingAgency: 'Department of Veterans Affairs', awardingSubAgency: 'Department of Veterans Affairs', awardingOffice: '36C250', awardingOfficeCode: '36C250', naicsCode: '541512', pscCode: 'DA01', popState: 'OH', popCity: 'Cleveland', awardType: 'PURCHASE ORDER', awardId: 'CONT_AWD_36C25099P0001', asOf: '2026-07-23' },
          ],
        };
      },
    });
    expect(seen).toEqual(['36C250']);
    expect(s.awards).toHaveLength(2);
    const bases = s.awards.map((a) => a.relevance?.basis);
    expect(bases).toEqual(['code', 'description']);
    expect(s.awards[0].relevance?.label).toMatch(/does not mention the requirement/);
    // Office path amounts: obligated is labelled obligated (never the ceiling as "lifetime total");
    // an unreported amount is unknown, never a measured zero (2026-11-28 MRR audit).
    const byPiid = Object.fromEntries(s.awards.map((a) => [a.contractNumber.state === 'value' ? a.contractNumber.value : '?', a]));
    expect(byPiid['36C25020P0593'].amount).toMatchObject({ state: 'value', value: { value: 265_593, label: 'obligated' } });
    expect(byPiid['36C25099P0001'].amount.state).toBe('unknown');
  });
});

describe('office buyer history: unavailable is never "Measured zero" (2026-10-07)', () => {
  const vaReq = (office: string) =>
    normalizeRequirement({
      title: 'IT help desk support for the VA medical center in Cleveland, Ohio',
      agency: 'Department of Veterans Affairs',
      office,
      keyword: 'IT help desk support',
      description: 'IT help desk support for the VA medical center in Cleveland, Ohio',
      naics: '541512',
      place_of_performance_state: 'OH',
    }).normalized;
  const row = {
    piid: 'ZZ0001', recipientName: 'X', recipientUei: 'X', awardAmount: 1, description: 'PHARMACY', startDate: '2020-01-01',
    endDate: '2021-01-01', awardingAgency: 'Department of Veterans Affairs', awardingSubAgency: 'Department of Veterans Affairs',
    awardingOffice: '36C250', awardingOfficeCode: '36C250', naicsCode: '325412', pscCode: '6505', popState: 'CA', popCity: 'X',
    awardType: 'PO', awardId: 'CONT_AWD_ZZ0001', asOf: '2026-07-23',
  };
  const result = (rows: typeof row[]) => ({ ok: true, asOf: '2026-07-23', retrievedAt: '2026-10-07T00:00:00.000Z', query: {}, rows });

  it('an office code with no awards at all is unavailable (possibly mistyped), not a measured zero', async () => {
    calls.impl = () => ({ incumbent: null, _meta: { grounded: false, degraded: false } });
    const s = await buildSection9(vaReq('ZZ9999 NOT A REAL OFFICE'), '541512', { officeAwardLookup: async () => result([]) });
    expect(s.awardsFinding.state).toBe('unknown');
    expect(JSON.stringify(s.awardsFinding)).toMatch(/has no awards at all .* may be mistyped .* unavailable, not zero/);
  });

  it('a failed office-exists check is unavailable, never zero, and never shows the raw error', async () => {
    calls.impl = () => ({ incumbent: null, _meta: { grounded: false, degraded: false } });
    const s = await buildSection9(vaReq('36C250 250-NETWORK CONTRACT OFFICE 10 (36C250)'), '541512', {
      officeAwardLookup: async (q) => (q.naics ? result([]) : { ...result([]), ok: false, error: 'BigQuery timeout ECONNRESET' }),
    });
    expect(s.awardsFinding.state).toBe('unknown');
    const text = JSON.stringify(s.awardsFinding);
    expect(text).toMatch(/could not confirm that contracting office 36C250 exists.*unavailable, not zero/);
    expect(text).not.toMatch(/BigQuery|ECONNRESET|timeout/);
  });

  it('a real office with awards, none under the scope, is a genuine measured zero', async () => {
    calls.impl = () => ({ incumbent: null, _meta: { grounded: false, degraded: false } });
    const s = await buildSection9(vaReq('36C250 250-NETWORK CONTRACT OFFICE 10 (36C250)'), '541512', {
      officeAwardLookup: async (q) => result(q.naics ? [] : [row]),
    });
    expect(s.awardsFinding.state).toBe('true_zero');
    expect(JSON.stringify(s.awardsFinding)).toMatch(/has federal awards, but none under the stated/);
  });

  it('office text with no recognisable code is unavailable, never a measured zero', async () => {
    calls.impl = (tool) => (tool === 'search_past_contracts' ? { awards: [], _meta: { grounded: true, degraded: false } } : { incumbent: null, _meta: { grounded: false, degraded: false } });
    const s = await buildSection9(vaReq('Louis Stokes Cleveland VA Medical Center'), '541512');
    expect(s.awardsFinding.state).toBe('unknown');
    expect(JSON.stringify(s.awardsFinding)).toMatch(/no recognisable office code.*unavailable, not zero/);
  });
});

describe('buyer-history wording says only what the evidence shows (#2813 review)', () => {
  const awardRow = (o: Record<string, unknown>) => ({
    piid: 'P1', recipientName: 'X', recipientUei: 'X', obligatedNet: 1000, currentValue: 1000, ceiling: null, description: 'PHARMACY SUPPLIES',
    startDate: '2024-01-01', endDate: '2025-01-01', awardingAgency: 'Department of Veterans Affairs', awardingSubAgency: 'Department of Veterans Affairs',
    awardingOffice: '36C250', awardingOfficeCode: '36C250', naicsCode: '541512', pscCode: 'DA01', popState: 'OH', popCity: 'Cleveland',
    awardType: 'PO', awardId: 'CONT_AWD_P1', asOf: '2026-07-23', ...o,
  });
  const ok = (rows: unknown[]) => ({ ok: true, asOf: '2026-07-23', retrievedAt: '2026-11-30T00:00:00.000Z', query: {}, rows });
  const finding = (s: { awardsFinding: unknown }) => JSON.stringify(s.awardsFinding);

  it('1a: the agency path (no office queried) never says "this office"', async () => {
    calls.impl = (t) => (t === 'search_past_contracts'
      ? { awards: [{ awardId: 'A1', piid: 'A1', recipientName: 'X', description: 'PHARMACY SUPPLIES', awardingAgency: 'Department of Veterans Affairs', naicsCode: '541512', pscCode: 'DA01' }], _meta: { grounded: true, degraded: false } }
      : { incumbent: null, _meta: { grounded: false, degraded: false } });
    const req = normalizeRequirement({ title: 'IT help desk', agency: 'Department of Veterans Affairs', keyword: 'IT help desk support', description: 'IT help desk support', naics: '541512' }).normalized;
    const s = await buildSection9(req, '541512');
    expect(s.awards.length).toBeGreaterThan(0);
    expect(finding(s)).not.toMatch(/this office/);
    expect(finding(s)).toMatch(/award descriptions/);
  });

  it('1b: the office path with no NAICS/PSC (every row basis "none") never says "same code"', async () => {
    calls.impl = () => ({ incumbent: null, _meta: { grounded: false, degraded: false } });
    const req = normalizeRequirement({ title: 'IT help desk', agency: 'Department of Veterans Affairs', office: '36C250', keyword: 'IT help desk support', description: 'IT help desk support' }).normalized;
    const s = await buildSection9(req, undefined as unknown as string, { officeAwardLookup: async () => ok([awardRow({})]) });
    expect(s.awards.map((a) => a.relevance?.basis)).toEqual(['none']);
    expect(finding(s)).not.toMatch(/same code|on code only/);
    expect(finding(s)).toMatch(/other purchases by this office, not prior purchases of this work/);
  });

  it('1d: an empty description is never read as "the description does not mention it"', async () => {
    calls.impl = () => ({ incumbent: null, _meta: { grounded: false, degraded: false } });
    const req = normalizeRequirement({ title: 'IT help desk', agency: 'Department of Veterans Affairs', office: '36C250', keyword: 'IT help desk support', description: 'IT help desk support', naics: '541512' }).normalized;
    const s = await buildSection9(req, '541512', { officeAwardLookup: async () => ok([awardRow({ description: '' }), awardRow({ piid: 'P2', awardId: 'CONT_AWD_P2', description: null })]) });
    expect(s.awards.map((a) => a.relevance?.basis)).toEqual(['code', 'code']);
    const text = finding(s);
    expect(text).toMatch(/source gave no award descriptions for these 2 awards/);
    expect(text).not.toMatch(/descriptions mention|of the \d+ award descriptions/);
  });
});


describe('#2813 follow-up: evidence cards on the agency path', () => {
  it('buyer-history cards and summary never say "scoped contracting office" when no office code was queried', async () => {
    const { buildEvidenceBuckets } = await import('./evidence-buckets');
    const b = buildEvidenceBuckets({
      officeQueried: false,
      awards: [{ evidenceClass: 'in_scope', relevanceBasis: 'none', description: '', contractNumber: 'A1' } as never],
    });
    expect(JSON.stringify(b.buyerHistory)).not.toMatch(/scoped contracting office/);
    expect(b.buyerHistory.rows[0].whyItMatters).toMatch(/No matching code and no description/);
  });
});

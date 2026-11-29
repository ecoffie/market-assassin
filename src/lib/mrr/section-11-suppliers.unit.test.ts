/**
 * §11 Potential Supplier Information — done-tests + fail-closed mutation guards.
 *
 * Mutation targets (must FAIL CLOSED):
 * - Failed depth → unknown counts (never true_zero / "0 suppliers" as absence finding)
 * - Truncated sample_coverage < 1 → limitation; raw count is sample, not population
 * - One corporate family / two UEIs → raw=2, deduplicatedFamilyCount=1
 */
import { describe, it, expect } from 'vitest';
import { buildSection11, qualifiedSocioLabels } from './section-11-suppliers';
import { normalizeRequirement } from './normalizer';
import type { CorporateFamilyResolution, EvidenceRef } from './types';

const REQ = normalizeRequirement({
  title: 'Janitorial Services',
  agency: 'Department of Defense',
  naics: '561720',
  keyword: 'janitorial',
  description: 'Facilities janitorial support.',
  place_of_performance_state: 'FL',
}).normalized;

const EV: EvidenceRef = {
  source: 'Mindy MCP assess_market_depth',
  retrievedAt: '2026-09-05T12:00:00.000Z',
  query: { naics: '561720', set_aside: 'Small Business', limit: 50, state: 'FL' },
};

function family(
  uei: string,
  opts: {
    familyKey?: string;
    displayName?: string;
    eligible?: boolean;
    confidence?: CorporateFamilyResolution['confidence'];
    method?: CorporateFamilyResolution['method'];
  } = {},
): CorporateFamilyResolution {
  const eligible = opts.eligible !== false;
  const key = opts.familyKey ?? `family:${uei}`;
  return {
    canonical: eligible
      ? { familyKey: key, displayName: opts.displayName ?? `Canonical ${uei}` }
      : null,
    memberUeis: [uei],
    method: opts.method ?? (eligible ? 'usaspending_parent_uei' : 'lookup_failed'),
    confidence: opts.confidence ?? (eligible ? 'high' : 'unresolved'),
    evidence: {
      source: 'injected_fixture',
      query: { uei },
      parentUeiDistinct: eligible ? ['PARENT1'] : [],
      support: [],
      retrievedAt: EV.retrievedAt,
      warehouseAsOf: '2026-09-01',
    },
    asOf: '2026-09-01',
    rawUei: uei,
    ruleOfTwoEligible: eligible,
    ...(eligible ? {} : { ineligibleReason: 'lookup failed in fixture' }),
  };
}

function biz(
  uei: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    uei,
    legalBusinessName: `Legal ${uei}`,
    cageCode: '1ABC2',
    state: 'FL',
    city: 'Tampa',
    pocName: 'Jane Doe',
    certifications: ['8(a)', 'WOSB'],
    totalObligated: 1_000_000,
    awardCount: 5,
    distinctAgencyCount: 2,
    lastActionDate: '2025-06-01',
    score: 80,
    tier: 'active_performer',
    ...overrides,
  };
}

describe('§11 missing NAICS', () => {
  it('returns unknown counts and explains the missing NAICS in efforts', async () => {
    const s = await buildSection11(REQ, undefined, {
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.suppliers).toHaveLength(0);
    expect(s.rawUeiCount.state).toBe('unknown');
    expect(s.deduplicatedFamilyCount.state).toBe('unknown');
    expect(s.effortsToLocate.state).toBe('value');
    expect((s.effortsToLocate as { value: string }).value).toMatch(/no NAICS code was provided/i);
    expect(s.calls).toHaveLength(0);
    // Missing input is never described as a failed lookup.
    expect(s.notRun).toBe('missing_naics');
    expect(s.funnel.ran).toBe(false);
    expect(s.limitations.some((l) => /missing input, not a failed lookup/i.test(l))).toBe(true);
    expect(JSON.stringify(s)).not.toMatch(/lookup failed|the stated NAICS/i);
  });
});

describe('§11 mutation: failed / degraded depth must not become true_zero', () => {
  it('FAILED depth → unknown counts, never true_zero / fabricated empty market', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthOk: false,
      depthError: 'ECONNRESET',
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.suppliers).toHaveLength(0);
    expect(s.rawUeiCount.state).toBe('unknown');
    expect(s.deduplicatedFamilyCount.state).toBe('unknown');
    expect(JSON.stringify(s.rawUeiCount)).toContain('ECONNRESET');
    expect(s.rawUeiCount.state).not.toBe('true_zero');
    expect(s.deduplicatedFamilyCount.state).not.toBe('true_zero');
    expect((s.effortsToLocate as { value: string }).value).toMatch(/FAILED/);
    // Must not read like a measured "0 suppliers" finding
    expect(JSON.stringify(s)).not.toMatch(/no capable suppliers in sample/);
  });

  it('DEGRADED depth → unknown counts, empty suppliers, efforts log degradation', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [biz('UEIAAA111111')],
        sample_coverage: 1,
        _meta: { grounded: true, degraded: true },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.suppliers).toHaveLength(0);
    expect(s.rawUeiCount.state).toBe('unknown');
    expect(s.deduplicatedFamilyCount.state).toBe('unknown');
    expect(s.rawUeiCount.state).not.toBe('true_zero');
    expect((s.effortsToLocate as { value: string }).value).toMatch(/degraded/i);
  });
});

describe('§11 measured empty sample', () => {
  it('grounded:false + empty businesses → true_zero evaluated sample, matching census stays separate', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [],
        sample_coverage: 1,
        capable_depth: 0,
        matching_uei_count: 1366,
        eligible_population: 39848,
        _meta: { grounded: false, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.rawUeiCount).toMatchObject({ state: 'value', value: 1366 });
    expect(s.evaluatedUeiCount.state).toBe('true_zero');
    expect(s.eligiblePopulation).toMatchObject({ state: 'value', value: 39848 });
    expect(s.deduplicatedFamilyCount.state).toBe('true_zero');
    expect(s.suppliers).toHaveLength(0);
  });

  it('empty businesses without matching census is a measured empty evaluated sample', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [],
        sample_coverage: 1,
        capable_depth: 0,
        _meta: { grounded: false, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.rawUeiCount.state).toBe('true_zero');
    expect((s.rawUeiCount as { label: string }).label).toBe(
      'evaluated sample contained 0 businesses',
    );
  });
});

describe('§11 mutation: truncated sample is not a population', () => {
  it('sample_coverage < 1 adds a limitation and still reports sample UEI count as value', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [biz('UEIAAA111111'), biz('UEIBBB222222', { score: 60, tier: 'capable' })],
        sample_coverage: 0.05,
        eligible_population: 400,
        capable_depth: 2,
        market_depth: 2,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.rawUeiCount).toMatchObject({ state: 'value', value: 2 });
    expect(s.limitations.some((l) => /a sample, not a census/i.test(l))).toBe(true);
    const efforts = (s.effortsToLocate as { value: string }).value;
    // Every figure names its population; no raw engine ratio reaches the reader.
    expect(efforts).toMatch(/400 firms are registered in SAM as small under the ordinary size standard for NAICS 561720 in Florida \(firms whose SAM size status is an SBA exception are not in this count\); 2 of them \(0\.5%\) hold a current or recently ended federal prime contract/);
    expect(efforts).not.toMatch(/sample_coverage|0\.05/);
    // Must not claim the sample size is the population
    expect(JSON.stringify(s.limitations)).not.toMatch(/complete population/i);
    expect(JSON.stringify(s)).not.toMatch(/matching\/eligible population/i);
  });
});

describe('§11 corporate-family dedup', () => {
  it('one family / two UEIs → rawUeiCount 2, deduplicatedFamilyCount 1, one table row', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [
          biz('UEIAAA111111', { score: 90, awardCount: 10, totalObligated: 5_000_000 }),
          biz('UEIBBB222222', {
            score: 55,
            tier: 'capable',
            awardCount: 2,
            totalObligated: 100_000,
            legalBusinessName: 'Sister Co',
          }),
        ],
        sample_coverage: 1,
        capable_depth: 2,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) =>
        family(uei, {
          familyKey: 'family:PARENT1',
          displayName: 'Parent Holdings LLC',
          eligible: true,
          confidence: 'high',
        }),
    });
    expect(s.rawUeiCount).toMatchObject({ state: 'value', value: 2 });
    expect(s.deduplicatedFamilyCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.suppliers).toHaveLength(1);
    // Richest member kept
    expect(s.suppliers[0].uei).toMatchObject({ state: 'value', value: 'UEIAAA111111' });
    expect(s.suppliers[0].canonicalName).toMatchObject({
      state: 'value',
      value: 'Parent Holdings LLC',
    });
  });

  it('unresolved family still appears as a UEI row but is excluded from dedup count', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [
          biz('UEIGOOD11111'),
          biz('UEIBAD222222', { score: 50, tier: 'capable' }),
        ],
        sample_coverage: 1,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => {
        if (uei === 'UEIBAD222222') {
          return family(uei, { eligible: false, confidence: 'unresolved', method: 'lookup_failed' });
        }
        return family(uei, { familyKey: 'family:GOOD', eligible: true });
      },
    });
    expect(s.rawUeiCount).toMatchObject({ state: 'value', value: 2 });
    expect(s.deduplicatedFamilyCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.suppliers).toHaveLength(2);
    const bad = s.suppliers.find((r) => r.uei.state === 'value' && r.uei.value === 'UEIBAD222222');
    expect(bad).toBeTruthy();
    expect(bad!.resolutionConfidence.state).toBe('unknown');
  });

  it('fleet-wide resolve failure → deduplicatedFamilyCount unknown', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [biz('UEIAAA111111'), biz('UEIBBB222222', { tier: 'capable', score: 50 })],
        sample_coverage: 1,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) =>
        family(uei, { eligible: false, method: 'lookup_failed', confidence: 'unresolved' }),
    });
    expect(s.rawUeiCount).toMatchObject({ state: 'value', value: 2 });
    expect(s.deduplicatedFamilyCount.state).toBe('unknown');
    expect(s.suppliers).toHaveLength(2);
  });
});

describe('§11 field honesty', () => {
  it('missing CAGE / POC / size are unknown — never empty string or false', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [
          biz('UEIAAA111111', {
            cageCode: null,
            pocName: null,
            certifications: ['HUBZone'],
          }),
        ],
        sample_coverage: 1,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.suppliers).toHaveLength(1);
    const row = s.suppliers[0];
    expect(row.cage.state).toBe('unknown');
    expect(row.poc.state).toBe('unknown');
    expect(row.businessSize.state).toBe('unknown');
    expect(JSON.stringify(row.cage)).not.toContain('"value":""');
    expect(JSON.stringify(row.businessSize)).not.toMatch(/"value":false/);
    expect(row.socioeconomic).toMatchObject({ state: 'value', value: ['HUBZone (listed in SAM; SBA certification not confirmed here)'] });
    expect(row.capabilityEvidence.state).toBe('value');
    expect(row.relevantAwardEvidence.state).toBe('value');
  });

  it('propagates SAM per-NAICS size without inferring from name or award dollars', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [
          biz('UEISMALL0001', {
            legalBusinessName: 'GIANT FEDERAL SYSTEMS INC',
            totalObligated: 50_000_000,
            sizeStatus: 'Y',
            sizeStatusNaics: '561720',
            sizeStatusSource: 'sam_entity_naics_list',
          }),
          biz('UEILARGE0002', {
            legalBusinessName: 'tiny janitorial llc',
            totalObligated: 12_000,
            sizeStatus: 'N',
            sizeStatusNaics: '561720',
          }),
          biz('UEIEXC000003', {
            sizeStatus: 'E',
            sizeStatusNaics: '561720',
          }),
          biz('UEIOTHERNAICS', {
            sizeStatus: 'Y',
            sizeStatusNaics: '541512',
          }),
        ],
        sample_coverage: 1,
        matching_uei_count: 4,
        eligible_population: 4,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    const byUei = Object.fromEntries(
      s.suppliers.map((row) => [
        row.uei.state === 'value' ? row.uei.value : '',
        row.businessSize,
      ]),
    );
    expect(byUei.UEISMALL0001).toMatchObject({ state: 'value' });
    expect(String((byUei.UEISMALL0001 as { value: string }).value)).toMatch(/Small \(SAM self-certified for NAICS 561720/);
    expect(String((byUei.UEISMALL0001 as { value: string }).value)).not.toMatch(/GIANT|50,000,000|50000000/i);
    expect(byUei.UEILARGE0002).toMatchObject({ state: 'value' });
    expect(String((byUei.UEILARGE0002 as { value: string }).value)).toMatch(/Other than small/);
    expect(byUei.UEIEXC000003.state).toBe('unknown');
    expect(byUei.UEIOTHERNAICS.state).toBe('unknown');
  });

  it('emerging-only sample does not invent capable suppliers in the table', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [biz('UEIEMERGE001', { tier: 'emerging', score: 30 })],
        sample_coverage: 1,
        capable_depth: 0,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.rawUeiCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.suppliers).toHaveLength(0);
    expect(s.limitations.some((l) => /emerging\/registered_only/i.test(l))).toBe(true);
  });

  it('records exact tool args in effortsToLocate', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [biz('UEIAAA111111')],
        sample_coverage: 1,
        capable_depth: 1,
        market_depth: 1,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    // Exact arguments live on the call record (rendered in the appendix calls table).
    expect(s.calls[0].args).toMatchObject({
      naics: '561720',
      set_aside: 'Small Business',
      limit: 50,
      state: 'FL',
    });
    const efforts = (s.effortsToLocate as { value: string }).value;
    expect(efforts).toMatch(/NAICS 561720 located in Florida/);
    expect(efforts).toMatch(/does not filter by contracting office/);
    expect(efforts).not.toMatch(/matching\/eligible population/i);
    expect(s.evaluatedUeiCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.toolLimit).toMatchObject({ state: 'value', value: 50 });
    expect(s.ambiguousParentCount).toMatchObject({ state: 'value', value: 0 });
  });

  it('does not echo depth-tool Rule-of-Two MET caveats as MRR limitations', async () => {
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: [biz('UEIAAA111111')],
        sample_coverage: 0.05,
        capable_depth: 2,
        caveats: [
          'Rule of Two is MET — finding at least two capable firms proves they exist.',
          'Counts reflect SAM-registered, active entities.',
        ],
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.limitations.some((l) => /Rule of Two is MET/i.test(l))).toBe(false);
    expect(s.limitations.some((l) => /SAM-registered, active entities/i.test(l))).toBe(true);
  });
});

describe('§11 sample semantics — matching census vs evaluated sample vs eligible population', () => {
  it('keeps businesses.length, requested limit, and eligible population as separate values', async () => {
    const businesses = Array.from({ length: 50 }, (_, i) => {
      const uei = `UEI${String(i).padStart(9, '0')}`;
      return biz(uei, {
        score: 1000 - i,
        tier: i % 3 === 0 ? 'active_performer' : 'capable',
        awardCount: Math.max(1, 20 - (i % 20)),
      });
    });

    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses,
        matching_uei_count: 1366,
        sample_coverage: 1366 / 39848,
        eligible_population: 39848,
        capable_depth: 50,
        market_depth: 50,
        sample_size: 50,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => {
        const idx = Number(uei.replace(/^UEI/, ''));
        if (idx < 32) {
          return family(uei, {
            familyKey: `family:${uei}`,
            eligible: true,
            confidence: 'high',
          });
        }
        return family(uei, {
          eligible: false,
          method: 'conflicting_parent_uei',
          confidence: 'unresolved',
        });
      },
    });

    expect(businesses.length).toBe(50);
    expect(s.toolLimit).toMatchObject({ state: 'value', value: 50 });
    expect(s.rawUeiCount).toMatchObject({ state: 'value', value: 1366 });
    expect(s.evaluatedUeiCount).toMatchObject({ state: 'value', value: 50 });
    expect(s.deduplicatedFamilyCount).toMatchObject({ state: 'value', value: 32 });
    expect(s.ambiguousParentCount).toMatchObject({ state: 'value', value: 18 });
    expect(s.eligiblePopulation).toMatchObject({ state: 'value', value: 39848 });
    expect(s.suppliers.length).toBeGreaterThanOrEqual(25);

    const steps = Object.fromEntries(s.funnel.steps.map((step) => [step.key, step]));
    expect(steps.registered.count).toBe(39848);
    expect(steps.performers).toMatchObject({ count: 1366, share: '3.4% of the 39,848 registered firms' });
    expect(steps.scored).toMatchObject({ count: 50, share: '0.1% of the 39,848 registered firms' });
    expect(steps.returned.count).toBe(50);
    expect(steps.families).toMatchObject({ count: 32, label: 'distinct parent companies among the 50 capable listed firms' });
    expect(steps.unresolved.count).toBe(18);
    expect(steps.returned.label).toMatch(/50 of them capable or active/);
    expect(JSON.stringify(s.deduplicatedFamilyCount)).not.toMatch(/1366|39848/);
    expect(s.funnel.summary).not.toMatch(/complete market/i);
  });

  it('does not describe 43 capable/active UEIs as the complete 50-row sample', async () => {
    const sampled = Array.from({ length: 50 }, (_, i) => {
      const uei = `SAMP${String(i).padStart(8, '0')}`;
      if (i < 43) return biz(uei, { score: 80 - i, tier: 'capable' });
      return biz(uei, { score: 10, tier: 'emerging' });
    });
    const s = await buildSection11(REQ, '561720', {
      depthResult: {
        businesses: sampled,
        matching_uei_count: 791,
        eligible_population: 39848,
        sample_coverage: 791 / 39848,
        sample_size: 50,
        _meta: { grounded: true, degraded: false },
      },
      depthEvidence: EV,
      resolveFamily: async (uei) => family(uei),
    });
    expect(s.boundedSampleReturned).toMatchObject({ state: 'value', value: 50 });
    expect(s.capableActiveCount).toMatchObject({ state: 'value', value: 43 });
    expect(s.evaluatedUeiCount).toMatchObject({ state: 'value', value: 43 });
    expect(s.excludedBeforeFamilyResolution).toMatchObject({ state: 'value', value: 7 });
    expect(s.rawUeiCount).toMatchObject({ state: 'value', value: 791 });
    const blob = JSON.stringify(s);
    const steps = Object.fromEntries(s.funnel.steps.map((step) => [step.key, step]));
    expect(steps.returned.count).toBe(50);
    expect(steps.returned.label).toMatch(/43 of them capable or active/);
    expect(steps.families.label).toBe('distinct parent companies among the 43 capable listed firms');
    expect(steps.performers.share).toBe('2.0% of the 39,848 registered firms');
    expect(s.funnel.summary).toMatch(/43 of them capable or active/);
    expect(blob).not.toMatch(/43-row bounded sample/);
    expect(blob).not.toMatch(/complete 50-row sample of 43/);
  });
});

describe('§11 socio-economic labels are qualified (no bare designation in an acquisition document)', () => {
  it('only a current dated SBA record says SBA-certified; everything else is "listed in SAM; not confirmed"', () => {
    expect(qualifiedSocioLabels({
      certifications: ['8(a)', 'HUBZone', 'WOSB', 'SDVOSB', 'Minority Owned'],
      certificationStatus: [
        { program: '8(a)', status: 'current', expires_on: '2029-08-14' },
        { program: 'HUBZone', status: 'unknown', expires_on: null },
        { program: 'WOSB', status: 'not_confirmed', expires_on: null },
      ],
    })).toEqual([
      '8(a) (SBA-certified, record valid through 2029-08-14)',
      'HUBZone (listed in SAM; SBA certification not confirmed here)',
      'WOSB (listed in SAM; SBA certification not confirmed here)',
      'SDVOSB (listed in SAM; SBA certification not confirmed here)',
    ]);
  });
  it('no status from the source (older evidence) never upgrades to SBA-certified', () => {
    expect(qualifiedSocioLabels({ certifications: ['8(a)'] })).toEqual(['8(a) (listed in SAM; SBA certification not confirmed here)']);
    expect(qualifiedSocioLabels({ certifications: [] })).toEqual([]);
  });
});



describe("§11 limitations are customer wording, never the tool's host instructions (Ralph, 2026-11-29)", () => {
  // Verbatim from assess_market_depth (src/lib/gov-buyer/market-research.ts).
  const CERT_CAVEAT = 'Certification source matters: 8(a) and HUBZone come from SAM’s SBA-certified field (vetted); certificationStatus says whether each is current or expired (dated record vs today) or unknown (no dated record — say "not confirmed", never "certified"). An expired one is listed in certificationsExpired and is NOT held. WOSB, EDWOSB, SDVOSB and VOSB are listed in SAM as business types: SBA may certify them, but this data cannot confirm it — use certificationStatus[].note ("listed in SAM as <type>; SBA certification not confirmed here"); never say "self-certified", and never "SBA-certified" without a record. The rubric weights confirmed certifications higher; verify certification with SBA before a set-aside determination.';
  const EXCEPTION_CAVEAT =
    'SBA SIZE-STANDARD EXCEPTIONS APPLY: 996 firms in NAICS 541330 carry an exception flag in SAM, so the ordinary size standard does ' +
    'not determine their status. Mindy has not yet evaluated those exception-specific standards and therefore CANNOT conclusively determine ' +
    'that fewer than two qualifying small businesses exist. Size-status coverage 61.0% (small 2 · not-small 140 · exception 996 · not stated 12).';
  const HOST = /\b[a-z]+[A-Z][A-Za-z]+\b|\[\]|never say|say "|self-certified|quote the note/;

  it('the certification caveat becomes the one customer sentence (no field names, no "say …" instructions)', async () => {
    const { customerCaveat, CERTIFICATION_LIMITATION } = await import('./section-11-suppliers');
    expect(HOST.test(CERT_CAVEAT)).toBe(true); // the raw caveat really is host text
    const out = customerCaveat(CERT_CAVEAT)!;
    expect(out).toBe(CERTIFICATION_LIMITATION);
    expect(out).not.toMatch(HOST);
    expect(out).toMatch(/listed in SAM; SBA certification not confirmed here/);
  });

  it('the exception-flag caveat explains the scope plainly next to the small-business headline', async () => {
    const { customerCaveat } = await import('./section-11-suppliers');
    const out = customerCaveat(EXCEPTION_CAVEAT)!;
    expect(out).toMatch(/996 firms registered under NAICS 541330 carry an SBA size-standard exception flag/);
    expect(out).toMatch(/counted neither as small nor as other-than-small/);
    expect(out).toMatch(/small 2, not small 140, exception 996, not stated 12/);
    expect(out).not.toMatch(/CANNOT|APPLY:/);
  });

  it('any other caveat with host text is left out; a plain one is kept', async () => {
    const { customerCaveat } = await import('./section-11-suppliers');
    expect(customerCaveat('Each business carries certificationStatus with a note: quote the note.')).toBeNull();
    expect(customerCaveat('Activity (award history, revenue) is sourced from USASpending.')).toBe('Activity (award history, revenue) is sourced from USASpending.');
  });
});

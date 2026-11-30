/**
 * §12 Small Business Opportunities / Rule of Two — fail-closed mutation tests.
 *
 * Mutation targets (must FAIL CLOSED):
 * 1. Naive UEI counting (3 UEIs / 1 family → count 1, not met)
 * 2. Name-only: similar names stay 2 only when truly separate UEIs / no shared parent
 * 3. Ambiguous parent (ruleOfTwoEligible false) cannot be the 2nd firm making RoT met
 * 4. Failed read → unknown/insufficient, never not_met from fabricated 0
 * 5. Truncated sample_coverage < 1 with <2 families → undetermined not not_met
 * 6. Missing size → exclude (don't treat missing as small)
 * 7. One family two UEIs → at most 1 toward RoT
 */
import { describe, it, expect } from 'vitest';
import { buildSection12 } from './section-12-rule-of-two';
import type { Section11 } from './section-11-suppliers';
import { normalizeRequirement } from './normalizer';
import type {
  CorporateFamilyResolution,
  EvidenceRef,
  GroundedField,
  SupplierRow,
} from './types';
import { trueZero, unknown, value } from './grounding';
import type { ToolCall } from './mindy-client';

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

const GOALING_OK = {
  agency: 'Department of Defense',
  fiscal_year: 2025,
  total_obligated: 1e9,
  goals: [
    {
      category: 'Small Business (prime)',
      goal_pct: 23,
      actual_setaside_pct: 25,
      gap_pct: 2,
      meets_goal: true,
    },
  ],
  _meta: {
    grounded: true,
    degraded: false,
    fiscal_year: 2025,
    small_business_setaside_share: 25,
    meets_small_business_goal: true,
    basis: 'test',
  },
};

function family(
  uei: string,
  opts: {
    familyKey?: string;
    displayName?: string;
    eligible?: boolean;
    confidence?: CorporateFamilyResolution['confidence'];
    method?: CorporateFamilyResolution['method'];
    reason?: string;
  } = {},
): CorporateFamilyResolution {
  const eligible = opts.eligible !== false;
  const key = opts.familyKey ?? uei;
  return {
    canonical: eligible
      ? { familyKey: key, displayName: opts.displayName ?? `Canonical ${uei}` }
      : null,
    memberUeis: [uei],
    method:
      opts.method ??
      (eligible ? 'self_null_or_absent_parent' : 'conflicting_parent_uei'),
    confidence: opts.confidence ?? (eligible ? 'medium' : 'unresolved'),
    evidence: {
      source: 'injected_fixture',
      query: { uei },
      parentUeiDistinct: eligible ? [] : ['P1', 'P2'],
      support: [],
      retrievedAt: EV.retrievedAt,
      warehouseAsOf: '2026-09-01',
    },
    asOf: '2026-09-01',
    rawUei: uei,
    ruleOfTwoEligible: eligible,
    ...(eligible
      ? {}
      : { ineligibleReason: opts.reason ?? 'ambiguous parent_uei' }),
  };
}

function gfStr(v: string | null, reason = 'missing'): GroundedField<string> {
  return v ? value(v, EV) : unknown(reason, [EV]);
}

function supplier(opts: {
  uei: string;
  family: CorporateFamilyResolution;
  name?: string;
  size?: string | null;
  socio?: string[] | null;
  capability?: string | null;
  tier?: 'active_performer' | 'capable' | 'emerging';
}): SupplierRow {
  const tier = opts.tier ?? 'capable';
  const capability =
    opts.capability === null
      ? null
      : opts.capability ??
        `tier=${tier}; awards=3; totalObligated=$1.0M`;
  return {
    canonicalName: gfStr(opts.name ?? opts.family.canonical?.displayName ?? opts.uei),
    legalEntityName: gfStr(opts.name ?? `Legal ${opts.uei}`),
    uei: value(opts.uei, EV),
    cage: unknown('no cage', [EV]),
    businessSize:
      opts.size === null || opts.size === undefined
        ? unknown('SAM business-size status was not present', [EV])
        : value(opts.size, EV),
    socioeconomic:
      opts.socio === null
        ? unknown('no certs', [EV])
        : value(opts.socio ?? [], EV),
    location: value('Tampa, FL', EV),
    poc: unknown('no poc', [EV]),
    capabilityEvidence: capability
      ? value(capability, EV)
      : unknown('no capability', [EV]),
    relevantAwardEvidence: value('3 award(s)', EV),
    resolutionConfidence: opts.family.ruleOfTwoEligible
      ? value(opts.family.confidence, EV)
      : unknown(opts.family.ineligibleReason ?? 'unresolved', [EV]),
    family: opts.family,
  };
}

function emptyS11(overrides: Partial<Section11> = {}): Section11 {
  return {
    suppliers: [],
    rawUeiCount: unknown('empty fixture'),
    deduplicatedFamilyCount: unknown('empty fixture'),
    evaluatedUeiCount: unknown('empty fixture'),
    boundedSampleReturned: unknown('empty fixture'),
    capableActiveCount: unknown('empty fixture'),
    excludedBeforeFamilyResolution: unknown('empty fixture'),
    toolLimit: unknown('empty fixture'),
    ambiguousParentCount: unknown('empty fixture'),
    eligiblePopulation: unknown('empty fixture'),
    matchingCoverage: unknown('empty fixture'),
    sampleToMatchingCoverage: unknown('empty fixture'),
    effortsToLocate: value('fixture', EV),
    calls: [],
    limitations: [],
    scopeLabel: 'fixture market-capacity sample',
    evidenceClass: 'contextual',
    observedDimensions: ['naics', 'geography'],
    retrievalManifests: [],
    ...overrides,
  };
}

function depthCall(
  result: Record<string, unknown>,
  ok = true,
): ToolCall {
  return {
    tool: 'assess_market_depth',
    args: { naics: '561720', set_aside: 'Small Business', limit: 50, state: 'FL' },
    evidence: EV,
    ok,
    ...(ok ? { result } : { error: 'ECONNRESET' }),
  };
}

describe('§12 mutation 1 — naive UEI counting', () => {
  it('3 UEIs under 1 family → capableFamilyCount 1, determination NOT met', async () => {
    const parent = 'PARENT000001';
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'CHILD000000A',
          family: family('CHILD000000A', {
            familyKey: parent,
            displayName: 'Acme Holdings',
            method: 'usaspending_parent_uei',
            confidence: 'high',
          }),
          size: 'Small Business',
          socio: ['8(a)'],
          tier: 'active_performer',
        }),
        // §11 normally collapses siblings; if both rows appear, count once.
        supplier({
          uei: 'CHILD000000B',
          family: family('CHILD000000B', {
            familyKey: parent,
            displayName: 'Acme Holdings',
            method: 'usaspending_parent_uei',
            confidence: 'high',
          }),
          size: 'Small Business',
          socio: ['8(a)'],
          tier: 'capable',
        }),
        supplier({
          uei: 'CHILD000000C',
          family: family('CHILD000000C', {
            familyKey: parent,
            displayName: 'Acme Holdings',
            method: 'usaspending_parent_uei',
            confidence: 'high',
          }),
          size: 'Small Business',
          socio: [],
          tier: 'capable',
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1,
          capable_depth: 3,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });

    expect(s.capableFamilyCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.countedFamilies).toHaveLength(1);
    expect(s.countedFamilies[0].familyKey).toBe(parent);
    // Tool said met on UEI count; family dedup → not supportable.
    expect(s.determination.state === 'degraded' || s.determination.state === 'value').toBe(true);
    if (s.determination.state === 'value') {
      expect(s.determination.value).not.toBe('met');
    }
    if (s.determination.state === 'degraded') {
      expect(s.determination.reason).toMatch(
        /UEI count inflated; parent-deduplicated capable families among the evaluated sample = 1/,
      );
      expect(s.determination.value).not.toBe('met');
    }
    expect(JSON.stringify(s.recommendation)).toMatch(/Insufficient evidence|not supported/i);
    expect(JSON.stringify(s)).toMatch(/UEI count inflated/);
  });
});

describe('§12 mutation 2 — name-only must not merge separate self-families', () => {
  it('two self-families with similar names stay 2 when separate UEIs and no shared parent', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'SOLOXXXX0001',
          family: family('SOLOXXXX0001', {
            familyKey: 'SOLOXXXX0001',
            displayName: 'Acme Cleaning LLC',
            method: 'self_null_or_absent_parent',
          }),
          name: 'Acme Cleaning LLC',
          size: 'Small Business',
          socio: ['WOSB'],
        }),
        supplier({
          uei: 'SOLOYYYY0002',
          family: family('SOLOYYYY0002', {
            familyKey: 'SOLOYYYY0002',
            displayName: 'Acme Cleaning Inc',
            method: 'self_null_or_absent_parent',
          }),
          name: 'Acme Cleaning Inc',
          size: 'Small Business',
          socio: ['HUBZone'],
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });
    expect(s.capableFamilyCount).toMatchObject({ state: 'value', value: 2 });
    expect(s.determination).toMatchObject({ state: 'value', value: 'met' });
    expect((s.recommendation as { value: string }).value).toMatch(
      /Rule of Two supported: 2 distinct parent-deduplicated capable small businesses/,
    );
  });

  it('ambiguous unresolved parents do not count toward the second firm', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'SOLOXXXX0001',
          family: family('SOLOXXXX0001', {
            familyKey: 'SOLOXXXX0001',
            displayName: 'Acme Cleaning LLC',
          }),
          size: 'Small Business',
        }),
        supplier({
          uei: 'AMBIGUOUS001',
          family: family('AMBIGUOUS001', {
            eligible: false,
            method: 'conflicting_parent_uei',
            reason: 'ambiguous parent_uei: P1, P2',
          }),
          name: 'Acme Cleaning LLC',
          size: 'Small Business',
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });
    expect(s.capableFamilyCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.excluded.some((e) => e.uei === 'AMBIGUOUS001')).toBe(true);
    expect(s.determination.state === 'value' ? s.determination.value : s.determination).not.toEqual(
      expect.objectContaining({ value: 'met' }),
    );
    if (s.determination.state === 'value') {
      expect(s.determination.value).not.toBe('met');
    }
  });
});

describe('§12 mutation 3 — ambiguous parent cannot make RoT met', () => {
  it('one eligible + one ruleOfTwoEligible:false → not met / undetermined, never met', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'GOODUEI00001',
          family: family('GOODUEI00001', { familyKey: 'GOODUEI00001' }),
          size: 'Small Business',
          socio: ['SDVOSB'],
        }),
        supplier({
          uei: 'BADUEI000002',
          family: family('BADUEI000002', {
            eligible: false,
            method: 'conflicting_parent_uei',
          }),
          size: 'Small Business',
          socio: ['SDVOSB'],
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1,
          capable_depth: 2,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });
    expect(s.countedFamilies).toHaveLength(1);
    expect(s.determination.state === 'value' && s.determination.value === 'met').toBe(false);
    expect(s.excluded.some((e) => /ambiguous|ineligible|conflicting/i.test(e.reason))).toBe(
      true,
    );
  });
});

describe('§12 mutation 4 — failed read never becomes not_met', () => {
  it('failed depth → determination unknown, Insufficient evidence, never not_met from 0', async () => {
    const s11 = emptyS11({
      suppliers: [],
      calls: [depthCall({}, false)],
      rawUeiCount: unknown('failed', [EV]),
      deduplicatedFamilyCount: unknown('failed', [EV]),
    });

    const s = await buildSection12(REQ, '561720', s11, {
      depthOk: false,
      goalingResult: GOALING_OK,
    });

    expect(s.determination.state).toBe('unknown');
    expect(s.capableFamilyCount.state).toBe('unknown');
    expect(s.capableFamilyCount.state).not.toBe('true_zero');
    expect(s.determination.state).not.toBe('value');
    expect(JSON.stringify(s.determination)).not.toMatch(/"value":"not_met"/);
    expect((s.recommendation as { value: string }).value).toMatch(
      /No set-aside recommendation can be made from this report/,
    );
    expect(JSON.stringify(s)).not.toMatch(/no small businesses/i);
  });

  it('fleet-wide parent-edge lookup_failed → Unknown determination, never families=0 inflation path', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'FAILUEI00001',
          family: family('FAILUEI00001', {
            eligible: false,
            method: 'lookup_failed',
            reason: 'BigQuery QueryUsagePerDay quota exceeded',
            confidence: 'unresolved',
          }),
          size: 'Small Business',
        }),
        supplier({
          uei: 'FAILUEI00002',
          family: family('FAILUEI00002', {
            eligible: false,
            method: 'lookup_failed',
            reason: 'BigQuery QueryUsagePerDay quota exceeded',
            confidence: 'unresolved',
          }),
          size: 'Small Business',
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 0.03,
          capable_depth: 1366,
          _meta: { grounded: true, degraded: false },
        }),
      ],
      rawUeiCount: value(1366, EV),
      deduplicatedFamilyCount: unknown(
        'corporate-family resolution failed for every supplier UEI — family-deduplicated count cannot be established',
        [EV],
      ),
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });

    expect(s.capableFamilyCount.state).toBe('unknown');
    expect(s.determination.state).toBe('unknown');
    expect(JSON.stringify(s.determination)).not.toMatch(/families = 0/);
    expect(JSON.stringify(s.determination)).not.toMatch(/"value":"not_met"/);
    expect((s.recommendation as { value: string }).value).toMatch(
      /Insufficient evidence to support a set-aside/,
    );
    expect((s.recommendation as { value: string }).value).toMatch(
      /couldn't be identified|could not be counted/i,
    );
  });
});

describe('§12 mutation 5 — truncated sample is undetermined', () => {
  it('sample_coverage < 1 with <2 families → undetermined NOT not_met', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'ONLYONE00001',
          family: family('ONLYONE00001', { familyKey: 'ONLYONE00001' }),
          size: 'Small Business',
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'not_met',
          sample_coverage: 0.05,
          capable_depth: 1,
          _meta: { grounded: true, degraded: false },
        }),
      ],
      limitations: ['sample_coverage=0.05 (< 1): raw UEI count is the size of the scored SAMPLE'],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });

    expect(s.capableFamilyCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.determination).toMatchObject({ state: 'value', value: 'undetermined' });
    expect(s.determination.state === 'value' && s.determination.value === 'not_met').toBe(false);
    expect((s.recommendation as { value: string }).value).toMatch(
      /Insufficient evidence to support a set-aside/,
    );
    expect(s.matchingCoverage).toMatchObject({ state: 'value', value: 0.05 });
  });
});

describe('§12 mutation 6 — missing size is not small', () => {
  it('family with unknown businessSize is excluded from RoT count', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'SIZEDUEI0001',
          family: family('SIZEDUEI0001', { familyKey: 'SIZEDUEI0001' }),
          size: 'Small Business',
        }),
        supplier({
          uei: 'NOSIZEUEI002',
          family: family('NOSIZEUEI002', { familyKey: 'NOSIZEUEI002' }),
          size: null, // missing — must NOT count as small
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });
    expect(s.capableFamilyCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.excluded.some((e) => e.uei === 'NOSIZEUEI002' && /size/i.test(e.reason))).toBe(
      true,
    );
    expect(s.determination.state === 'value' && s.determination.value === 'met').toBe(false);
  });
});

describe('§12 mutation 7 — one family two UEIs counts once', () => {
  it('sibling UEIs under one parent → at most 1 toward RoT', async () => {
    const parent = 'PARENTFAMILY1';
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'SIBUIEI000A1',
          family: family('SIBUIEI000A1', {
            familyKey: parent,
            displayName: 'Parent Co',
            method: 'usaspending_parent_uei',
            confidence: 'high',
          }),
          size: 'Small Business',
          socio: ['8(a)', 'WOSB'],
          tier: 'active_performer',
        }),
        supplier({
          uei: 'SIBUIEI000B2',
          family: family('SIBUIEI000B2', {
            familyKey: parent,
            displayName: 'Parent Co',
            method: 'usaspending_parent_uei',
            confidence: 'high',
          }),
          size: 'Small Business',
          socio: ['8(a)'],
          tier: 'capable',
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1,
          capable_depth: 2,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });
    expect(s.capableFamilyCount).toMatchObject({ state: 'value', value: 1 });
    expect(s.countedFamilies).toHaveLength(1);
    expect(s.excluded.some((e) => /already counted once/i.test(e.reason))).toBe(true);
  });
});

describe('§12 happy path + socio + goaling', () => {
  it('two eligible small capable families → met + socio true_zero/value + goaling context', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'FIRMALPHA001',
          family: family('FIRMALPHA001', {
            familyKey: 'FIRMALPHA001',
            displayName: 'Alpha SB',
          }),
          size: 'Small Business',
          socio: ['8(a)', 'WOSB'],
          tier: 'active_performer',
        }),
        supplier({
          uei: 'FIRMBETA0002',
          family: family('FIRMBETA0002', {
            familyKey: 'FIRMBETA0002',
            displayName: 'Beta SB',
          }),
          size: 'Small Business',
          socio: ['HUBZone'],
          tier: 'capable',
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });

    expect(s.determination).toMatchObject({ state: 'value', value: 'met' });
    expect(s.capableFamilyCount).toMatchObject({ state: 'value', value: 2 });
    expect((s.recommendation as { value: string }).value).toMatch(
      /^Rule of Two supported: 2 distinct parent-deduplicated capable small businesses/,
    );
    expect(s.goalingContext.state).toBe('value');
    expect(JSON.stringify(s.goalingContext)).toMatch(/Department of Defense/);

    const byDes = Object.fromEntries(
      s.socioCounts.map((c) => [c.designation, c.familyCount]),
    );
    expect(byDes['8(a)']).toMatchObject({ state: 'value', value: 1 });
    expect(byDes.HUBZone).toMatchObject({ state: 'value', value: 1 });
    expect(byDes.WOSB).toMatchObject({ state: 'value', value: 1 });
    expect(byDes.SDVOSB.state).toBe('true_zero');
    expect(byDes.EDWOSB.state).toBe('true_zero');
  });

  it('an EMPTY supplier pool (even with coverage=1 and the tool saying not_met) → Not determined with the real reason, never "Not met" or a recorded zero (Ralph, 2026-11-29)', async () => {
    const s11 = emptyS11({
      suppliers: [],
      rawUeiCount: trueZero('no capable suppliers in sample', EV),
      deduplicatedFamilyCount: trueZero('no capable suppliers in sample', EV),
      evaluatedUeiCount: trueZero('no capable suppliers in sample', EV),
      toolLimit: value(50, EV),
      ambiguousParentCount: trueZero('no capable suppliers in sample', EV),
      matchingCoverage: value(1, EV),
      calls: [
        depthCall({
          rule_of_two_determination: 'not_met',
          sample_coverage: 1,
          capable_depth: 0,
          _meta: { grounded: false, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });
    expect(s.capableFamilyCount.state).toBe('unknown');
    expect(s.determination).toMatchObject({ state: 'value', value: 'undetermined' });
    const rec = (s.recommendation as { value: string }).value;
    expect(rec).toMatch(/^No set-aside conclusion: /);
    expect(rec).toMatch(/not evidence that no capable small businesses exist/);
    expect(rec).not.toMatch(/not supported|not met|exhaustive/i);
    expect(JSON.stringify(s.limitations)).not.toMatch(/sample/i);
  });

  it('mutation: unknown size on evaluated sample → capableFamilyCount unknown, NEVER market-level true_zero', async () => {
    const suppliers = Array.from({ length: 5 }, (_, i) =>
      supplier({
        uei: `NOSIZE${String(i).padStart(6, '0')}`,
        family: family(`NOSIZE${String(i).padStart(6, '0')}`, {
          familyKey: `family:NOSIZE${i}`,
          eligible: true,
        }),
        size: null, // size unresolved
        tier: 'capable',
      }),
    );
    const s11 = emptyS11({
      suppliers,
      rawUeiCount: value(50, EV),
      evaluatedUeiCount: value(50, EV),
      toolLimit: value(50, EV),
      deduplicatedFamilyCount: value(5, EV),
      ambiguousParentCount: value(0, EV),
      matchingCoverage: value(1, EV),
      calls: [
        depthCall({
          rule_of_two_determination: 'not_met',
          sample_coverage: 1,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });
    expect(s.capableFamilyCount.state).toBe('unknown');
    expect(s.capableFamilyCount.state).not.toBe('true_zero');
    expect(JSON.stringify(s.capableFamilyCount)).toMatch(/business-size|size/i);
    expect(s.determination).toMatchObject({ state: 'value', value: 'undetermined' });
    expect(JSON.stringify(s.determination)).not.toMatch(/"value":"not_met"/);
    expect((s.recommendation as { value: string }).value).toMatch(
      /Insufficient evidence to support a set-aside/,
    );
    expect((s.recommendation as { value: string }).value).not.toMatch(
      /Rule of Two not supported/,
    );
  });

  it('mutation: truncated 50-of-1366 sample cannot support not_met / market-wide true_zero', async () => {
    const suppliers = Array.from({ length: 32 }, (_, i) =>
      supplier({
        uei: `SAMP${String(i).padStart(8, '0')}`,
        family: family(`SAMP${String(i).padStart(8, '0')}`, {
          familyKey: `family:SAMP${i}`,
          eligible: true,
        }),
        size: null,
        tier: i < 10 ? 'active_performer' : 'capable',
      }),
    ).concat(
      Array.from({ length: 18 }, (_, i) =>
        supplier({
          uei: `AMBG${String(i).padStart(8, '0')}`,
          family: family(`AMBG${String(i).padStart(8, '0')}`, {
            eligible: false,
            method: 'conflicting_parent_uei',
            confidence: 'unresolved',
          }),
          size: null,
        }),
      ),
    );

    const s11 = emptyS11({
      suppliers,
      rawUeiCount: value(1366, EV),
      evaluatedUeiCount: value(50, EV),
      toolLimit: value(50, EV),
      deduplicatedFamilyCount: value(32, EV),
      ambiguousParentCount: value(18, EV),
      matchingCoverage: value(50 / 1366, EV),
      eligiblePopulation: value(1366, EV),
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 50 / 1366,
          capable_depth: 1366,
          _meta: { grounded: true, degraded: false },
        }),
      ],
      limitations: [
        'sample_coverage=0.0366 (< 1): raw UEI count is the size of the scored SAMPLE, not the eligible population',
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });

    expect(s.capableFamilyCount.state).toBe('unknown');
    expect(s.capableFamilyCount.state).not.toBe('true_zero');
    // Tool "met" + parent-dedup <2 on a truncated sample → degraded undetermined (never not_met).
    expect(s.determination.state === 'degraded' || s.determination.state === 'value').toBe(true);
    expect(
      (s.determination.state === 'degraded' || s.determination.state === 'value') &&
        s.determination.value === 'undetermined',
    ).toBe(true);
    expect(s.determination.state === 'value' && s.determination.value === 'not_met').toBe(
      false,
    );
    expect(
      s.determination.state === 'degraded' && s.determination.value === 'not_met',
    ).toBe(false);
    expect((s.recommendation as { value: string }).value).toMatch(
      /Insufficient evidence to support a set-aside/,
    );
    expect((s.recommendation as { value: string }).value).not.toMatch(
      /Rule of Two not supported/,
    );
    expect(JSON.stringify(s)).not.toMatch(/zero capable small businesses/i);
  });

  it('missing socio on counted families → designation count unknown, not 0', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'FIRMALPHA001',
          family: family('FIRMALPHA001', { familyKey: 'FIRMALPHA001' }),
          size: 'Small Business',
          socio: null,
        }),
        supplier({
          uei: 'FIRMBETA0002',
          family: family('FIRMBETA0002', { familyKey: 'FIRMBETA0002' }),
          size: 'Small Business',
          socio: null,
        }),
      ],
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });

    const s = await buildSection12(REQ, '561720', s11, {
      goalingResult: GOALING_OK,
    });
    expect(s.determination).toMatchObject({ state: 'value', value: 'met' });
    for (const row of s.socioCounts) {
      expect(row.familyCount.state).toBe('unknown');
      expect(row.familyCount.state).not.toBe('true_zero');
      expect(row.familyCount.state).not.toBe('value');
    }
  });

  it('truncated sample with established size still remains Insufficient Evidence', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'FIRMALPHA001',
          family: family('FIRMALPHA001', { familyKey: 'FIRMALPHA001', displayName: 'Alpha SB' }),
          size: 'Small (SAM self-certified for NAICS 561720; not an SBA size determination)',
          socio: ['8(a)'],
          tier: 'active_performer',
        }),
        supplier({
          uei: 'FIRMBETA0002',
          family: family('FIRMBETA0002', { familyKey: 'FIRMBETA0002', displayName: 'Beta SB' }),
          size: 'Small (SAM self-certified for NAICS 561720; not an SBA size determination)',
          socio: ['HUBZone'],
          tier: 'capable',
        }),
      ],
      rawUeiCount: value(1366, EV),
      evaluatedUeiCount: value(50, EV),
      eligiblePopulation: value(39848, EV),
      matchingCoverage: value(1366 / 39848, EV),
      deduplicatedFamilyCount: value(32, EV),
      calls: [
        depthCall({
          rule_of_two_determination: 'met',
          sample_coverage: 1366 / 39848,
          matching_uei_count: 1366,
          eligible_population: 39848,
          capable_depth: 2,
          _meta: { grounded: true, degraded: false },
        }),
      ],
    });
    const s = await buildSection12(REQ, '561720', s11, { goalingResult: GOALING_OK });
    expect(s.countedFamilies).toHaveLength(2);
    expect(s.determination).toMatchObject({ state: 'value', value: 'undetermined' });
    // MRR-01: two found proves such firms exist; the open question is the full market, not the evidence.
    expect((s.recommendation as { value: string }).value).toMatch(/^The full market was not measured: /);
    expect((s.assessment as { value: string }).value).toMatch(/^The evidence supports considering a small-business set-aside: 2 /);
    expect(JSON.stringify(s.determination)).not.toMatch(/"value":"met"/);
    expect(JSON.stringify(s.determination)).not.toMatch(/"value":"not_met"/);
  });
});

describe("Ralph's ACC-Orlando report (2026-11-29): an empty pool and a fully scored pool say what is true", () => {
  const notMetTool = depthCall({ rule_of_two_determination: 'not_met', sample_coverage: 1, capable_depth: 0, _meta: { grounded: true, degraded: false } });

  it('empty pool with registered firms: the reason names how many are registered and that none came back', async () => {
    const s = await buildSection12(REQ, '541330', emptyS11({ suppliers: [], eligiblePopulation: value(996, EV), matchingCoverage: value(1, EV), calls: [notMetTool] }), { goalingResult: GOALING_OK });
    expect(s.determination).toMatchObject({ state: 'value', value: 'undetermined' });
    expect((s.recommendation as { value: string }).value).toMatch(/996 small businesses are registered in SAM for this NAICS and area, but none came back to score/);
    expect(s.capableFamilyCount).toMatchObject({ state: 'unknown' });
  });

  it('empty pool with none registered: says the search returned none, still not determined', async () => {
    const s = await buildSection12(REQ, '541330', emptyS11({ suppliers: [], eligiblePopulation: trueZero('none', EV), matchingCoverage: value(1, EV), calls: [notMetTool] }), { goalingResult: GOALING_OK });
    expect(s.determination).toMatchObject({ value: 'undetermined' });
    expect((s.recommendation as { value: string }).value).toMatch(/returned no small businesses registered for this NAICS in this area/);
  });

  it('a fully scored pool (2 of 2) is never called a sample', async () => {
    const suppliers = ['A', 'B'].map((u) => supplier({ uei: `UEI${u}`, family: family(`UEI${u}`), size: 'Small Business', tier: 'capable' }));
    const s = await buildSection12(REQ, '541330', emptyS11({
      suppliers,
      rawUeiCount: value(2, EV), evaluatedUeiCount: value(2, EV), deduplicatedFamilyCount: value(2, EV),
      eligiblePopulation: value(2, EV), scoredSample: value(2, EV), matchingCoverage: value(0.4, EV),
      calls: [depthCall({ rule_of_two_determination: 'met', sample_coverage: 0.4, capable_depth: 5, _meta: { grounded: true, degraded: false } })],
    }), { goalingResult: GOALING_OK });
    const all = JSON.stringify({ rec: s.recommendation, lim: s.limitations });
    expect(all).not.toMatch(/a sample|sample, not the full market|2 of the 2/);
    expect((s.recommendation as { value: string }).value).toMatch(/every registered small business in scope was scored, but the market-depth check reports it reached 40% of the firms matching this NAICS/);
    expect(s.determination).toMatchObject({ value: 'undetermined' });
  });
});

describe('§12 failed / degraded market-depth: the customer report says "couldn\'t assess", in plain words', () => {
  // The report is a customer document: no tool names, raw error strings, internal status words or em dashes.
  const INTERNAL = /assess_market_depth|not_met|undetermined|parent-edge|fabricated|\u2014|ECONNRESET|HTTP 5\d\d/i;
  // The PROSE the report prints (reasons, recommendation, limitations); evidence `source` metadata is provenance.
  const prose = (f: unknown) => {
    const o = f as { reason?: string; value?: unknown } | undefined;
    return [o?.reason, typeof o?.value === 'string' ? o.value : null].filter(Boolean).join(' ');
  };
  const customerText = (s: Awaited<ReturnType<typeof buildSection12>>) =>
    [prose(s.determination), prose(s.recommendation), ...(s.limitations ?? []), prose(s.capableFamilyCount),
      prose((s as { sampleCoverage?: unknown }).sampleCoverage)].join(' | ');

  it('a FAILED check reads "Couldn\'t assess", stays unknown, and leaks no internals (even with a raw error)', async () => {
    const failing = { ...depthCall({}, false), error: 'ECONNRESET upstream HTTP 503' } as ToolCall;
    const s11 = emptyS11({ suppliers: [], calls: [failing], rawUeiCount: unknown('failed', [EV]), deduplicatedFamilyCount: unknown('failed', [EV]) });
    const s = await buildSection12(REQ, '561720', s11, { depthOk: false, goalingResult: GOALING_OK });
    expect(s.determination.state).toBe('unknown');
    expect(JSON.stringify(s.determination)).toMatch(/Not determined\. The small-business market lookup did not complete/);
    expect(customerText(s)).not.toMatch(INTERNAL);
  });

  it('a DEGRADED check reads "Couldn\'t assess", stays unknown, and leaks no internals', async () => {
    const s11 = emptyS11({ suppliers: [], calls: [depthCall({ _meta: { grounded: true, degraded: true } })] });
    const s = await buildSection12(REQ, '561720', s11, { goalingResult: GOALING_OK });
    expect(s.determination.state).toBe('unknown');
    expect(JSON.stringify(s.determination)).toMatch(/Not determined\. The small-business market data was incomplete/);
    expect(customerText(s)).not.toMatch(INTERNAL);
  });
});


describe('§12 "not met" needs complete evidence (MRR audit 2026-11-30, M2)', () => {
  const one = () => supplier({
    uei: 'ONLYONE00001',
    family: family('ONLYONE00001', { displayName: 'Only One LLC', confidence: 'high' }),
    size: 'Small Business', socio: [], tier: 'active_performer',
  });
  // National scope: a state-scoped search never concludes "not met" (MRR-01 scope guard, tested below).
  const NATIONAL = { ...REQ, place_of_performance_state: undefined };
  const run = async (depth: Record<string, unknown>, extra: ReturnType<typeof supplier>[] = [], req = NATIONAL) => {
    const s11 = emptyS11({ suppliers: [one(), ...extra], calls: [depthCall({ sample_coverage: 1, capable_depth: 1, _meta: { grounded: true, degraded: false }, ...depth })] });
    return buildSection12(req, '561720', s11, { goalingResult: GOALING_OK });
  };
  it('the engine says undetermined → §12 never prints not_met', async () => {
    const s = await run({ rule_of_two_determination: 'undetermined' });
    expect(s.determination).toMatchObject({ state: 'value', value: 'undetermined' });
    expect(JSON.stringify(s.recommendation)).toMatch(/market-depth check itself could not determine/);
  });
  it('SBA size exceptions or incomplete size coverage → undetermined', async () => {
    const s = await run({ rule_of_two_determination: 'not_met', size_status_coverage: 0.4, small_status_exception: 3000 });
    expect(s.determination).toMatchObject({ value: 'undetermined' });
    expect(JSON.stringify(s.recommendation)).toMatch(/SBA size exception or was not established/);
  });
  it('a firm dropped for an unresolved parent → undetermined', async () => {
    const unresolved = supplier({
      uei: 'UNRESOLVED01',
      family: family('UNRESOLVED01', { eligible: false, reason: 'parent company could not be resolved' }),
      size: 'Small Business', socio: [], tier: 'capable',
    });
    const s = await run({ rule_of_two_determination: 'not_met', size_status_coverage: 1, small_status_exception: 0 }, [unresolved]);
    expect(s.determination).toMatchObject({ value: 'undetermined' });
    expect(JSON.stringify(s.recommendation)).toMatch(/1 firm could not be assessed/);
  });
  it('complete evidence with fewer than two still reads not_met (the guard is not a blanket undetermined)', async () => {
    const s = await run({ rule_of_two_determination: 'not_met', size_status_coverage: 1, small_status_exception: 0 });
    expect(s.determination).toMatchObject({ state: 'value', value: 'not_met' });
  });

  describe('MRR-01: set-aside ASSESSMENT, scope guard, and the two template questions', () => {
    const complete = { rule_of_two_determination: 'not_met', size_status_coverage: 1, small_status_exception: 0 };

    it('state-scoped + zero/one capable → "not established on this evidence" with the scope in the SAME sentence, never not met', async () => {
      const s = await run(complete, [], REQ); // REQ is FL-scoped
      expect(s.determination).toMatchObject({ state: 'value', value: 'undetermined' });
      const rec = (s.recommendation as { value: string }).value;
      expect(rec).toMatch(/^A small-business set-aside is not established on this evidence: only 1 capable small-business parent company was found among the small businesses registered in FL \(scope: [^)]+\), and the competitive market for NAICS 561720 is not limited to that state/);
      expect(JSON.stringify(s)).not.toMatch(/\bnot met\b|not supported/i);
      const a = (s.assessment as { value: string }).value;
      expect(a).toBe(rec); // the scope sentence once, not repeated
      expect(a).not.toMatch(/does not support/);
    });

    it('national scope + exhaustive + fewer than two → may conclude the set-aside is not supported', async () => {
      const s = await run(complete);
      expect((s.assessment as { value: string }).value).toMatch(/^The market research does not support a small-business set-aside: /);
    });

    it('answers both template questions; Unknown is allowed, silence is not', async () => {
      const s = await run(complete);
      expect(s.segmentation.state).toBe('unknown');
      expect(JSON.stringify(s.segmentation)).toMatch(/segmented .* The preparer should assess it/);
      expect(s.dfars226.state).toBe('unknown');
      expect(JSON.stringify(s.dfars226)).toMatch(/DFARS Part 226 .* The preparer should assess it/);
    });

    it('an unknown determination stays unknown in the assessment (never an inferred value)', async () => {
      const s11 = emptyS11({ suppliers: [], calls: [{ ...depthCall({}), ok: false, error: 'boom' }] });
      const s = await buildSection12(NATIONAL, '561720', s11, { goalingResult: GOALING_OK });
      expect(s.assessment.state).not.toBe('value');
    });
  });
});

describe('MRR-01: assessSetAside', () => {
  const ev = EV;
  const socio = (d: string, n: number) => ({ designation: d, familyCount: n ? { state: 'value' as const, value: n, evidence: ev } : { state: 'true_zero' as const, value: 0, label: 'none', evidence: ev } });
  const base = {
    recommendation: { state: 'value' as const, value: 'x', evidence: ev },
    scopeLabel: 'Florida small-business capacity for NAICS 561720', stateScoped: false, naicsMissing: false, evidence: ev,
  };
  it('met names the socioeconomic type held by ≥2 capable parents, and only that type', async () => {
    const { assessSetAside } = await import('./section-12-rule-of-two');
    const a = assessSetAside({ ...base, determination: { state: 'value', value: 'met', evidence: ev }, n: 3,
      socioCounts: [socio('SDVOSB', 2), socio('8(a)', 1), socio('WOSB', 0)] as never });
    expect(a.state).toBe('value');
    const t = (a as { value: string }).value;
    expect(t).toMatch(/^The market research supports a small-business set-aside: 3 capable/);
    expect(t).toMatch(/SDVOSB \(2 capable parent companies listed in SAM as SDVOSB; SBA certification not confirmed here\)/);
    expect(t).not.toMatch(/8\(a\) \(/);
  });
  it('two found on a sample supports CONSIDERING a set-aside (existence is proven by finding them)', async () => {
    const { assessSetAside } = await import('./section-12-rule-of-two');
    const a = assessSetAside({ ...base, determination: { state: 'value', value: 'undetermined', evidence: ev }, n: 2, socioCounts: [] });
    expect((a as { value: string }).value).toMatch(/^The evidence supports considering a small-business set-aside: 2 .* full market was not measured/);
  });
  it('an UNKNOWN designation count is never read as "fewer than two" (Reviewer A, #2870)', async () => {
    const { assessSetAside } = await import('./section-12-rule-of-two');
    const a = assessSetAside({ ...base, determination: { state: 'value', value: 'met', evidence: ev }, n: 3,
      socioCounts: [socio('SDVOSB', 2), { designation: 'HUBZone', familyCount: { state: 'unknown', reason: 'not established' } }, socio('WOSB', 1)] as never });
    const t = (a as { value: string }).value;
    expect(t).toMatch(/Whether a HUBZone set-aside is supported could not be established/);
    expect(t).toMatch(/Fewer than two capable parent companies hold WOSB\./);
    expect(t).not.toMatch(/fewer than two[^.]*HUBZone/i);
    expect(t).toMatch(/subject to the contracting officer's determination of responsibility and fair market price/);
  });
  it('the "supports considering" sentence names the scope when the search was state-scoped (Reviewer B, #2870)', async () => {
    const { assessSetAside } = await import('./section-12-rule-of-two');
    const a = assessSetAside({ ...base, stateScoped: true, determination: { state: 'value', value: 'undetermined', evidence: ev }, n: 2, socioCounts: [] });
    expect((a as { value: string }).value).toMatch(/found among the firms evaluated \(scope: Florida small-business capacity for NAICS 561720\), which shows/);
  });
  it('never says "does not support" when state-scoped, even if handed not_met', async () => {
    const { assessSetAside } = await import('./section-12-rule-of-two');
    const a = assessSetAside({ ...base, stateScoped: true, determination: { state: 'value', value: 'not_met', evidence: ev }, n: 0, socioCounts: [] });
    expect((a as { value: string }).value).toMatch(/not established on this evidence \(scope: Florida/);
    expect((a as { value: string }).value).not.toMatch(/does not support/);
  });
});

describe('§12 socio counts read §11\'s QUALIFIED labels (MRR audit 2026-11-30, M1)', () => {
  it('"8(a) (SBA-certified, …)" and "WOSB (listed in SAM; …)" count; the old exact match printed 0 for both', async () => {
    const s11 = emptyS11({
      suppliers: [
        supplier({
          uei: 'SOCIOA000001',
          family: family('SOCIOA000001', { familyKey: 'SOCIOA000001', displayName: 'Alpha Mechanical', method: 'self', confidence: 'high' }),
          size: 'Small Business',
          socio: ['8(a) (SBA-certified, record valid through 2027-04-01)'],
          tier: 'active_performer',
        }),
        supplier({
          uei: 'SOCIOB000001',
          family: family('SOCIOB000001', { familyKey: 'SOCIOB000001', displayName: 'Bravo Services', method: 'self', confidence: 'high' }),
          size: 'Small Business',
          socio: ['WOSB (listed in SAM; SBA certification not confirmed here)'],
          tier: 'capable',
        }),
      ],
      calls: [depthCall({ rule_of_two_determination: 'met', sample_coverage: 1, capable_depth: 2, _meta: { grounded: true, degraded: false } })],
    });
    const s = await buildSection12(REQ, '561720', s11, { goalingResult: GOALING_OK });
    const by = Object.fromEntries(s.socioCounts.map((c) => [c.designation, c.familyCount]));
    expect(by['8(a)']).toMatchObject({ state: 'value', value: 1 });
    expect(by['WOSB']).toMatchObject({ state: 'value', value: 1 });
    // exact program match: a WOSB family is not an EDWOSB family; HUBZone is a measured zero here
    expect(by['EDWOSB']).toMatchObject({ state: 'true_zero' });
    expect(by['HUBZone']).toMatchObject({ state: 'true_zero' });
  });
});

describe('socioPrograms', () => {
  it('parses program names from qualified and bare labels, exact match only', async () => {
    const { socioPrograms } = await import('./section-11-suppliers');
    expect(socioPrograms(['8(a) (SBA-certified, record valid through 2027-04-01)', 'HUBZone (listed in SAM; SBA certification not confirmed here)', 'WOSB'])).toEqual(['8(a)', 'HUBZone', 'WOSB']);
    expect(socioPrograms(['EDWOSB (listed in SAM; …)'])).toEqual(['EDWOSB']);
    expect(socioPrograms(['Unrelated (thing)', ''])).toEqual([]);
    expect(socioPrograms(undefined)).toEqual([]);
  });
});

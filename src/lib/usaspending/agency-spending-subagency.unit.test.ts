/**
 * Issue #3180: get_agency_spending_detail for recognized sub-agencies (e.g. U.S. Coast Guard).
 *
 * Regression: get_agency_spending_detail(agency="U.S. Coast Guard") resolved requested_identity
 * to USCG under Department of Homeland Security, then immediately returned grounded=false,
 * spending.scope=NOT_ESTABLISHED with no total and no set-aside breakdown — even though
 * USASpending reports U.S. Coast Guard as an awarding sub-agency (tier:'subtier') under DHS.
 *
 * Contract:
 *   1. Recognized sub-agency present in parent's USASpending awarding_subagency list (USCG):
 *      returns USCG's own subtier-scoped obligations, set-aside breakdown, and recipient SB share,
 *      labeled with scope_tier='subtier' and parent_agency='Department of Homeland Security'.
 *      Never borrows DHS's full department total.
 *   2. Recognized component NOT reported as a separate USASpending awarding sub-agency (VHA under VA):
 *      never borrows VA's self-named row ($90B) and never falls back to an unexplained empty state;
 *      returns sub_agency_structure='sub_agency_not_supported' with an explicit note offering the parent.
 *   3. Transient USASpending error while checking parent sub-agencies:
 *      returns degraded=true, sub_agency_structure='unavailable', never $0 or 'not supported'.
 *   4. NAVSEA SYSCOM lock stays PARENT_SERVICE (Department of the Navy), total_obligated=null.
 *   5. usaSpendingAwardingAgencyFilter maps Coast Guard / USCG to tier:'subtier' while keeping
 *      isDodAgency('U.S. Coast Guard') === false (USCG is DHS, not DoD).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { matchAwardingSubAgency } from './agency-spending-detail';
import { usaSpendingAwardingAgencyFilter } from './awarding-agency-filter';
import { isDodAgency } from './freshness';
import { lagNoteFor } from '@/lib/mcp/lag-note';
import { mcpFlags } from '@/lib/mcp/flags';

vi.mock('@/lib/utils/agency-list-builder', () => ({
  fetchAllUSASpendingAgencies: vi.fn(async () => [
    { name: 'Department of Homeland Security', toptierCode: '070', abbreviation: 'DHS' },
    { name: 'Department of Veterans Affairs', toptierCode: '036', abbreviation: 'VA' },
    { name: 'Department of Defense', toptierCode: '097', abbreviation: 'DOD' },
  ]),
}));

vi.mock('@/lib/agency-hierarchy/unified-search', () => ({
  getAgency: vi.fn(async () => null),
}));
vi.mock('@/lib/strategic-intel/sourced-pain-points', async (orig) => {
  const actual = await orig<typeof import('@/lib/strategic-intel/sourced-pain-points')>();
  return {
    ...actual,
    getAgencySourcedIntelligence: vi.fn(async (agency: string) => ({
      agency,
      canonicalAgency: agency,
      sourced: [],
      legacy: [],
      painPoints: [],
      priorities: [],
      meta: {
        sourcedCount: 0,
        legacyCount: 0,
        legacyPriorityCount: 0,
        provenanceAvailable: false,
        priorityBasis: 'static_file',
        sourcedReadFailed: false,
      },
    })),
  };
});
vi.mock('@/lib/strategic-intel/legislative-evidence', () => ({
  getLegislativeEvidenceForAgency: vi.fn(async () => ({
    status: 'not_held',
    requested: '',
    linked_agency: null,
    grain: null,
    vehicles: [],
    other_measures: [],
    coverage: null,
    not_established: [],
    host_rules: [],
  })),
}));
vi.mock('@/lib/budget-intel/read', () => ({ readIncreasingPrograms: vi.fn(async () => null) }));

const DHS_TOTAL = 65_000_000_000;
const USCG_TOTAL = 13_000_000_000;
const USCG_RECIPIENT_SB = 2_600_000_000;
const USCG_SBA = 1_300_000_000;
const USCG_8A = 520_000_000;
const USCG_SDVOSB = 390_000_000;
const USCG_WOSB = 260_000_000;
const USCG_HZ = 130_000_000;

const VA_TOTAL = 90_000_000_000;
const NAVY_TOTAL = 176_560_000_000;

interface MockReq {
  category: string;
  filters: {
    agencies?: Array<{ type: string; tier: string; name: string }>;
    set_aside_type_codes?: string[];
    recipient_type_names?: string[];
  };
}

function stubUsaspending(opts: { failDhsSubagency?: boolean; failUscgTotal?: boolean } = {}) {
  const calls: MockReq[] = [];
  const fn = vi.fn(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as MockReq;
    calls.push(body);
    const ag = body.filters.agencies?.[0];

    if (body.category === 'awarding_subagency' && ag?.tier === 'toptier') {
      if (ag.name === 'Department of Homeland Security') {
        if (opts.failDhsSubagency) return new Response('upstream 503', { status: 503 });
        return new Response(
          JSON.stringify({
            results: [
              { name: 'U.S. Customs and Border Protection', amount: 39_000_000_000 },
              { name: 'U.S. Coast Guard', amount: USCG_TOTAL },
              { name: 'Federal Emergency Management Agency', amount: 8_000_000_000 },
            ],
          }),
          { status: 200 },
        );
      }
      if (ag.name === 'Department of Veterans Affairs') {
        // VA files all awards under one self-named sub-agency; VHA is not a separate subtier.
        return new Response(
          JSON.stringify({ results: [{ name: 'Department of Veterans Affairs', amount: VA_TOTAL }] }),
          { status: 200 },
        );
      }
      if (ag.name === 'Department of Defense') {
        // DoD has many real subtiers (DLA, Navy, Army, AF), none of which is combatant command USINDOPACOM.
        return new Response(
          JSON.stringify({
            results: [
              { name: 'Department of the Navy', amount: NAVY_TOTAL },
              { name: 'Department of the Army', amount: 150_000_000_000 },
              { name: 'Department of the Air Force', amount: 110_000_000_000 },
              { name: 'Defense Logistics Agency', amount: 45_000_000_000 },
            ],
          }),
          { status: 200 },
        );
      }
    }

    if (body.category === 'awarding_agency' && ag?.tier === 'subtier' && ag.name === 'U.S. Coast Guard') {
      if (body.filters.recipient_type_names?.includes('small_business')) {
        return new Response(JSON.stringify({ results: [{ name: 'Department of Homeland Security', amount: USCG_RECIPIENT_SB }] }), { status: 200 });
      }
      const codes = body.filters.set_aside_type_codes;
      if (!codes) {
        if (opts.failUscgTotal) return new Response('upstream 503', { status: 503 });
        return new Response(JSON.stringify({ results: [{ name: 'Department of Homeland Security', amount: USCG_TOTAL }] }), { status: 200 });
      }
      const byCode: Record<string, number> = {
        SBA: USCG_SBA,
        '8A': USCG_8A,
        SDVOSBC: USCG_SDVOSB,
        WOSB: USCG_WOSB,
        HZC: USCG_HZ,
      };
      const amount = byCode[codes[0]] ?? 0;
      return new Response(JSON.stringify({ results: [{ name: 'Department of Homeland Security', amount }] }), { status: 200 });
    }

    if (body.category === 'awarding_agency' && ag?.tier === 'toptier' && ag.name === 'Department of Homeland Security') {
      return new Response(JSON.stringify({ results: [{ name: 'Department of Homeland Security', amount: DHS_TOTAL }] }), { status: 200 });
    }

    if (body.category === 'awarding_agency' && ag?.tier === 'subtier' && ag.name === 'Department of the Navy') {
      const amount = body.filters.set_aside_type_codes || body.filters.recipient_type_names ? 20_000_000_000 : NAVY_TOTAL;
      return new Response(JSON.stringify({ results: [{ name: 'Department of Defense', amount }] }), { status: 200 });
    }

    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  });
  vi.stubGlobal('fetch', fn);
  return { calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('get_agency_spending_detail — recognized sub-agencies (#3180)', () => {
  it('U.S. Coast Guard returns grounded, USCG-scoped spending (total + set-asides + recipient SB), not DHS toptier or NOT_ESTABLISHED', async () => {
    const { calls } = stubUsaspending();
    const { getAgencySpendingDetailTool } = await import('@/mcp/tools/agency-spending-detail');
    const r = await getAgencySpendingDetailTool({ agency: 'U.S. Coast Guard', fiscal_year: 2025 });

    expect(r._meta.grounded).toBe(true);
    expect(r._meta.degraded).toBe(false);
    expect(r.agency).toBe('U.S. Coast Guard');
    expect(r.toptier_code).toBe('070');
    expect(r.requested_identity).toEqual({
      command: 'USCG',
      service: null,
      parent: 'Department of Homeland Security',
    });
    expect(r.total_obligated).toBe(USCG_TOTAL);
    expect(r.total_obligated).not.toBe(DHS_TOTAL);
    expect(r.spending).toEqual({
      scope: 'REQUESTED',
      scope_name: 'U.S. Coast Guard',
      scope_tier: 'subtier',
      parent_agency: 'Department of Homeland Security',
      total: USCG_TOTAL,
    });
    expect(r.sub_agency_structure).toBe('sub_agency_scoped');
    expect(r.sub_agencies).toEqual([]);
    expect(r.sub_agency_note).toMatch(/sub-agency.*Department of Homeland Security/i);
    expect(r.set_aside_breakdown.length).toBe(5);
    expect(r.set_aside_breakdown.find((b) => b.label === 'Small Business set-aside (SBA/SBP)')?.amount).toBe(USCG_SBA);
    // (1.3B + 0.52B + 0.39B + 0.26B + 0.13B) / 13B = 2.6B / 13B = 20.0%
    expect(r.set_aside_share).toBe(20);
    expect(r.recipient_small_business_amount).toBe(USCG_RECIPIENT_SB);
    expect(r.recipient_small_business_share).toBe(20);

    // Every awarding_agency query must filter by USCG subtier, never DHS toptier.
    const agencyCalls = calls.filter((c) => c.category === 'awarding_agency');
    expect(agencyCalls.length).toBeGreaterThanOrEqual(7);
    for (const c of agencyCalls) {
      expect(c.filters.agencies).toEqual([{ type: 'awarding', tier: 'subtier', name: 'U.S. Coast Guard' }]);
    }
  });

  it('USCG aliases ("United States Coast Guard", "USCG", "Coast Guard") all return USCG-scoped spending', async () => {
    const { getAgencySpendingDetailTool } = await import('@/mcp/tools/agency-spending-detail');
    for (const q of ['United States Coast Guard', 'USCG', 'Coast Guard']) {
      stubUsaspending();
      const r = await getAgencySpendingDetailTool({ agency: q, fiscal_year: 2025 });
      expect(r._meta.grounded, q).toBe(true);
      expect(r.total_obligated, q).toBe(USCG_TOTAL);
      expect(r.spending.scope, q).toBe('REQUESTED');
      expect(r.spending.scope_name, q).toBe('U.S. Coast Guard');
      expect(r.spending.scope_tier, q).toBe('subtier');
    }
  });

  it('recognized component NOT reported as a separate USASpending subtier (VHA under VA) returns explicit sub_agency_not_supported state and never borrows parent dollars', async () => {
    stubUsaspending();
    const { getAgencySpendingDetailTool } = await import('@/mcp/tools/agency-spending-detail');
    const r = await getAgencySpendingDetailTool({ agency: 'Veterans Health Administration', fiscal_year: 2025 });

    expect(r._meta.grounded).toBe(false);
    expect(r._meta.degraded).toBe(false);
    expect(r.agency).toBe('Veterans Health Administration');
    expect(r.toptier_code).toBe('036');
    expect(r.total_obligated).toBeNull();
    expect(r.spending.scope).toBe('NOT_ESTABLISHED');
    expect(r.spending.parent_agency).toBe('Department of Veterans Affairs');
    expect(r.command_spending.status).toBe('NOT_ESTABLISHED');
    expect(r.sub_agency_structure).toBe('sub_agency_not_supported');
    expect(r.sub_agency_note).toMatch(/not reported as a separate awarding sub-agency/i);
    expect(r.sub_agency_note).toMatch(/Department of Veterans Affairs/);
  });

  it('transient USASpending failure while checking parent sub-agencies is degraded/unavailable, never not_supported or $0', async () => {
    stubUsaspending({ failDhsSubagency: true });
    const { getAgencySpendingDetailTool } = await import('@/mcp/tools/agency-spending-detail');
    const r = await getAgencySpendingDetailTool({ agency: 'U.S. Coast Guard', fiscal_year: 2025 });

    expect(r._meta.grounded).toBe(false);
    expect(r._meta.degraded).toBe(true);
    expect(r.total_obligated).toBeNull();
    expect(r.sub_agencies).toBeNull();
    expect(r.sub_agency_structure).toBe('unavailable');
    expect(r.sub_agency_note).toMatch(/unknown, not none/i);
  });

  it('NAVSEA SYSCOM lock stays intact (PARENT_SERVICE under Navy, total_obligated null)', async () => {
    stubUsaspending();
    const { getAgencySpendingDetailTool } = await import('@/mcp/tools/agency-spending-detail');
    const r = await getAgencySpendingDetailTool({ agency: 'NAVSEA', fiscal_year: 2025 });

    expect(r._meta.grounded).toBe(true);
    expect(r.total_obligated).toBeNull();
    expect(r.spending.scope).toBe('PARENT_SERVICE');
    expect(r.spending.scope_name).toBe('Department of the Navy');
    expect(r.spending.total).toBe(NAVY_TOTAL);
    expect(r.command_spending.status).toBe('NOT_ESTABLISHED');
  });

  it('get_sba_goaling_share also works for U.S. Coast Guard using USCG-scoped spending', async () => {
    stubUsaspending();
    const { getSbaGoalingShare } = await import('@/mcp/tools/sba-goaling');
    const r = await getSbaGoalingShare({ agency: 'U.S. Coast Guard', fiscal_year: 2025 });

    expect(r._meta.grounded).toBe(true);
    expect(r.agency).toBe('U.S. Coast Guard');
    expect(r.total_obligated).toBe(USCG_TOTAL);
    expect(r.spending_scope).toBe('REQUESTED');
    expect(r.goals).not.toBeNull();
    expect(r.goals!.find((g) => g.key === 'small_business')?.actual_setaside_pct).toBe(20);
  });

  it('usaSpendingAwardingAgencyFilter maps Coast Guard / USCG to tier:subtier without classifying USCG as DoD', () => {
    for (const q of ['U.S. Coast Guard', 'United States Coast Guard', 'Coast Guard', 'USCG']) {
      expect(usaSpendingAwardingAgencyFilter(q), q).toEqual({
        type: 'awarding',
        tier: 'subtier',
        name: 'U.S. Coast Guard',
      });
    }
    expect(isDodAgency('U.S. Coast Guard')).toBe(false);
    expect(isDodAgency('USCG')).toBe(false);
  });

  it('matchAwardingSubAgency matches exact and identity-equivalent names, rejects parent self-rows and substrings', () => {
    expect(
      matchAwardingSubAgency('Centers for Medicare & Medicaid Services', 'Department of Health and Human Services', [
        { name: 'Centers for Medicare and Medicaid Services', amount: 5_000_000_000 },
        { name: 'National Institutes of Health', amount: 9_000_000_000 },
      ]),
    ).toEqual({ name: 'Centers for Medicare and Medicaid Services', amount: 5_000_000_000 });

    // Never borrow the parent department's own self-named row.
    expect(
      matchAwardingSubAgency('Department of Veterans Affairs', 'Department of Veterans Affairs', [
        { name: 'Department of Veterans Affairs', amount: 90_000_000_000 },
      ]),
    ).toBeNull();

    // Never match substring or unrelated designator.
    expect(
      matchAwardingSubAgency('National Guard Bureau', 'Department of Defense', [
        { name: 'U.S. Coast Guard', amount: 13_000_000_000 },
      ]),
    ).toBeNull();
  });

  it('stage-2 USASpending failure on subtier total returns degraded/unavailable with sub_agencies null (not 0)', async () => {
    stubUsaspending({ failUscgTotal: true });
    const { getAgencySpendingDetailTool } = await import('@/mcp/tools/agency-spending-detail');
    const r = await getAgencySpendingDetailTool({ agency: 'U.S. Coast Guard', fiscal_year: 2025 });

    expect(r._meta.grounded).toBe(false);
    expect(r._meta.degraded).toBe(true);
    expect(r.total_obligated).toBeNull();
    expect(r.sub_agencies).toBeNull();
    expect(r._meta.sub_agency_count).toBeNull();
    expect(r.sub_agency_structure).toBe('unavailable');
    expect(r.sub_agency_note).toMatch(/unknown, not none/i);
  });

  it('combatant command under multi-subtier parent (USINDOPACOM under DoD) returns sub_agency_not_supported and never borrows DoD dollars', async () => {
    stubUsaspending();
    const { getAgencySpendingDetailTool } = await import('@/mcp/tools/agency-spending-detail');
    const r = await getAgencySpendingDetailTool({ agency: 'USINDOPACOM', fiscal_year: 2025 });

    expect(r._meta.grounded).toBe(false);
    expect(r._meta.degraded).toBe(false);
    expect(r.agency).toBe('U.S. Indo-Pacific Command');
    expect(r.toptier_code).toBe('097');
    expect(r.total_obligated).toBeNull();
    expect(r.spending.scope).toBe('NOT_ESTABLISHED');
    expect(r.spending.parent_agency).toBe('Department of Defense');
    expect(r.command_spending.status).toBe('NOT_ESTABLISHED');
    expect(r.sub_agency_structure).toBe('sub_agency_not_supported');
    expect(r.sub_agency_note).toMatch(/not reported as a separate awarding sub-agency/i);
    expect(r.sub_agency_note).toMatch(/Department of Defense/);
  });

  it('getAgencyIntel aligns command_spending and _ai_hint for grounded USCG vs unsupported VHA/USINDOPACOM', async () => {
    const spy = vi.spyOn(mcpFlags, 'aiHint', 'get').mockReturnValue(true);
    try {
      stubUsaspending();
      const { getAgencyIntel } = await import('@/mcp/tools/agency-intel');

      const uscg = await getAgencyIntel({ agency: 'U.S. Coast Guard', fiscal_year: 2025 });
      expect(uscg.spending?.scope).toBe('REQUESTED');
      expect(uscg.spending?.totalObligations).toBe(USCG_TOTAL);
      expect(uscg.command_spending.status).toBe('NOT_APPLICABLE');
      expect(uscg._ai_hint?.summary).not.toMatch(/NOT_ESTABLISHED/);

      const vha = await getAgencyIntel({ agency: 'Veterans Health Administration', fiscal_year: 2025 });
      expect(vha.spending?.scope).toBe('NOT_ESTABLISHED');
      expect(vha.spending?.totalObligations).toBeNull();
      expect(vha.command_spending.status).toBe('NOT_ESTABLISHED');
      expect(vha._ai_hint?.summary).toMatch(/Command-level spending is NOT_ESTABLISHED/);

      const indopacom = await getAgencyIntel({ agency: 'USINDOPACOM', fiscal_year: 2025 });
      expect(indopacom.spending?.scope).toBe('NOT_ESTABLISHED');
      expect(indopacom.spending?.totalObligations).toBeNull();
      expect(indopacom.command_spending.status).toBe('NOT_ESTABLISHED');
      expect(indopacom._ai_hint?.summary).toMatch(/Command-level spending is NOT_ESTABLISHED/);
    } finally {
      spy.mockRestore();
    }
  });

  it('usaSpendingAwardingAgencyFilter uses canonical Forest Service, guards NPS against Naval Postgraduate School, and allows optional U.S. prefix', () => {
    for (const q of ['Forest Service', 'U.S. Forest Service', 'USFS']) {
      expect(usaSpendingAwardingAgencyFilter(q), q).toEqual({
        type: 'awarding',
        tier: 'subtier',
        name: 'Forest Service',
      });
    }
    expect(usaSpendingAwardingAgencyFilter('Naval Postgraduate School (NPS)')).not.toEqual({
      type: 'awarding',
      tier: 'subtier',
      name: 'National Park Service',
    });
    expect(usaSpendingAwardingAgencyFilter('NPS')).toEqual({
      type: 'awarding',
      tier: 'subtier',
      name: 'National Park Service',
    });
    expect(usaSpendingAwardingAgencyFilter('Secret Service')).toEqual({
      type: 'awarding',
      tier: 'subtier',
      name: 'U.S. Secret Service',
    });
    expect(usaSpendingAwardingAgencyFilter('Citizenship and Immigration Services')).toEqual({
      type: 'awarding',
      tier: 'subtier',
      name: 'U.S. Citizenship and Immigration Services',
    });
    expect(usaSpendingAwardingAgencyFilter('Geological Survey')).toEqual({
      type: 'awarding',
      tier: 'subtier',
      name: 'U.S. Geological Survey',
    });
  });

  it('_ai_hint labels sub-agency scope for USCG and explicit unsupported state for VHA, and lagNoteFor keeps USCG civilian', async () => {
    const spy = vi.spyOn(mcpFlags, 'aiHint', 'get').mockReturnValue(true);
    try {
      stubUsaspending();
      const { getAgencySpendingDetailTool } = await import('@/mcp/tools/agency-spending-detail');
      const uscg = await getAgencySpendingDetailTool({ agency: 'U.S. Coast Guard', fiscal_year: 2025 });
      expect(uscg._ai_hint?.summary).toMatch(/U\.S\. Coast Guard.*sub-agency under Department of Homeland Security.*070/i);
      // USCG is DHS (070), not DoD (097): Defense publication lag does not apply.
      expect(lagNoteFor('get_agency_spending_detail', uscg, { agency: 'U.S. Coast Guard', fiscal_year: 2025 })?.applies).toBe(false);

      const vha = await getAgencySpendingDetailTool({ agency: 'Veterans Health Administration', fiscal_year: 2025 });
      expect(vha._ai_hint?.summary).toMatch(/Veterans Health Administration.*not report it as a separate awarding sub-agency/i);
      expect(vha._ai_hint?.summary).toMatch(/Department of Veterans Affairs/);
    } finally {
      spy.mockRestore();
    }
  });
});

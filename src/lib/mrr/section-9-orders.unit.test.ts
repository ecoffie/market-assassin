/**
 * §9 for Ralph's ACC-Orlando report (Agent 4, 2026-11-29):
 * - an order prints WITH its parent contract number (never a bare "0063"; the same short PIID recurs under different
 *   vehicles at one office);
 * - obligated, current award amount and ceiling are all shown, each with its own label (order 0063: current
 *   $61,257,759 vs ceiling $67,538,269);
 * - offers / procurement method / options-to come from the award's own USAspending record for the largest rows,
 *   orders falling back to the parent vehicle, labelled; a failed read keeps "not in the data", never zero.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildSection9, officeContractNumber, SECTION9_COMPETITION_ROWS } from './section-9-history';
import { normalizeRequirement } from './normalizer';
import type { OfficeAwardRow } from './office-awards';
import type { AwardCompetitionFields } from '@/lib/opportunities/competition-facts';

vi.mock('./mindy-client', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    callTool: vi.fn(async (tool: string, args: Record<string, unknown>) => ({
      tool, args, ok: true, evidence: { source: `Mindy MCP ${tool}`, retrievedAt: new Date().toISOString(), query: args },
      result: { incumbent: null, _meta: { grounded: false, degraded: false } },
    })),
  };
});

const ORLANDO = normalizeRequirement({
  title: 'Engineering support for ACC-Orlando',
  agency: 'Department of the Army',
  office: 'W900KK ACC-ORLANDO',
  naics: '541330',
  keyword: 'engineering support',
  description: 'Engineering support.',
}).normalized;

function row(over: Partial<OfficeAwardRow>): OfficeAwardRow {
  return {
    piid: '0063', parentPiid: 'W900KK19D0001', recipientName: 'Leidos', recipientUei: 'U1', obligatedNet: 58_000_000,
    currentValue: 61_257_759, ceiling: 67_538_269, description: 'Training systems engineering', startDate: '2020-01-01', endDate: '2026-09-30',
    awardingAgency: 'Department of Defense', awardingSubAgency: 'Department of the Army', awardingOffice: 'W6QK ACC-ORLANDO',
    awardingOfficeCode: 'W900KK', naicsCode: '541330', pscCode: 'R425', popState: 'FL', popCity: 'ORLANDO', awardType: 'COST PLUS FIXED FEE',
    awardId: 'CONT_AWD_0063_9700_W900KK19D0001_9700', asOf: '2026-11-01', ...over,
  };
}
const office = (rows: OfficeAwardRow[]) => async () => ({ ok: true, asOf: '2026-11-01', retrievedAt: '2026-11-29T00:00:00Z', query: {}, rows });

describe('§9 office history: orders, amounts, competition', () => {
  beforeEach(() => vi.clearAllMocks());

  it('an order prints with its parent contract number; the same short PIID under two vehicles stays two rows', async () => {
    expect(officeContractNumber({ piid: '0003', parentPiid: 'W900KK18D0042' })).toBe('0003 (order under W900KK18D0042)');
    expect(officeContractNumber({ piid: 'W900KK21C0007', parentPiid: '' })).toBe('W900KK21C0007');
    const s = await buildSection9(ORLANDO, '541330', {
      officeAwardLookup: office([
        row({ piid: '0003', parentPiid: 'W900KK18D0042', recipientName: 'Cole Engineering', awardId: 'CONT_AWD_0003_9700_W900KK18D0042_9700' }),
        row({ piid: '0003', parentPiid: 'W900KK16D0099', recipientName: 'Lockheed Martin', awardId: 'CONT_AWD_0003_9700_W900KK16D0099_9700' }),
      ]),
      competitionLookup: async () => null,
    });
    const nums = s.awards.map((a) => (a.contractNumber as { value: string }).value);
    expect(nums).toEqual(['0003 (order under W900KK18D0042)', '0003 (order under W900KK16D0099)']);
    expect(nums.some((n) => /^0003$/.test(n))).toBe(false);
  });

  it('obligated is the figure and current award amount + ceiling are shown under it, each labelled (order 0063)', async () => {
    const s = await buildSection9(ORLANDO, '541330', { officeAwardLookup: office([row({})]), competitionLookup: async () => null });
    const a = s.awards[0]!;
    expect(a.amount).toMatchObject({ state: 'value', value: { value: 58_000_000, label: 'obligated' } });
    expect(a.otherAmounts).toEqual([
      { value: 61_257_759, label: 'current award amount (base and exercised options)' },
      { value: 67_538_269, label: 'ceiling (base and all options)' },
    ]);
  });

  it('offers, procurement method and options come from the award record; an order without them reads its parent vehicle, labelled', async () => {
    const records: Record<string, AwardCompetitionFields> = {
      // The order's own record: competed, no offer count, options remain.
      CONT_AWD_0063_9700_W900KK19D0001_9700: { extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION', number_of_offers_received: null, period_current_end: '2026-09-30', period_potential_end: '2028-09-30' } as unknown as AwardCompetitionFields,
      // The vehicle: 5 offers, small-business set-aside.
      CONT_IDV_W900KK19D0001_9700: { extent_competed: 'D', extent_competed_description: 'FULL AND OPEN COMPETITION AFTER EXCLUSION OF SOURCES', number_of_offers_received: '5', type_set_aside_description: 'SMALL BUSINESS SET ASIDE - TOTAL' } as unknown as AwardCompetitionFields,
    };
    const lookup = vi.fn(async (id: string) => records[id] ?? null);
    const s = await buildSection9(ORLANDO, '541330', { officeAwardLookup: office([row({})]), competitionLookup: lookup });
    const a = s.awards[0]!;
    expect(lookup.mock.calls.map((c) => c[0])).toEqual(['CONT_AWD_0063_9700_W900KK19D0001_9700', 'CONT_IDV_W900KK19D0001_9700']);
    expect(a.offerors).toMatchObject({ state: 'value', value: 5 });
    expect(a.offerorsSource).toBe('parent_vehicle');
    expect((a.procurementMethod as { value: string }).value).toMatch(/^Full and open competition; set-aside: .+ \(from the parent vehicle\)$/);
    expect((a.periodOfPerformance as { value: string }).value).toMatch(/\(options to 2028-09-30\)$/);
    expect(s.calls.some((c) => c.tool === 'usaspending.award_competition' && c.ok)).toBe(true);
  });

  it('a record that cannot be read keeps the row honest: offers stay unknown, never zero; only the largest rows are read', async () => {
    const many = Array.from({ length: SECTION9_COMPETITION_ROWS + 3 }, (_, i) => row({ piid: `00${i}`, awardId: `CONT_AWD_00${i}_9700_W900KK19D0001_9700` }));
    const lookup = vi.fn(async () => null);
    const s = await buildSection9(ORLANDO, '541330', { officeAwardLookup: office(many), competitionLookup: lookup });
    expect(s.awards.every((a) => a.offerors.state === 'unknown')).toBe(true);
    // Own records for the top rows, plus their one shared parent; never the rows past the cap.
    const asked = new Set(lookup.mock.calls.map((c) => c[0] as string));
    expect([...asked].filter((id) => id.startsWith('CONT_AWD_'))).toHaveLength(SECTION9_COMPETITION_ROWS);
  });
});

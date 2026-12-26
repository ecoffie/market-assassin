import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchContractsForProfile, rankWeeklyContracts, type WeeklyContract } from './weekly-contracts';

afterEach(() => {
  vi.restoreAllMocks();
});

// Fixture expirations are judged against this instant: 2026-12-01 is still
// current and 2015-12-31 is already past. rankWeeklyContracts defaults `now`
// to new Date(), so a wall clock past 2026-12-01 dropped IN-MARKET.
const NOW = new Date('2026-11-15T12:00:00.000Z');

function contract(partial: Partial<WeeklyContract> & Pick<WeeklyContract, 'contractNumber' | 'naicsCode'>): WeeklyContract {
  return {
    contractName: partial.contractName || `Award ${partial.contractNumber}`,
    agency: partial.agency || 'Department of Defense',
    incumbent: partial.incumbent || 'Incumbent',
    value: partial.value ?? 1_000_000,
    expirationDate: partial.expirationDate || '2026-12-01',
    daysUntilExpiration: partial.daysUntilExpiration ?? 80,
    setAside: 'Full & Open',
    description: partial.description || '',
    numberOfBids: partial.numberOfBids,
    ...partial,
  };
}

describe('rankWeeklyContracts — filter to saved market before the limit', () => {
  const savedNaics = ['541512'];

  it('drops off-industry keyword hits even when they score on value', () => {
    const ranked = rankWeeklyContracts(
      [
        contract({
          contractNumber: 'OFF-MARKET',
          naicsCode: '236220',
          contractName: 'Identity badge printers for a courthouse',
          value: 90_000_000,
          description: 'identity',
        }),
        contract({
          contractNumber: 'IN-MARKET',
          naicsCode: '541512',
          contractName: 'Identity and access management support',
          value: 2_000_000,
          expirationDate: '2026-12-01',
        }),
        contract({
          contractNumber: 'EXPIRED-WHALE',
          naicsCode: '541512',
          contractName: 'Old identity system',
          value: 900_000_000,
          expirationDate: '2015-12-31',
        }),
      ],
      {
        savedNaics,
        pscCodes: [],
        keywords: ['Identity'],
        agencies: [],
      },
      undefined,
      NOW,
    );
    expect(ranked.map((row) => row.contractNumber)).toEqual(['IN-MARKET']);
    expect(ranked[0].matchFactors).toContain('NAICS');
    expect(ranked[0].matchFactors).toContain('Keyword:Identity');
  });
});

describe('fetchContractsForProfile — USASpending NAICS expansion', () => {
  it('expands 3-digit NAICS and skips USASpending requests for unresolvable NAICS prefixes', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      posted.push(body.filters);
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    });

    await fetchContractsForProfile({
      savedNaics: ['238'],
      expandedNaics: ['238', '999'],
      pscCodes: [],
      keywords: [],
      agencies: [],
    });
    expect(posted).toHaveLength(1);
    expect(posted[0].naics_codes).toEqual({ require: ['2381', '2382', '2383', '2389'] });
  });
});

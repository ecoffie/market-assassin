/**
 * Regression test for #3181: `limit` on `assess_market_depth` (and `/api/gov-buyer/market-research`)
 * is the display list cap ("max businesses to return in the list"), NOT the evaluation sample cap.
 *
 * Previously, `assessMarketDepth({ naics: '541512', limit: 5 })` forwarded `limit: 5` straight to
 * `runMarketResearch`, shrinking `POOL_TARGET` to 5 (4 top-value performers + 1 registrant). When
 * the top 4 performers were other-than-small for 541512, `capable_depth` dropped to 0,
 * `sample_size` dropped to 5, family-resolution coverage dropped to 5/1,158 (0.4%), and
 * `rule_of_two_determination` flipped to `'undetermined'` — even though dozens of capable small
 * performers existed in the market.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const ELIGIBLE_POPULATION = 1_158;
const TOTAL_ENTITIES = 60;
const LARGE_PERFORMER_COUNT = 4;
const SMALL_PERFORMER_COUNT = 26;

interface MockEntity {
  uei: string;
  legal_business_name: string;
  cage_code: string;
  physical_state: string;
  physical_city: string;
  sam_url: string;
  points_of_contact: { name: string; type: string }[];
  certifications: string[];
  certification_records: null;
  primary_naics: string;
  naics_codes: string[];
  naics_small_business: Record<string, string>;
  small_business_naics: string[];
  naics_sb_source: string;
  registration_status: string;
  registration_expiry: string;
}

function makeFixtureEntities(): {
  entities: MockEntity[];
  recompetes: Array<{ incumbent_uei: string; potential_total_value: number }>;
  performerUeis: Set<string>;
} {
  const entities: MockEntity[] = [];
  const recompetes: Array<{ incumbent_uei: string; potential_total_value: number }> = [];
  const performerUeis = new Set<string>();

  for (let i = 0; i < TOTAL_ENTITIES; i++) {
    const num = String(i + 1).padStart(4, '0');
    const uei = `TEST5415${num}`;
    const isLargeTopPerformer = i < LARGE_PERFORMER_COUNT;
    const isSmallPerformer = i >= LARGE_PERFORMER_COUNT && i < LARGE_PERFORMER_COUNT + SMALL_PERFORMER_COUNT;
    const size = isLargeTopPerformer ? 'N' : 'Y';

    entities.push({
      uei,
      legal_business_name: isLargeTopPerformer
        ? `Large Prime ${num} Corp`
        : isSmallPerformer
          ? `Capable Small ${num} LLC`
          : `Registrant ${num} LLC`,
      cage_code: `C${num}`,
      physical_state: 'VA',
      physical_city: 'Reston',
      sam_url: `https://sam.gov/entity/${uei}`,
      points_of_contact: [{ name: `POC ${num}`, type: 'governmentBusinessPOC' }],
      certifications: size === 'Y' ? ['Small Business'] : [],
      certification_records: null,
      primary_naics: '541512',
      naics_codes: ['541512'],
      naics_small_business: { '541512': size },
      small_business_naics: size === 'Y' ? ['541512'] : [],
      naics_sb_source: 'sam_bulk',
      registration_status: 'Active',
      registration_expiry: '2028-01-01',
    });

    if (isLargeTopPerformer || isSmallPerformer) {
      performerUeis.add(uei);
      // Top 4 performers have the highest contract value (so performer seeding picks them first),
      // reproducing the live 541512 probe where 4 of the first 5 firms were other-than-small.
      recompetes.push({
        incumbent_uei: uei,
        potential_total_value: (TOTAL_ENTITIES - i) * 1_000_000,
      });
    }
  }

  return { entities, recompetes, performerUeis };
}

const fixture = makeFixtureEntities();
const kvStore = new Map<string, unknown>();

vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (key: string) => kvStore.get(key) ?? null),
    set: vi.fn(async (key: string, val: unknown) => {
      kvStore.set(key, val);
    }),
  },
}));

vi.mock('@/lib/bigquery/cache', () => ({
  queryCached: vi.fn(async ({ params }: { params: { ueis: string[] } }) => {
    return (params.ueis || [])
      .filter((uei) => fixture.performerUeis.has(uei))
      .map((uei) => ({
        recipient_uei: uei,
        total_obligated: 5_000_000,
        award_count: 8,
        distinct_agency_count: 3,
        last_action_date: '2026-10-15',
        won_target_naics: true,
      }));
  }),
  bqDegraded: vi.fn(() => false),
  bqDegradedReason: vi.fn(() => null),
}));

vi.mock('@/lib/gov-buyer/auth', () => ({
  requireGovBuyer: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      if (table === 'recompete_opportunities') {
        const state = { from: 0, to: 999 };
        const q = {
          select: () => q,
          eq: () => q,
          not: () => q,
          order: () => q,
          range: (from: number, to: number) => {
            state.from = from;
            state.to = to;
            return Promise.resolve({
              data: fixture.recompetes.slice(state.from, state.to + 1),
              error: null,
            });
          },
        };
        return q;
      }

      if (table === 'sam_entities') {
        const state: {
          head: boolean;
          selectCols: string;
          inUeis: string[] | null;
          sizeFilter: string | null;
          rangeFrom: number | null;
          rangeTo: number | null;
          orderCol: string | null;
        } = {
          head: false,
          selectCols: '',
          inUeis: null,
          sizeFilter: null,
          rangeFrom: null,
          rangeTo: null,
          orderCol: null,
        };

        const resolve = () => {
          if (state.selectCols === 'synced_at') {
            return { data: { synced_at: '2026-12-10T00:00:00Z' }, error: null };
          }
          if (state.head) {
            if (state.inUeis) {
              const set = new Set(state.inUeis);
              const count = fixture.entities.filter((e) => set.has(e.uei)).length;
              return { count, error: null };
            }
            if (state.sizeFilter === 'Y') return { count: ELIGIBLE_POPULATION - LARGE_PERFORMER_COUNT, error: null };
            if (state.sizeFilter === 'N') return { count: LARGE_PERFORMER_COUNT, error: null };
            if (state.sizeFilter === 'E') return { count: 0, error: null };
            return { count: ELIGIBLE_POPULATION, error: null };
          }
          let rows = fixture.entities.slice();
          if (state.inUeis) {
            const set = new Set(state.inUeis);
            rows = rows.filter((e) => set.has(e.uei));
          }
          if (state.orderCol === 'uei') {
            rows.sort((a, b) => a.uei.localeCompare(b.uei));
          }
          if (state.rangeFrom !== null && state.rangeTo !== null) {
            rows = rows.slice(state.rangeFrom, state.rangeTo + 1);
          }
          return { data: rows, error: null };
        };

        const q: Record<string, unknown> = {
          select: (cols: string, opts?: { head?: boolean }) => {
            state.selectCols = cols;
            state.head = Boolean(opts?.head);
            return q;
          },
          contains: (col: string, val: unknown) => {
            if (col === 'naics_small_business' && val && typeof val === 'object') {
              state.sizeFilter = Object.values(val as Record<string, string>)[0] ?? null;
            }
            return q;
          },
          eq: () => q,
          or: () => q,
          filter: () => q,
          in: (_col: string, vals: string[]) => {
            state.inUeis = vals;
            return q;
          },
          order: (col: string) => {
            state.orderCol = col;
            return q;
          },
          limit: () => q,
          range: (from: number, to: number) => {
            state.rangeFrom = from;
            state.rangeTo = to;
            return q;
          },
          maybeSingle: () => Promise.resolve(resolve()),
          then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
            Promise.resolve(resolve()).then(onFulfilled, onRejected),
        };
        return q;
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import { assessMarketDepth } from './market-depth';
import { GET } from '@/app/api/gov-buyer/market-research/route';

describe('assess_market_depth decouples evaluation sample from display limit (#3181)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T18:50:00Z'));
    kvStore.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('limit=5 vs limit=50 evaluates the same full sample and preserves Rule of Two determination', async () => {
    const smallLimit = await assessMarketDepth({ naics: '541512', limit: 5 });
    kvStore.clear();
    const largerLimit = await assessMarketDepth({ naics: '541512', limit: 50 });
    kvStore.clear();
    const defaultLimit = await assessMarketDepth({ naics: '541512' });

    // Evaluation metrics must NOT shrink when display limit=5 is requested.
    expect(smallLimit.sample_size).toBe(TOTAL_ENTITIES);
    expect(smallLimit.sample_size).toBe(largerLimit.sample_size);
    expect(smallLimit.sample_size).toBe(defaultLimit.sample_size);
    expect(smallLimit.capable_depth).toBe(SMALL_PERFORMER_COUNT);
    expect(smallLimit.capable_depth).toBe(largerLimit.capable_depth);
    expect(smallLimit.rule_of_two_determination).toBe('met');
    expect(smallLimit.rule_of_two_determination).toBe(largerLimit.rule_of_two_determination);
    expect(smallLimit.rule_of_two_met).toBe(true);
    expect(smallLimit.counts).toEqual(largerLimit.counts);
    expect(smallLimit.caveats).toEqual(largerLimit.caveats);
    expect(smallLimit.caveats.join('\n')).not.toContain('Family-resolution coverage 5 /');

    // Display limit ONLY caps the returned businesses slice (and MCP caps list at 15).
    expect(smallLimit.businesses).toHaveLength(5);
    expect(smallLimit._meta.businesses_returned).toBe(5);
    expect(smallLimit._meta.businesses_available).toBe(TOTAL_ENTITIES);

    expect(largerLimit.businesses).toHaveLength(15);
    expect(largerLimit._meta.businesses_returned).toBe(15);
    expect(largerLimit._meta.businesses_available).toBe(TOTAL_ENTITIES);

    expect(defaultLimit.businesses).toHaveLength(15);
    expect(defaultLimit._meta.businesses_returned).toBe(15);
    expect(defaultLimit._meta.businesses_available).toBe(TOTAL_ENTITIES);
  });

  it('handles non-finite and out-of-range display limits safely without shrinking evaluation', async () => {
    const fractional = await assessMarketDepth({ naics: '541512', limit: 5.9 });
    const zero = await assessMarketDepth({ naics: '541512', limit: 0 });
    const nan = await assessMarketDepth({ naics: '541512', limit: Number.NaN });

    expect(fractional.sample_size).toBe(TOTAL_ENTITIES);
    expect(fractional.businesses).toHaveLength(5);
    expect(fractional._meta.businesses_returned).toBe(5);

    expect(zero.sample_size).toBe(TOTAL_ENTITIES);
    expect(zero.businesses).toHaveLength(1);
    expect(zero._meta.businesses_returned).toBe(1);

    expect(nan.sample_size).toBe(TOTAL_ENTITIES);
    expect(nan.businesses).toHaveLength(15);
    expect(nan._meta.businesses_returned).toBe(15);
  });

  it('GET /api/gov-buyer/market-research decouples display limit=5 from evaluation sample (app/MCP parity)', async () => {
    const res5 = await GET(new NextRequest('http://localhost/api/gov-buyer/market-research?naics=541512&limit=5'));
    const body5 = await res5.json();
    kvStore.clear();
    const res50 = await GET(new NextRequest('http://localhost/api/gov-buyer/market-research?naics=541512&limit=50'));
    const body50 = await res50.json();
    kvStore.clear();
    const res500 = await GET(new NextRequest('http://localhost/api/gov-buyer/market-research?naics=541512&limit=500'));
    const body500 = await res500.json();

    expect(body5.sampleSize).toBe(TOTAL_ENTITIES);
    expect(body5.sampleSize).toBe(body50.sampleSize);
    expect(body5.capableDepth).toBe(SMALL_PERFORMER_COUNT);
    expect(body5.capableDepth).toBe(body50.capableDepth);
    expect(body5.ruleOfTwoDetermination).toBe('met');
    expect(body5.businesses).toHaveLength(5);
    expect(body50.businesses).toHaveLength(50);
    // Wider requests (e.g. limit=500 from the gov-buyer UI) still request a 500-firm evaluation window.
    expect(body500.query.limit).toBe(500);
    expect(body500.businesses).toHaveLength(TOTAL_ENTITIES);
  });
});

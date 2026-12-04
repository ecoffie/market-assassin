/**
 * A mid-slice SAM throw must keep the pages that already landed.
 *
 * Measured 2026-12-02 09:07–09:10 UTC: 344 entity rows were stamped and the
 * slice counters rose by 296. The two slices that hit a 504 (541512 at p89,
 * 541990 at p71) account for the gap. searchEntities had upserted those rows,
 * then threw; the catch stored status/last_error/last_synced_at and left
 * last_page and entities_upserted where they were. The next run refetched
 * pages that had already landed.
 *
 * A 5xx on one page is retried once. A 4xx, and the all-keys 429 throw, are not.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.hoisted(() => {
  process.env.GOV_BUYER_ENTITY_PAGES_PER_SLICE = '5';
  process.env.GOV_BUYER_ENTITY_SLICES_PER_RUN = '8';
  process.env.CRON_SECRET = 'cron-secret';
});

type SliceRow = {
  id: string;
  naics_code: string;
  state_code: string;
  last_page: number;
  total_records: number;
  entities_upserted: number;
  status: string;
};

type Checkpoint = { table: string; payload: Record<string, unknown> };

const h = vi.hoisted(() => ({
  slices: [] as SliceRow[],
  updates: [] as Checkpoint[],
  onEntityUpsert: (_rows: unknown[]): { message: string } | null => null,
}));

const searchEntities = vi.hoisted(() => vi.fn());

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => ({
      upsert: async (rows: unknown) => {
        if (table !== 'sam_entities') return { error: null };
        return { error: h.onEntityUpsert(Array.isArray(rows) ? rows : []) };
      },
      select: () => ({
        order: () => ({
          limit: async () => ({ data: h.slices, error: null }),
        }),
      }),
      update: (payload: Record<string, unknown>) => ({
        eq: async () => {
          h.updates.push({ table, payload });
          return { error: null };
        },
      }),
    }),
  }),
}));

vi.mock('@/lib/sam/entity-api', () => ({
  searchEntities: (...args: unknown[]) => searchEntities(...args),
}));

vi.mock('@/lib/cron-self-report', () => ({
  reportCronOutcome: vi.fn(async () => undefined),
}));

vi.mock('@/lib/gov-contacts/buyer-contact-run', () => ({
  runDecisionMakersSync: vi.fn(),
}));

import { GET } from './route';

function entity(uei: string) {
  return {
    ueiSAM: uei,
    legalBusinessName: `Co ${uei}`,
    cageCode: null,
    dbaName: null,
    naicsList: [{ naicsCode: '541512', isPrimary: true }],
    pscList: [],
    certifications: { sbaBusinessTypes: [], naicsSmallBusiness: {} },
    physicalAddress: { city: 'Arlington', stateOrProvince: 'VA', zipCode: '22201', countryCode: 'USA' },
    registrationStatus: 'Active',
    pointsOfContact: [],
  };
}

function pageResult(page: number, rows = 4) {
  return {
    entities: Array.from({ length: rows }, (_, i) => entity(`P${page}E${i}`)),
    totalCount: 900,
    page,
    pageSize: 10,
    hasMore: true,
  };
}

function slice(): SliceRow {
  return {
    id: 'slice-541512',
    naics_code: '541512',
    state_code: 'ALL',
    last_page: 10,
    total_records: 900,
    entities_upserted: 100,
    status: 'in_progress',
  };
}

function entitiesRequest() {
  return new NextRequest('http://localhost/api/cron/sync-gov-buyer-data?pull=entities', {
    headers: { authorization: 'Bearer cron-secret' },
  });
}

function savedCheckpoint() {
  // The opening mark is `{ status: 'in_progress' }` only. The slice write also
  // sets last_synced_at. On the pre-fix catch that write omits last_page and
  // entities_upserted; these tests assert those fields on that same row.
  const saved = h.updates.filter(
    (u) => u.table === 'sam_entities_sync_state' && 'last_synced_at' in u.payload,
  );
  expect(saved).toHaveLength(1);
  return saved[0].payload;
}

beforeEach(() => {
  process.env.CRON_SECRET = 'cron-secret';
  h.slices = [slice()];
  h.updates.length = 0;
  h.onEntityUpsert = () => null;
  searchEntities.mockReset();
});

describe('entity slice progress when a page throws', () => {
  it('a throw on page 13 keeps the rows from pages 11 and 12, with last_page 12', async () => {
    const calls: number[] = [];
    searchEntities.mockImplementation(async (params: { page: number }) => {
      calls.push(params.page);
      if (params.page === 13) throw new Error('socket hang up');
      return pageResult(params.page);
    });

    const res = await GET(entitiesRequest());
    const body = await res.json();
    const payload = savedCheckpoint();

    expect(res.status).toBe(500);
    expect(calls).toEqual([11, 12, 13]);
    expect(body.entities.upserted).toBe(8);
    expect(payload).toMatchObject({
      last_page: 12,
      status: 'error',
      entities_upserted: 108,
      total_records: 900,
    });
    expect(payload.last_error).toEqual(expect.stringContaining('socket hang up'));
    expect(payload.last_synced_at).toEqual(expect.any(String));
  });

  it('a 504 is fetched a second time and the slice continues when that retry lands', async () => {
    const calls: number[] = [];
    searchEntities.mockImplementation(async (params: { page: number }) => {
      calls.push(params.page);
      if (params.page === 12 && calls.filter((p) => p === 12).length === 1) {
        throw new Error('SAM entity lookup failed (504): Gateway Time-out');
      }
      return pageResult(params.page);
    });

    const res = await GET(entitiesRequest());
    const payload = savedCheckpoint();

    expect.soft(calls).toEqual([11, 12, 12, 13, 14, 15]);
    expect.soft(res.status).toBe(200);
    expect(payload).toMatchObject({
      last_page: 15,
      status: 'in_progress',
      last_error: null,
      entities_upserted: 120,
      total_records: 900,
    });
  });

  it('a 504 that fails again keeps the pages that landed and stops on that page', async () => {
    const calls: number[] = [];
    searchEntities.mockImplementation(async (params: { page: number }) => {
      calls.push(params.page);
      if (params.page === 12) throw new Error('SAM entity lookup failed (504): Gateway Time-out');
      return pageResult(params.page);
    });

    const res = await GET(entitiesRequest());
    const payload = savedCheckpoint();

    expect.soft(res.status).toBe(500);
    expect.soft(calls).toEqual([11, 12, 12]);
    expect(payload).toMatchObject({
      last_page: 11,
      status: 'error',
      entities_upserted: 104,
      total_records: 900,
    });
    expect(payload.last_error).toEqual(expect.stringContaining('504'));
    expect(payload.last_error).toEqual(expect.stringContaining('p12'));
    expect(payload.last_synced_at).toEqual(expect.any(String));
  });

  it('a 400 is fetched once and the pages before it stay on the checkpoint', async () => {
    const calls: number[] = [];
    searchEntities.mockImplementation(async (params: { page: number }) => {
      calls.push(params.page);
      if (params.page === 12) throw new Error('SAM entity lookup failed (400): size is 12');
      return pageResult(params.page);
    });

    const res = await GET(entitiesRequest());
    const payload = savedCheckpoint();

    expect(res.status).toBe(500);
    expect(calls).toEqual([11, 12]);
    expect(payload).toMatchObject({
      last_page: 11,
      status: 'error',
      entities_upserted: 104,
      total_records: 900,
    });
    expect(payload.last_error).toEqual(expect.stringContaining('400'));
  });

  it('the all-keys 429 throw is not retried, and the pages that landed stay', async () => {
    const calls: number[] = [];
    searchEntities.mockImplementation(async (params: { page: number }) => {
      calls.push(params.page);
      if (params.page === 12) {
        throw new Error('SAM entity lookup unavailable: all API keys are rate-limited (429).');
      }
      return pageResult(params.page);
    });

    const res = await GET(entitiesRequest());
    const payload = savedCheckpoint();

    expect(res.status).toBe(500);
    expect(calls).toEqual([11, 12]);
    expect(payload).toMatchObject({
      last_page: 11,
      status: 'error',
      entities_upserted: 104,
    });
    expect(payload.last_error).toEqual(expect.stringContaining('429'));
  });

  it('an upsert error still checkpoints the last page that landed', async () => {
    const calls: number[] = [];
    searchEntities.mockImplementation(async (params: { page: number }) => {
      calls.push(params.page);
      return pageResult(params.page);
    });
    let writes = 0;
    h.onEntityUpsert = () => {
      writes += 1;
      return writes === 2 ? { message: 'ON CONFLICT boom' } : null;
    };

    const res = await GET(entitiesRequest());
    const payload = savedCheckpoint();

    expect(res.status).toBe(500);
    expect(calls).toEqual([11, 12]);
    expect(payload).toMatchObject({
      last_page: 11,
      status: 'error',
      entities_upserted: 104,
      total_records: 900,
    });
    expect(payload.last_error).toEqual(expect.stringContaining('ON CONFLICT boom'));
    expect(payload.last_error).toEqual(expect.stringContaining('p12'));
  });
});

/** Reads of `sam_entities` by code, the copy date, and the miss sentence. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const t = vi.hoisted(() => ({ rows: [] as unknown[] | null, error: null as { message: string } | null, calls: [] as string[] }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => ok({ data: t.rows, error: t.error }) };
      for (const m of ['select', 'eq', 'or', 'contains', 'order', 'limit']) q[m] = (...a: unknown[]) => { t.calls.push(`${m}:${JSON.stringify(a)}`); return q; };
      return q;
    },
  }),
}));
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.test');
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test');

import { lookupLocalEntitiesByCode, notInSamCopy, samCopyDate } from './entity-local-fallback';

// Dates here are fixed: the clock is frozen so they never age.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });

const ROW = { uei: 'FCJCDUZV7RM3', cage_code: '7JGA3', legal_business_name: 'NORTH STAR', naics_codes: ['236220'], registration_status: 'Active', synced_at: '2026-12-01T00:00:00Z' };
beforeEach(() => { t.rows = [ROW]; t.error = null; t.calls = []; });

describe('lookupLocalEntitiesByCode', () => {
  it('found: dated rows, active registrations only, the caller limit capped at 25', async () => {
    const r = await lookupLocalEntitiesByCode({ cage: ' 7jga3 ', state: 'California' }, 500);
    expect(r).toMatchObject({ status: 'found', hits: [{ asOf: '2026-12-01T00:00:00Z', entity: { ueiSAM: 'FCJCDUZV7RM3' } }] });
    expect(t.calls).toEqual(expect.arrayContaining(['eq:["registration_status","Active"]', 'eq:["cage_code","7JGA3"]', 'limit:[25]']));
    expect(t.calls.some((c) => c.includes('physical_state","'))).toBe(false); // not a two-letter code: no guess
  });
  it('no row is absent; no code given reads nothing; a failed read is unavailable', async () => {
    t.rows = [];
    expect(await lookupLocalEntitiesByCode({ naics: '236220' })).toEqual({ status: 'absent' });
    t.calls = [];
    expect(await lookupLocalEntitiesByCode({ state: 'CA' })).toEqual({ status: 'absent' });
    expect(t.calls).toEqual([]);
    t.error = { message: 'statement timeout' };
    expect(await lookupLocalEntitiesByCode({ naics: '236220' })).toEqual({ status: 'unavailable', detail: 'statement timeout' });
  });
});

describe('the copy date', () => {
  it('is the newest load, and an unreadable or empty table is an unknown date, never today', async () => {
    expect(notInSamCopy(await samCopyDate())).toBe('Not in the copy of SAM.gov as of 2026-12-01.');
    t.rows = [];
    expect(await samCopyDate()).toBeNull();
    t.error = { message: 'statement timeout' };
    expect(notInSamCopy(await samCopyDate())).toBe('Not in the copy of SAM.gov as of an unknown date.');
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  assertWriteAllowed,
  isProductionSupabaseHost,
  parseSetAgenciesSourceArgs,
  runSetAgenciesSource,
  type ProfileRowSnapshot,
  type SetAgenciesSourceDb,
} from '../../../scripts/set-agencies-source';

// Build synthetic test input without embedding any email literal in fixtures.
const SYNTHETIC_ADDR = ['synthetic', 'example.invalid'].join('@');

describe('scripts/set-agencies-source', () => {
  it('parses --email, --source, and --go and rejects invalid inputs', () => {
    expect(
      parseSetAgenciesSourceArgs(['--email', SYNTHETIC_ADDR.toUpperCase(), '--source', 'user_confirmed']),
    ).toEqual({
      email: SYNTHETIC_ADDR,
      source: 'user_confirmed',
      go: false,
    });
    expect(
      parseSetAgenciesSourceArgs([`--email=${SYNTHETIC_ADDR}`, '--source=auto_seeded', '--go']),
    ).toEqual({
      email: SYNTHETIC_ADDR,
      source: 'auto_seeded',
      go: true,
    });

    expect(() => parseSetAgenciesSourceArgs(['--source', 'user_confirmed'])).toThrow(/--email/);
    expect(() => parseSetAgenciesSourceArgs(['--email', 'not-an-address', '--source', 'user_confirmed'])).toThrow(/--email/);
    expect(() => parseSetAgenciesSourceArgs(['--email', SYNTHETIC_ADDR, '--source', 'bogus'])).toThrow(/--source/);
  });

  it('identifies production vs local hosts fail-closed and refuses writes without --go', () => {
    expect(isProductionSupabaseHost('https://project.supabase.co')).toBe(true);
    expect(isProductionSupabaseHost('not-a-url')).toBe(true);
    expect(isProductionSupabaseHost('http://localhost:54321')).toBe(false);
    expect(isProductionSupabaseHost('http://127.0.0.1:54321')).toBe(false);
    expect(isProductionSupabaseHost('http://supabase.test')).toBe(false);

    expect(() => assertWriteAllowed('https://project.supabase.co', false)).toThrow(/production host/i);
    expect(() => assertWriteAllowed('http://localhost:54321', false)).toThrow(/dry-run/i);
    expect(() => assertWriteAllowed('https://project.supabase.co', true)).not.toThrow();
  });

  it('dry-run reads current agencies count and agencies_source, refuses prod write, and never mutates', async () => {
    const row: ProfileRowSnapshot = {
      user_email: SYNTHETIC_ADDR,
      agencies: ['HHS', 'DHS', 'NOAA'],
      agencies_source: null,
    };
    const updateByEmail = vi.fn(async () => ({ updatedCount: 1 }));
    const db: SetAgenciesSourceDb = {
      readByEmail: async () => [row],
      updateByEmail,
    };
    const logs: string[] = [];

    const res = await runSetAgenciesSource(
      { email: SYNTHETIC_ADDR, source: 'user_confirmed', go: false },
      'https://project.supabase.co',
      db,
      (line) => logs.push(line),
    );

    expect(res).toMatchObject({
      mode: 'dry-run',
      productionHost: true,
      agenciesCount: 3,
      currentAgenciesSource: null,
      nextAgenciesSource: 'user_confirmed',
      wrote: false,
      refusedProductionHost: true,
      verified: false,
    });
    expect(updateByEmail).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('"agenciesCount": 3');
    expect(logs.join('\n')).toContain('"currentAgenciesSource": null');
    expect(logs.join('\n')).toContain('refusing write to production host');
  });

  it('--go updates exactly one row and verifies by re-reading', async () => {
    const row: ProfileRowSnapshot = {
      user_email: SYNTHETIC_ADDR,
      agencies: ['HHS', 'DHS'],
      agencies_source: null,
    };
    let readCount = 0;
    const db: SetAgenciesSourceDb = {
      readByEmail: async () => {
        readCount++;
        return [{ ...row }];
      },
      updateByEmail: async (_email, source) => {
        row.agencies_source = source;
        return { updatedCount: 1 };
      },
    };

    const res = await runSetAgenciesSource(
      { email: SYNTHETIC_ADDR, source: 'user_confirmed', go: true },
      'https://project.supabase.co',
      db,
      () => {},
    );

    expect(res).toMatchObject({
      mode: 'execute',
      wrote: true,
      verified: true,
      agenciesCount: 2,
      currentAgenciesSource: null,
      nextAgenciesSource: 'user_confirmed',
    });
    expect(readCount).toBe(2);
  });

  it('fails if update affects != 1 row or re-read verification mismatches', async () => {
    const baseDb: SetAgenciesSourceDb = {
      readByEmail: async () => [{ user_email: SYNTHETIC_ADDR, agencies: ['HHS'], agencies_source: null }],
      updateByEmail: async () => ({ updatedCount: 0 }),
    };
    await expect(
      runSetAgenciesSource(
        { email: SYNTHETIC_ADDR, source: 'user_confirmed', go: true },
        'http://localhost:54321',
        baseDb,
        () => {},
      ),
    ).rejects.toThrow(/exactly 1 row/);

    const mismatchDb: SetAgenciesSourceDb = {
      readByEmail: async () => [{ user_email: SYNTHETIC_ADDR, agencies: ['HHS'], agencies_source: null }],
      updateByEmail: async () => ({ updatedCount: 1 }), // does not persist
    };
    await expect(
      runSetAgenciesSource(
        { email: SYNTHETIC_ADDR, source: 'user_confirmed', go: true },
        'http://localhost:54321',
        mismatchDb,
        () => {},
      ),
    ).rejects.toThrow(/Verification failed/);
  });
});

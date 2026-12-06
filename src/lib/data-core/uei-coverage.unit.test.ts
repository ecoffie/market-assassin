import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeUeiCoverage, formatCoverage, isWellFormedUei, readUeiCoverage, UEI_COVERAGE_KEYS as K } from './uei-coverage';

describe('computeUeiCoverage', () => {
  it('distinct lower-cased emails, exclusions removed, only well-formed UEIs count', () => {
    const r = computeUeiCoverage({
      pursuitOwnerEmails: ['A@x.com', 'a@x.com', 'b@x.com', 'c@x.com', 'staff@excluded.com', null, ''],
      activeAccountEmails: ['a@x.com', 'd@x.com', 'e@x.com', 'staff@excluded.com'],
      profiles: [
        { user_email: 'A@X.com', uei: ' abcdefghijk1 ' }, // trimmed, case-insensitive → valid
        { user_email: 'b@x.com', uei: 'SHORT' },          // malformed → not a UEI
        { user_email: 'd@x.com', uei: 'ZZZZZZZZZZZ9' },
        { user_email: 'staff@excluded.com', uei: 'EXCLUDED0001' },
      ],
      isExcluded: (e) => e.endsWith('@excluded.com'),
    });
    expect(r).toEqual({ [K.pursuitOwners]: 3, [K.pursuitOwnersWithUei]: 1, [K.activeAccounts]: 3, [K.activeAccountsWithUei]: 2 });
  });
  it('UEI shape', () => {
    expect(isWellFormedUei('J7M9HPTGJ1S9')).toBe(true);
    expect(isWellFormedUei('J7M9-HPTGJ1S')).toBe(false);
    expect(isWellFormedUei(null)).toBe(false);
  });
});

describe('readUeiCoverage — unknown is never zero', () => {
  const row = (d: string, k: string, v: number) => ({ snapshot_date: d, metric_key: k, value: v });
  it('reads the latest stored day; a pair needs both numerator and denominator on that day', () => {
    const r = readUeiCoverage([
      row('2026-11-28', K.pursuitOwners, 674), row('2026-11-28', K.pursuitOwnersWithUei, 81),
      row('2026-11-29', K.pursuitOwners, 680), row('2026-11-29', K.pursuitOwnersWithUei, 85),
      row('2026-11-29', K.activeAccounts, 900), // numerator missing → unknown, not "0 of 900"
    ]);
    expect(r).toEqual({ date: '2026-11-29', pursuitOwners: { withUei: 85, total: 680 }, activeAccounts: null });
  });
  it('no rows → all unknown; a numerator above its denominator is rejected as unknown', () => {
    expect(readUeiCoverage([])).toEqual({ date: null, pursuitOwners: null, activeAccounts: null });
    expect(readUeiCoverage([row('2026-11-29', K.pursuitOwners, 5), row('2026-11-29', K.pursuitOwnersWithUei, 9)]).pursuitOwners).toBeNull();
  });
  it('formats with its denominator', () => {
    expect(formatCoverage({ withUei: 81, total: 674 })).toBe('81 of 674 (12%)');
    expect(formatCoverage(null)).toBe('unknown');
  });
});

describe('snapshot-metrics wiring', () => {
  const route = readFileSync(join(process.cwd(), 'src/app/api/cron/snapshot-metrics/route.ts'), 'utf8');
  it('isolated: a failure records uei_coverage_error and skips the keys; never on a ?date= backfill; reads are strict-paged', () => {
    expect(route).toMatch(/if \(url\.searchParams\.get\('date'\)\) ueiCoverageError = 'skipped: point-in-time metric/);
    expect(route).toMatch(/\} catch \(e\) \{\s*ueiCoverageError = /);
    expect(route).toMatch(/fetchAllStrict<\{ user_email: string \| null \}>\('user_pipeline'/);
    // Paging behaviour itself is tested in src/lib/supabase/fetch-all-strict.unit.test.ts.
    expect(route).toMatch(/import \{ fetchAllStrict \} from '@\/lib\/supabase\/fetch-all-strict';/);
    expect(route).toMatch(/uei_coverage_error: ueiCoverageError/);
  });
});

describe('UEI_COVERAGE_BASIS', () => {
  it('states that a dated snapshot is measured at run time, the start of the following day', async () => {
    const { UEI_COVERAGE_BASIS } = await import('./uei-coverage');
    expect(UEI_COVERAGE_BASIS).toMatch(/dated the previous day/);
    expect(UEI_COVERAGE_BASIS).toMatch(/measured when the job runs/);
  });
});

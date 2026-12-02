import { describe, expect, it } from 'vitest';
import {
  EXPECTED_ENABLED_JOBS,
  SWEEP_STALL_HOURS,
  describeStalledSweep,
  findMissingExpectedJobs,
  findStalledSweepSlices,
  type SweepSliceRow,
} from './entity-sweep-guard';
import { SAM_ENTITY_JOB } from './entity-sync-outcome';

// Production state read from krpyelfrbicmvsmwovti on 2026-12-02 01:57 UTC (the incident): no sync-sam-entities row,
// eight slices in_progress with no error, none advanced since 09:07 UTC on 2026-12-01.
const INCIDENT_SLICES: SweepSliceRow[] = [
  ['541519', '2026-12-01T09:07:32.156Z'],
  ['561210', '2026-12-01T09:07:35.726Z'],
  ['541330', '2026-12-01T09:07:36.436Z'],
  ['541611', '2026-12-01T09:07:37.048Z'],
  ['541511', '2026-12-01T09:07:37.699Z'],
  ['541990', '2026-12-01T09:07:40.678Z'],
  ['541512', '2026-12-01T09:07:41.280Z'],
  ['518210', '2026-12-01T09:07:41.970Z'],
].map(([naics_code, last_synced_at]) => ({ naics_code, state_code: 'ALL', status: 'in_progress', last_synced_at, last_error: null }));

const INCIDENT_CRON_JOBS = [
  { job_name: 'sync-sam-opportunities-full', enabled: true },
  { job_name: 'sync-decision-makers', enabled: true },
];

const at = (iso: string) => Date.parse(iso);

describe('expected cron jobs', () => {
  it('FAILS on the incident: the sync-sam-entities row is absent', () => {
    expect(findMissingExpectedJobs(INCIDENT_CRON_JOBS)).toEqual([
      expect.objectContaining({ job: 'sync-sam-entities', state: 'missing' }),
    ]);
  });

  it('a registered but disabled row is also a finding (the parked migration inserts it disabled)', () => {
    expect(findMissingExpectedJobs([{ job_name: 'sync-sam-entities', enabled: false }])).toEqual([
      expect.objectContaining({ job: 'sync-sam-entities', state: 'disabled' }),
    ]);
  });

  it('passes once the row is enabled', () => {
    expect(findMissingExpectedJobs([...INCIDENT_CRON_JOBS, { job_name: 'sync-sam-entities', enabled: true }])).toEqual([]);
  });

  it('the job the entity route self-reports under is on the expected list', () => {
    expect(EXPECTED_ENABLED_JOBS.map((e) => e.job)).toContain(SAM_ENTITY_JOB);
  });
});

describe('stalled entity sweep slices', () => {
  it('FAILS on the incident: 8 in_progress slices untouched since 09:07 UTC are stalled by the next-day 13:05 UTC pass', () => {
    const f = findStalledSweepSlices(INCIDENT_SLICES, at('2026-12-02T13:05:00Z'));
    expect(f).not.toBeNull();
    expect(f!.stalled).toBe(8);
    expect(f!.total).toBe(8);
    expect(f!.oldestSyncedAt).toBe('2026-12-01T09:07:32.156Z');
    expect(describeStalledSweep(f!)).toContain('8 of 8 entity sweep slices not complete and not advanced');
  });

  it('is quiet while the slices are inside the threshold (in_progress alone is normal)', () => {
    expect(findStalledSweepSlices(INCIDENT_SLICES, at('2026-12-01T09:30:00Z'))).toBeNull();
    // 16.8h after the real last sweep: the longest healthy gap between the 09:00 and 01:00 passes plus margin
    expect(findStalledSweepSlices(INCIDENT_SLICES, at('2026-12-02T01:57:00Z'))).toBeNull();
  });

  it('fires exactly at the threshold boundary', () => {
    const last = at('2026-12-01T09:07:32.156Z'); // the oldest slice clock
    expect(findStalledSweepSlices(INCIDENT_SLICES, last + SWEEP_STALL_HOURS * 3_600_000)).toBeNull();
    expect(findStalledSweepSlices(INCIDENT_SLICES, last + SWEEP_STALL_HOURS * 3_600_000 + 60_000)?.stalled).toBeGreaterThan(0);
  });

  it('complete slices are never stalled, however old', () => {
    const done = INCIDENT_SLICES.map((s) => ({ ...s, status: 'complete' }));
    expect(findStalledSweepSlices(done, at('2026-12-30T00:00:00Z'))).toBeNull();
  });

  it('an error slice is a finding even when recent, and keeps its error text', () => {
    const rows: SweepSliceRow[] = [{ naics_code: '541511', state_code: 'ALL', status: 'error', last_synced_at: '2026-12-01T09:00:00Z', last_error: 'entities 541511 p3: boom' }];
    const f = findStalledSweepSlices(rows, at('2026-12-01T09:05:00Z'));
    expect(f?.slices[0]).toMatchObject({ slice: '541511/ALL', status: 'error', lastError: 'entities 541511 p3: boom' });
  });

  it('a slice with no clock is stalled, never fresh', () => {
    const f = findStalledSweepSlices([{ naics_code: '541512', state_code: null, status: 'in_progress', last_synced_at: null }], at('2026-12-01T00:00:00Z'));
    expect(f?.slices[0]).toMatchObject({ slice: '541512/ALL', ageHours: null });
  });

  it('one stalled slice among advancing ones is reported on its own', () => {
    const rows = INCIDENT_SLICES.map((s, i) => (i === 0 ? s : { ...s, last_synced_at: '2026-12-02T09:00:00Z' }));
    const f = findStalledSweepSlices(rows, at('2026-12-02T09:30:00Z'));
    expect(f?.stalled).toBe(1);
    expect(f?.slices[0].slice).toBe('541519/ALL');
  });
});

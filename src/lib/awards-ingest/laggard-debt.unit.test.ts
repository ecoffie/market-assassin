import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeAwardsIngestClocks, encodeAwardsIngestClocks } from './clocks';
import { decodeAdvancement, encodeAdvancement, type AwardsIngestAdvancement } from './advancement';
import {
  buildLaggardDebt, decodeLaggardDebt, describeLaggardDebt, encodeLaggardDebt, openLaggardDebt, writeLaggardDebt,
  type LaggardDebtStore,
} from './laggard-debt';
import {
  LAGGARD_CONTINUITY_SLACK_DAYS, MAX_LAGGARD_CATCHUP_DAYS, planLaggardCatchUps, resolveIngestWindowStart,
} from './ingest-window';

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-02-21T14:30:00.000Z')); });
afterAll(() => { vi.useRealTimers(); });

// The 123-day case from laggard-catchup.unit.test.ts: frontier 2026-07-26, weekly window start 2026-11-12.
const laggardMaxes = { '097': '2026-07-26' };
const later = { globalMax: '2027-02-20', laggardMaxes, correctionDays: 100, laggardSlackDays: LAGGARD_CONTINUITY_SLACK_DAYS };
const window = resolveIngestWindowStart(later);
const { uncovered } = planLaggardCatchUps({ window, laggardMaxes, laggardSlackDays: LAGGARD_CONTINUITY_SLACK_DAYS });
const RUN_AT = '2027-02-21T14:30:00.000Z';
const debt = () => buildLaggardDebt({
  uncovered, laggardMaxes, windowStart: window.startDate, slackDays: LAGGARD_CONTINUITY_SLACK_DAYS,
  maxCatchUpDays: MAX_LAGGARD_CATCHUP_DAYS, runAt: RUN_AT,
});

describe('buildLaggardDebt', () => {
  it('names the cohort, its frontier, the days uncovered (the number the planner compares to the cap) and the run time', () => {
    expect(debt()).toEqual({
      runAt: RUN_AT,
      windowStart: '2026-11-12',
      maxCatchUpDays: 120,
      cohorts: [{
        cohort: '097',
        reason: expect.stringMatching(/123 days \(> 120\)/),
        frontier: '2026-07-26',
        daysUncovered: 123,
        spanFrom: '2026-07-12',
        spanTo: '2026-11-11',
      }],
    });
  });

  it('an unmeasured frontier is null, never zero days', () => {
    const d = buildLaggardDebt({
      uncovered: [{ cohort: '097', reason: 'capped with no measured frontier' }], laggardMaxes: { '097': null },
      windowStart: '2026-11-12', slackDays: 14, maxCatchUpDays: 120, runAt: RUN_AT,
    });
    expect(d.cohorts[0]).toMatchObject({ frontier: null, daysUncovered: null, spanFrom: null });
    expect(describeLaggardDebt(d)).toMatch(/frontier UNMEASURED/);
    expect(describeLaggardDebt(d)).not.toMatch(/days uncovered/);
  });
});

describe('the debt block shares data_sources[bq_awards].notes with the other blocks', () => {
  it('round-trips, and replaces itself instead of stacking', () => {
    const once = encodeLaggardDebt('human note', debt());
    expect(decodeLaggardDebt(once)).toEqual(debt());
    const twice = encodeLaggardDebt(once, { ...debt(), runAt: '2027-02-28T14:30:00.000Z' });
    expect(twice.match(/\[awards-laggard-debt:v1\]/g)).toHaveLength(1);
    expect(decodeLaggardDebt(twice)?.runAt).toBe('2027-02-28T14:30:00.000Z');
    expect(twice).toContain('human note');
  });

  it('does not disturb, and is not disturbed by, the clock and advancement blocks', () => {
    const clocks = { sourceActionMax: '2027-02-19', acquiredAt: '2027-02-21T13:00:00.000Z', mergedAt: '2027-02-21T14:00:00.000Z', recipientsRebuiltAt: '2027-02-21T15:00:00.000Z' };
    const adv: AwardsIngestAdvancement = {
      runAt: RUN_AT, window: { from: '2026-11-12', to: '2027-02-21' }, rowsInserted: 5, rowsUpdated: 1,
      maxActionDateBefore: '2027-02-19', maxActionDateAfter: '2027-02-20', dodFrontier: '2026-07-26', dodLagDays: 210, catchUps: [],
    };
    const all = encodeLaggardDebt(encodeAdvancement(encodeAwardsIngestClocks(null, clocks), adv), debt());
    expect(decodeAwardsIngestClocks(all)).toEqual(clocks);
    expect(decodeAdvancement(all)).toEqual(adv);
    expect(decodeLaggardDebt(all)).toEqual(debt());
    const restamped = encodeAwardsIngestClocks(all, { ...clocks, mergedAt: '2027-03-01T00:00:00.000Z' });
    expect(decodeLaggardDebt(restamped)).toEqual(debt());
  });

  it('a malformed or empty block decodes to null, not a fabricated debt', () => {
    expect(decodeLaggardDebt('[awards-laggard-debt:v1]\n{nope\n[/awards-laggard-debt]')).toBeNull();
    expect(decodeLaggardDebt(encodeLaggardDebt(null, { ...debt(), cohorts: [] }))).toBeNull();
    expect(decodeLaggardDebt(null)).toBeNull();
  });
});

describe('openLaggardDebt', () => {
  const notes = () => encodeLaggardDebt(null, debt());

  it('is open while no run has stamped its clocks since it was recorded (a failed run never stamps)', () => {
    expect(openLaggardDebt(notes(), null)?.cohorts[0].cohort).toBe('097');
    expect(openLaggardDebt(notes(), { mergedAt: '2027-02-14T14:00:00.000Z' })).not.toBeNull();
  });

  it('is closed once a later run stamps its clocks', () => {
    expect(openLaggardDebt(notes(), { mergedAt: '2027-02-28T14:00:00.000Z' })).toBeNull();
  });

  it('no block, no debt', () => {
    expect(openLaggardDebt('[awards-ingest-clocks:v1]\n{}\n[/awards-ingest-clocks]', null)).toBeNull();
  });
});

describe('writeLaggardDebt (the write the Sunday apply path makes)', () => {
  const CLOCKS = '[awards-ingest-clocks:v1]\n{"sourceActionMax":"2027-02-14","acquiredAt":"2027-02-14T13:00:00.000Z","mergedAt":"2027-02-14T14:00:00.000Z","recipientsRebuiltAt":"2027-02-14T15:00:00.000Z"}\n[/awards-ingest-clocks]';

  function fakeStore(initial: { key: string; notes: string | null; last_built: string }[]) {
    const rows = initial.map((r) => ({ ...r }));
    const writes: Array<{ table: string; values: Record<string, unknown>; key: string }> = [];
    const store: LaggardDebtStore = {
      from: (table) => ({
        select: () => ({ eq: (_c, key) => ({ limit: () => ({ maybeSingle: async () => ({ data: rows.find((r) => r.key === key) ?? null, error: null }) }) }) }),
        update: (values) => ({ eq: (_c, key) => ({ select: () => ({ limit: () => ({ maybeSingle: async () => {
          const row = rows.find((r) => r.key === key);
          writes.push({ table, values, key });
          if (!row) return { data: null, error: null };
          Object.assign(row, values);
          return { data: { key }, error: null };
        } }) }) }) }),
      }),
    };
    return { store, rows, writes };
  }

  it('writes ONE update to the existing bq_awards row: notes only, clock block carried through, last_built untouched', async () => {
    const { store, rows, writes } = fakeStore([{ key: 'bq_awards', notes: CLOCKS, last_built: '2027-02-14' }]);
    await writeLaggardDebt(store, debt());
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ table: 'data_sources', key: 'bq_awards' });
    expect(Object.keys(writes[0].values)).toEqual(['notes']);
    expect(rows[0].last_built).toBe('2027-02-14');
    expect(decodeAwardsIngestClocks(rows[0].notes)?.mergedAt).toBe('2027-02-14T14:00:00.000Z');
    expect(decodeLaggardDebt(rows[0].notes)).toEqual(debt());
    // The failed run never stamped, so the debt is open against the prior run's clocks.
    expect(openLaggardDebt(rows[0].notes, decodeAwardsIngestClocks(rows[0].notes))).not.toBeNull();
  });

  it('a later stamped run (clock block rewritten after the debt) closes it', async () => {
    const { store, rows } = fakeStore([{ key: 'bq_awards', notes: CLOCKS, last_built: '2027-02-14' }]);
    await writeLaggardDebt(store, debt());
    const clocks = { sourceActionMax: '2027-02-28', acquiredAt: '2027-02-28T13:00:00.000Z', mergedAt: '2027-02-28T14:00:00.000Z', recipientsRebuiltAt: '2027-02-28T15:00:00.000Z' };
    const restamped = encodeAwardsIngestClocks(rows[0].notes, clocks);
    expect(openLaggardDebt(restamped, decodeAwardsIngestClocks(restamped))).toBeNull();
  });

  it('throws (never silently succeeds) when the bq_awards row is missing', async () => {
    const { store, writes } = fakeStore([]);
    await expect(writeLaggardDebt(store, debt())).rejects.toThrow(/data_sources\[bq_awards\] missing/);
    expect(writes).toEqual([]);
  });
});

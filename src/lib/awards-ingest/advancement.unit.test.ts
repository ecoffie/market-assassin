import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADVANCEMENT_RECORD_SINCE, classifyAdvancement, decodeAdvancement, dodLagDays, dodLagDetail, DOD_LAG_CAP_DAYS, encodeAdvancement, type AwardsIngestAdvancement } from './advancement';
import { decodeAwardsIngestClocks, encodeAwardsIngestClocks } from './clocks';

const NOV22: AwardsIngestAdvancement = {
  runAt: '2026-11-22T21:23:58.000Z', window: { from: '2026-08-05', to: '2026-11-22' },
  rowsInserted: 36886, rowsUpdated: 603867, maxActionDateBefore: '2026-11-13', maxActionDateAfter: '2026-11-20',
  dodFrontier: '2026-07-26', dodLagDays: 119, catchUps: [],
};

describe('advancement record', () => {
  it('round-trips and coexists with the clock block in data_sources.notes (each encoder keeps the other)', () => {
    const clocks = { sourceActionMax: '2026-11-20', acquiredAt: '2026-11-22T21:21:00Z', mergedAt: '2026-11-22T21:24:00Z', recipientsRebuiltAt: '2026-11-22T21:25:00Z' };
    let notes = encodeAwardsIngestClocks('Weekly USASpending ingest.', clocks);
    notes = encodeAdvancement(notes, NOV22);
    notes = encodeAwardsIngestClocks(notes, { ...clocks, sourceActionMax: '2026-11-21' });
    expect(decodeAdvancement(notes)).toEqual(NOV22);
    expect(decodeAwardsIngestClocks(notes)?.sourceActionMax).toBe('2026-11-21');
    expect(notes.startsWith('Weekly USASpending ingest.')).toBe(true);
    expect(decodeAdvancement('garbage [awards-ingest-advancement:v1]\n{bad\n[/awards-ingest-advancement]')).toBeNull();
  });
});

describe('classifyAdvancement', () => {
  const at = (d: string) => new Date(`${d}T12:00:00Z`);
  it('the 2026-11-22 run: rows moved, but DoD lag 119 days > cap → dod_lag_over_cap (the green run that hid the stall)', () => {
    const f = classifyAdvancement(NOV22, at('2026-11-23'));
    expect(f.map((x) => x.code)).toEqual(['dod_lag_over_cap']);
    expect(f[0].detail).toMatch(/ends 2026-07-26: 120 days behind \(alert cap 110\)\. DoD's ~90-day publication delay is expected, so about 30 days are excess/);
    expect(f[0].detail).toMatch(/source\) or our ingest missed them \(ours\)[\s\S]*spending_by_transaction_count/);
  });
  it('a healthy run (DoD ~95 days, rows inserted) has no findings', () => {
    expect(classifyAdvancement({ ...NOV22, dodFrontier: '2026-08-20' }, at('2026-11-23'))).toEqual([]);
  });
  it('zero advancement: nothing inserted and MAX(action_date) unchanged', () => {
    const f = classifyAdvancement({ ...NOV22, rowsInserted: 0, maxActionDateAfter: '2026-11-13', dodFrontier: '2026-08-20' }, at('2026-11-23'));
    expect(f.map((x) => x.code)).toEqual(['zero_advancement']);
  });
  it('updates only but a newer MAX is still advancement; an unmeasured frontier and a stale record are findings', () => {
    expect(classifyAdvancement({ ...NOV22, rowsInserted: 0, dodFrontier: '2026-08-20' }, at('2026-11-23'))).toEqual([]);
    expect(classifyAdvancement({ ...NOV22, dodFrontier: null }, at('2026-11-23')).map((x) => x.code)).toEqual(['dod_unmeasured']);
    expect(classifyAdvancement({ ...NOV22, dodFrontier: '2026-08-20' }, at('2026-12-05')).map((x) => x.code)).toContain('stale_record');
  });
  it('no record yet → no findings (the clock check still covers the run)', () => {
    expect(classifyAdvancement(null, at('2026-11-23'))).toEqual([]);
  });
  it('lag helper and cap', () => {
    expect(dodLagDays('2026-11-22', '2026-07-26')).toBe(119);
    expect(dodLagDays('2026-11-22', null)).toBeNull();
    expect(DOD_LAG_CAP_DAYS).toBe(110);
  });
});

describe('wiring', () => {
  const ingest = readFileSync(join(process.cwd(), 'scripts/ingest-usaspending-awards.ts'), 'utf8');
  const watchdog = readFileSync(join(process.cwd(), 'src/app/api/cron/check-data-freshness/route.ts'), 'utf8');
  it('the ingest writes the record right after the MERGE and BEFORE the completeness / capped-laggard gates, weekly runs only', () => {
    const merge = ingest.indexOf('MERGE complete.');
    const rec = ingest.indexOf('encodeAdvancement(row.notes, advancement)');
    const gate = ingest.indexOf('await runCompletenessGate(');
    expect(merge).toBeGreaterThan(-1);
    expect(rec).toBeGreaterThan(merge);
    expect(gate).toBeGreaterThan(rec);
    expect(ingest).toMatch(/if \(!fromArg && !IDV_ONLY\) \{\s*try \{\s*const frontierAfter = \(await currentWatermarks\(\)\)\.dod;/);
    expect(ingest).toMatch(/rowsInserted: mergePlan\.expectedRowsAfter - mergePlan\.locatedRows/);
  });
  it('the watchdog alerts on the advancement findings through the same ops alert', () => {
    expect(watchdog).toMatch(/for \(const f of classifyAdvancement\(decodeAdvancement\(s\.notes\), new Date\(now\), decodeAwardsIngestClocks\(s\.notes\)\)\)/);
  });
});

describe('the DoD alert states what is known (today: 126 days → ~36 excess)', () => {
  it('names the expected 90-day delay and the excess', () => {
    expect(dodLagDetail('2026-07-26', 126)).toMatch(/126 days behind[\s\S]*about 36 days are excess/);
  });
});

describe('missing_record: a stamped run that left no advancement record is never silent (Grok datacore on #2699)', () => {
  // The clock is frozen: every `now` below is passed explicitly, and nothing may read the wall clock.
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-07T12:00:00.000Z')); });
  afterEach(() => { vi.useRealTimers(); });
  const at = (d: string) => new Date(`${d}T12:00:00.000Z`);
  const stamped = (mergedAt: string) => ({ mergedAt });
  it('first stamped run after the record shipped, no record stored → missing_record (the case that was silent)', () => {
    const f = classifyAdvancement(null, at('2026-12-07'), stamped('2026-12-06T14:40:00.000Z'));
    expect(f.map((x) => x.code)).toEqual(['missing_record']);
    expect(f[0].detail).toMatch(/2026-12-06T14:40:00\.000Z left no advancement record \(none stored\)/);
  });
  it('a later stamped run whose write failed, with an older record → missing_record beside the old record\'s findings', () => {
    const old = { ...NOV22, runAt: '2026-12-06T14:40:00.000Z', dodFrontier: '2026-11-01' };
    const f = classifyAdvancement(old, at('2026-12-14'), stamped('2026-12-13T14:40:00.000Z'));
    expect(f.map((x) => x.code)).toContain('missing_record');
    expect(f.find((x) => x.code === 'missing_record')!.detail).toMatch(/latest record is from 2026-12-06T14:40:00\.000Z/);
  });
  it('the record written by the same run (runAt === mergedAt) → no missing_record', () => {
    const rec = { ...NOV22, runAt: '2026-12-06T14:40:00.000Z', dodFrontier: '2026-11-01' };
    expect(classifyAdvancement(rec, at('2026-12-07'), stamped('2026-12-06T14:40:00.000Z')).map((x) => x.code)).not.toContain('missing_record');
  });
  it('a stamped run before the record shipped, or no v1 clocks → no missing_record (the run predates the record)', () => {
    expect(classifyAdvancement(null, at('2026-12-01'), stamped('2026-11-29T14:40:00.000Z'))).toEqual([]);
    expect(Date.parse('2026-11-29T14:40:00.000Z')).toBeLessThan(Date.parse(ADVANCEMENT_RECORD_SINCE));
    expect(classifyAdvancement(null, at('2026-12-07'), null)).toEqual([]);
    expect(classifyAdvancement(null, at('2026-12-07'), stamped('not a date'))).toEqual([]);
  });
});

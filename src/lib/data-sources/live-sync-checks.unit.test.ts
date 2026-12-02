/**
 * Data-age alarm thresholds (Agent 4 / Eric, 2026-11-25). Each cited dataset's own clock vs its threshold; unknown is
 * never fresh. sam_entities (synced_at 2026-08-25) must FIRE on 2026-11-25.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_SYNC_CHECKS, classifyCoverage, classifyLiveSync } from './live-sync-checks';

const NOW = Date.parse('2026-11-25T13:05:00Z');
const check = (key: string) => {
  const c = LIVE_SYNC_CHECKS.find((x) => x.key === key);
  if (!c) throw new Error(`missing check ${key}`);
  return c;
};
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

describe('thresholds per dataset', () => {
  it.each([
    ['sam_entities_registrations', 'sam_entities', 'synced_at', 35],
    ['recompete_opportunities_sync', 'recompete_opportunities', 'last_synced_at', 2],
    ['agency_forecasts_sync', 'agency_forecasts', 'last_synced_at', 7],
    ['federal_contacts_sync', 'federal_contacts', 'updated_at', 3],
    ['sam_events_reread', 'sam_events', 'extracted_at', 2],
  ])('%s reads %s.%s with threshold %id', (key, table, column, days) => {
    expect(check(key)).toMatchObject({ table, column, staleDays: days });
    expect(classifyLiveSync(check(key), { timestamp: daysAgo(days) }, NOW).status).toBe('fresh');
    expect(classifyLiveSync(check(key), { timestamp: daysAgo(days + 1) }, NOW).status).toBe('stale');
  });

  it('sam_entities synced 2026-08-25 FIRES on 2026-11-25 (about 92 days, threshold 35)', () => {
    const v = classifyLiveSync(check('sam_entities_registrations'), { timestamp: '2026-08-25T00:11:01Z' }, NOW);
    expect(v.status).toBe('stale');
    expect(v.status === 'stale' && v.ageDays).toBeGreaterThan(90);
  });
});

describe('a different writer never masks a stale bulk clock (Agent 4 review) — now judged by COVERAGE (2026-11-29)', () => {
  // The old filter (source = sam_public_extract only) ignored the entity-API sweep, which refreshed 904,116 of 966,321
  // rows in November, and raised a false "94 days old". Coverage keeps the original guarantee: a few fresh live rows
  // cannot make a stale table look fresh, because the share of ALL rows refreshed in the window stays low.
  const c = () => check('sam_entities_registrations');
  it('sam_entities is judged by coverage across all writers (no single-writer filter)', () => {
    expect(c().where).toBeUndefined();
    expect(c().coverage).toEqual({ minFraction: 0.8 });
  });
  it('production 2026-11-29: 904,116 of 966,321 rows synced within 35 days = FRESH (was a false 94-day alarm)', () => {
    expect(classifyCoverage(c(), { total: 966_321, recent: 904_116 }).status).toBe('fresh');
  });
  it('a stale bulk table plus a handful of fresh live rows = STALE (the masking this guarded against)', () => {
    const r = classifyCoverage(c(), { total: 966_321, recent: 1_200 });
    expect(r.status).toBe('stale');
    expect(r.detail).toMatch(/1,200 of 966,321 rows \(0\.1%\)/);
  });
  it('unknown counts are never fresh; an empty table is stale', () => {
    expect(classifyCoverage(c(), { total: null, recent: 5, error: 'statement timeout' }).status).toBe('unreadable');
    expect(classifyCoverage(c(), { total: 0, recent: 0 }).status).toBe('stale');
  });
  it('the route runs the coverage counts and labels the check coverage, not a freshness clock', () => {
    expect(c().label).toBe('coverage');
    expect(c().name.toLowerCase()).not.toContain('freshness');
    const route = readFileSync(join(process.cwd(), 'src/app/api/cron/check-data-freshness/route.ts'), 'utf8');
    expect(route).toMatch(/if \(lc\.coverage\)/);
    expect(route).toMatch(/classifyCoverage\(lc,/);
    expect(route).toMatch(/label: 'coverage'/);
    expect(route).toMatch(/cadence: 'coverage'/);
  });
});

describe('unknown is never fresh', () => {
  it('a read error is unreadable, with the reason', () => {
    expect(classifyLiveSync(check('sam_entities_registrations'), { error: { message: 'statement timeout' }, timestamp: null }, NOW))
      .toEqual({ status: 'unreadable', error: 'statement timeout' });
  });
  it('an empty table or a missing / garbled timestamp is no_timestamp', () => {
    expect(classifyLiveSync(check('sam_opportunities_new'), { timestamp: null }, NOW).status).toBe('no_timestamp');
    expect(classifyLiveSync(check('sam_opportunities_new'), { timestamp: 'not a date' }, NOW).status).toBe('no_timestamp');
  });
  it('the route alerts on unreadable and no_timestamp, not only on stale', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/cron/check-data-freshness/route.ts'), 'utf8');
    expect(route).toMatch(/const \{ data: latest, error: readErr \} = await q/);
    expect(route).toMatch(/v\.status === 'unreadable'\) \{\s*\n\s*stale\.push/);
    expect(route).toMatch(/v\.status === 'no_timestamp'\) \{\s*\n\s*stale\.push/);
    expect(route).toMatch(/v\.status === 'stale'\) \{\s*\n\s*stale\.push/);
  });
});

describe('hours thresholds (Agent 4 review of #2490)', () => {
  const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  it('sam_opportunities_new fires after 12h without a new notice, not 2 days', () => {
    const c = check('sam_opportunities_new');
    expect(c.staleHours).toBe(12);
    expect(classifyLiveSync(c, { timestamp: hoursAgo(11.9) }, NOW).status).toBe('fresh');
    const v = classifyLiveSync(c, { timestamp: hoursAgo(12.1) }, NOW);
    expect(v).toMatchObject({ status: 'stale', ageDays: 1, ageHours: 12.1 });
  });
  it('checks without staleHours keep their day rule', () => {
    expect(check('sam_events_reread').staleHours).toBeUndefined();
    expect(classifyLiveSync(check('sam_events_reread'), { timestamp: hoursAgo(40) }, NOW).status).toBe('fresh');
  });
});

describe('parked producers', () => {
  it('only deliberately disabled producers are parked (today: DIBBS); every parked check says since when and why', () => {
    const parked = LIVE_SYNC_CHECKS.filter((c) => c.parked);
    expect(parked.map((c) => c.key)).toEqual(['dibbs_rfqs_data']);
    for (const c of parked) expect(c.parked).toMatchObject({ since: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), reason: expect.stringMatching(/\S{10,}/) });
  });
});

describe('sam_entities_sweep (the sweep\'s own clock, 2026-12-01 incident)', () => {
  const c = () => check('sam_entities_sweep');
  it('reads only rows the entity-API sweep wrote, bounded to 35 days so the synced_at index scan stops', () => {
    expect(c()).toMatchObject({ table: 'sam_entities', column: 'synced_at', staleHours: 20, notBeforeDays: 35, where: { column: 'source', equals: 'sam_entity_api' } });
    expect(c().coverage).toBeUndefined();
    expect(c().label).toBeUndefined();
    const route = readFileSync(join(process.cwd(), 'src/app/api/cron/check-data-freshness/route.ts'), 'utf8');
    expect(route).toMatch(/if \(lc\.notBeforeDays != null\) q = q\.gte\(lc\.column/);
  });
  it('FAILS on the incident: newest sweep row 2026-12-01 09:07:41Z, judged at the next daily pass 2026-12-02 13:05Z', () => {
    const v = classifyLiveSync(c(), { timestamp: '2026-12-01T09:07:41.980Z' }, Date.parse('2026-12-02T13:05:00Z'));
    expect(v).toMatchObject({ status: 'stale', ageHours: 28 });
  });
  it('is fresh on a healthy day: the worst gap at the 13:05Z pass is the 01:04Z chain, 12h old', () => {
    expect(classifyLiveSync(c(), { timestamp: '2026-12-02T01:04:29Z' }, Date.parse('2026-12-02T13:05:00Z')).status).toBe('fresh');
  });
  it('no sweep rows at all is not fresh', () => {
    expect(classifyLiveSync(c(), { timestamp: null }, NOW).status).toBe('no_timestamp');
  });
});

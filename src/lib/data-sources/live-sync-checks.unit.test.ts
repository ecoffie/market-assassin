/**
 * Data-age alarm thresholds (Agent 4 / Eric, 2026-11-25). Each cited dataset's own clock vs its threshold; unknown is
 * never fresh. sam_entities (synced_at 2026-08-25) must FIRE on 2026-11-25.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_SYNC_CHECKS, classifyLiveSync } from './live-sync-checks';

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

describe('a different writer never masks a stale bulk clock (Agent 4 review)', () => {
  it('sam_entities reads only the bulk extract rows (source = sam_public_extract)', () => {
    expect(check('sam_entities_registrations').where).toEqual({ column: 'source', equals: 'sam_public_extract' });
  });
  it('newest BULK row 92 days old + a 1-day-old live row = STALE (the filtered read sees only the bulk row)', () => {
    const rows = [
      { source: 'sam_public_extract', synced_at: daysAgo(92) },
      { source: 'sam_entity_api', synced_at: daysAgo(1) },
    ];
    const c = check('sam_entities_registrations');
    const newest = rows.filter((r) => r[c.where!.column as 'source'] === c.where!.equals)
      .map((r) => r.synced_at).sort().at(-1) ?? null;
    expect(classifyLiveSync(c, { timestamp: newest }, NOW).status).toBe('stale');
    // Unfiltered, the live row would have masked it — the defect this guards.
    expect(classifyLiveSync(c, { timestamp: daysAgo(1) }, NOW).status).toBe('fresh');
  });
  it('the route applies the filter in the query', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/cron/check-data-freshness/route.ts'), 'utf8');
    expect(route).toMatch(/if \(lc\.where\) q = q\.eq\(lc\.where\.column, lc\.where\.equals\);/);
  });
  it('the importer stamps exactly that source value', () => {
    const importer = readFileSync(join(process.cwd(), 'scripts/import-sam-entity-extract.mjs'), 'utf8');
    expect(importer).toMatch(/source: 'sam_public_extract'/);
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

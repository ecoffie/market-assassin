/**
 * Laggard catch-up (tasks/awards-dod-publication-lag-2026-11-29.md). Hermetic: no BigQuery, no network.
 *
 * The 2026-11-22 production run is the fixture: global MAX(action_date) 2026-11-13, DoD dense frontier
 * 2026-07-26. Before this fix the window anchored on the global start (2026-08-05), DoD was "capped",
 * the run logged a warning and went GREEN, and DoD actions dated 2026-07-12..08-04 were never re-pulled.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LAGGARD_CONTINUITY_SLACK_DAYS,
  MAX_LAGGARD_CATCHUP_DAYS,
  planLaggardCatchUps,
  resolveIngestWindowStart,
} from './ingest-window';

const NOV22 = { globalMax: '2026-11-13', laggardMaxes: { '097': '2026-07-26' }, correctionDays: 100, laggardSlackDays: LAGGARD_CONTINUITY_SLACK_DAYS };

describe('planLaggardCatchUps', () => {
  it('the 2026-11-22 case: DoD is capped, and the catch-up covers exactly [frontier − 14, window start − 1] for DoD alone', () => {
    const window = resolveIngestWindowStart(NOV22);
    expect(window).toEqual({ startDate: '2026-08-05', anchor: 'global', unmeasuredLaggards: [], cappedLaggards: ['097'] });
    const plan = planLaggardCatchUps({ window, laggardMaxes: NOV22.laggardMaxes, laggardSlackDays: LAGGARD_CONTINUITY_SLACK_DAYS });
    expect(plan.uncovered).toEqual([]);
    expect(plan.catchUps).toEqual([{
      cohort: '097', startDate: '2026-07-12', endDate: '2026-08-04', days: 24,
      agency: { type: 'awarding', tier: 'toptier', name: 'Department of Defense' },
    }]);
  });

  it('the catch-up and the main window are disjoint and contiguous (staged keys stay unique, no gap)', () => {
    const window = resolveIngestWindowStart(NOV22);
    const [c] = planLaggardCatchUps({ window, laggardMaxes: NOV22.laggardMaxes, laggardSlackDays: LAGGARD_CONTINUITY_SLACK_DAYS }).catchUps;
    const dayAfter = new Date(`${c.endDate}T00:00:00Z`);
    dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);
    expect(dayAfter.toISOString().slice(0, 10)).toBe(window.startDate);
    expect(c.endDate < window.startDate).toBe(true);
  });

  it('weeks later with the frontier still stuck, the span grows; past the bound the cohort is UNCOVERED (the run must go non-green)', () => {
    const later = { ...NOV22, globalMax: '2027-02-20' }; // window start 2026-11-12; span 2026-07-12 → 11-11 = 123 days
    const window = resolveIngestWindowStart(later);
    const plan = planLaggardCatchUps({ window, laggardMaxes: later.laggardMaxes, laggardSlackDays: LAGGARD_CONTINUITY_SLACK_DAYS });
    expect(plan.catchUps).toEqual([]);
    expect(plan.uncovered).toHaveLength(1);
    expect(plan.uncovered[0].cohort).toBe('097');
    expect(plan.uncovered[0].reason).toMatch(new RegExp(`123 days \\(> ${MAX_LAGGARD_CATCHUP_DAYS}\\); run the one-time --from backfill`));
  });

  it('nothing to do when the laggard is within the cap (the window already reaches it) or unmeasured', () => {
    const near = resolveIngestWindowStart({ ...NOV22, laggardMaxes: { '097': '2026-08-10' } });
    expect(near.cappedLaggards).toEqual([]);
    expect(planLaggardCatchUps({ window: near, laggardMaxes: { '097': '2026-08-10' }, laggardSlackDays: 14 })).toEqual({ catchUps: [], uncovered: [] });
    const unmeasured = resolveIngestWindowStart({ ...NOV22, laggardMaxes: { '097': null } });
    expect(planLaggardCatchUps({ window: unmeasured, laggardMaxes: { '097': null }, laggardSlackDays: 14 })).toEqual({ catchUps: [], uncovered: [] });
  });

  it('a capped cohort with no known agency filter is uncovered, never silently skipped', () => {
    const window = resolveIngestWindowStart({ ...NOV22, laggardMaxes: { '999': '2026-07-26' } });
    expect(window.cappedLaggards).toEqual(['999']);
    expect(planLaggardCatchUps({ window, laggardMaxes: { '999': '2026-07-26' }, laggardSlackDays: 14 }).uncovered)
      .toEqual([{ cohort: '999', reason: 'no USASpending agency filter known for cohort 999' }]);
  });
});

describe('ingest script wiring', () => {
  const script = readFileSync(join(process.cwd(), 'scripts/ingest-usaspending-awards.ts'), 'utf8');

  it('plans catch-ups only in the weekly path, and every catch-up request is agency-filtered with all award types', () => {
    expect(script).toMatch(/if \(window\.cappedLaggards\.length > 0\) \{\s*const plan = planLaggardCatchUps\(/);
    expect(script).toMatch(/agencies: \[c\.agency\],/);
    expect(script).toMatch(/prime_award_types: \[\.\.\.CONTRACT_AWARD_TYPES, \.\.\.IDV_AWARD_TYPES\],\s*agencies:/);
    expect(script).toMatch(/const requests = \[\{ label: 'main window', body: downloadRequest \}, \.\.\.catchUpRequests\];/);
  });

  it('every request is acquired before staging; all CSVs go through the one identity-asserted MERGE', () => {
    const loop = script.indexOf('for (const [i, r] of requests.entries())');
    const stage = script.indexOf('loadCsvsIntoStaging({');
    const merge = script.indexOf('buildAwardsMergeScript({');
    expect(loop).toBeGreaterThan(-1);
    expect(stage).toBeGreaterThan(loop);
    expect(merge).toBeGreaterThan(stage);
  });

  it('an uncovered laggard fails the run AFTER the completeness gate and BEFORE the clock stamp (never green)', () => {
    const gate = script.indexOf('await runCompletenessGate(');
    const capped = script.indexOf('if (uncoveredLaggards.length > 0) {');
    const stamp = script.indexOf(".from('data_sources')");
    expect(gate).toBeGreaterThan(-1);
    expect(capped).toBeGreaterThan(gate);
    expect(stamp).toBeGreaterThan(capped);
    expect(script).toMatch(/if \(uncoveredLaggards\.length > 0\) \{[\s\S]{0,300}throw new Error\(`\$\{outcome\.status\}: laggard cohort\(s\) not caught up/);
    expect(script).not.toMatch(/NOT re-pulled here \(bounded weekly run\)/);
  });
});

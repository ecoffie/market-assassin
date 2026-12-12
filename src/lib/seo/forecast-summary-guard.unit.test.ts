/**
 * #1850: the scheduled /forecasts summary build never replaces a good summary with a worse one, and the
 * watchdog alerts long before the page's 14-day noindex cutoff.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decideForecastWrite,
  checkStoredForecastSummary,
  FORECAST_SUMMARY_ALERT_AGE_MS,
  FORECAST_SUMMARY_LOW_COUNT_RATIO,
} from './forecast-summary-guard';
import { FORECAST_SUMMARY_MAX_AGE_MS } from './forecasts-summary';

const NOW = Date.parse('2025-03-10T12:00:00.000Z');
const stored = (total: number, builtAt = new Date(NOW - 3_600_000).toISOString(), extra: Record<string, unknown> = {}) => ({
  version: 'v1', builtAt, total, truncated: false, agencies: [], naics: [], fiscalYears: [], setAsides: [], sources: [], lastSynced: null, ...extra,
});

describe('decideForecastWrite', () => {
  it('the thresholds are written in code: 80% floor, 3-day alert well inside the 14-day cutoff', () => {
    expect(FORECAST_SUMMARY_LOW_COUNT_RATIO).toBe(0.8);
    expect(FORECAST_SUMMARY_ALERT_AGE_MS).toBe(3 * 86_400_000);
    expect(FORECAST_SUMMARY_ALERT_AGE_MS).toBeLessThan(FORECAST_SUMMARY_MAX_AGE_MS / 2);
  });
  it('writes a complete build at or above 80% of the last good total', () => {
    expect(decideForecastWrite({ total: 36000, truncated: false }, 36000, stored(36000)).write).toBe(true);
    expect(decideForecastWrite({ total: 28800, truncated: false }, 28800, stored(36000)).write).toBe(true);
  });
  it('refuses a total below 80% of the last good build', () => {
    const d = decideForecastWrite({ total: 28799, truncated: false }, 28799, stored(36000));
    expect(d).toMatchObject({ write: false, status: 'skipped-low-count', previousTotal: 36000 });
  });
  it('refuses a truncated build and a transfer that does not match the exact count', () => {
    expect(decideForecastWrite({ total: 36000, truncated: true }, 36000, null)).toMatchObject({ write: false, status: 'failed:truncated' });
    expect(decideForecastWrite({ total: 36000, truncated: false }, 35999, null)).toMatchObject({ write: false, status: 'failed:transfer-mismatch' });
  });
  it('no previous, an invalid previous, or a truncated previous sets no floor (first build and recovery still write)', () => {
    expect(decideForecastWrite({ total: 10, truncated: false }, 10, null)).toEqual({ write: true, previousTotal: null });
    expect(decideForecastWrite({ total: 10, truncated: false }, 10, { junk: true })).toEqual({ write: true, previousTotal: null });
    expect(decideForecastWrite({ total: 10, truncated: false }, 10, stored(36000, undefined, { truncated: true }))).toEqual({ write: true, previousTotal: null });
  });
});

describe('checkStoredForecastSummary (watchdog)', () => {
  it('a fresh, complete summary is healthy', () => {
    expect(checkStoredForecastSummary(stored(36000), NOW)).toEqual([]);
  });
  it('alerts on a summary artificially aged past 3 days, before the 14-day noindex', () => {
    const aged = stored(36000, new Date(NOW - FORECAST_SUMMARY_ALERT_AGE_MS - 60_000).toISOString());
    const p = checkStoredForecastSummary(aged, NOW);
    expect(p).toHaveLength(1);
    expect(p[0].message).toMatch(/3\.0 days old/);
    expect(p[0].ageDays).toBe(3);
    expect(checkStoredForecastSummary(stored(36000, new Date(NOW - FORECAST_SUMMARY_ALERT_AGE_MS + 60_000).toISOString()), NOW)).toEqual([]);
  });
  it('alerts when the summary is missing, invalid or truncated', () => {
    expect(checkStoredForecastSummary(null, NOW)[0].message).toMatch(/missing/);
    expect(checkStoredForecastSummary({ version: 'v0' }, NOW)[0].message).toMatch(/invalid/);
    expect(checkStoredForecastSummary(stored(36000, undefined, { truncated: true }), NOW)[0].message).toMatch(/truncated/);
  });
});

describe('the writer is Supabase only', () => {
  it('the forecast summary builder has no BigQuery import or path', () => {
    for (const f of ['forecast-summary-builder.ts', 'forecast-summary-guard.ts', 'forecasts-summary.ts']) {
      const imports = readFileSync(join(__dirname, f), 'utf8').split('\n').filter((l) => /^\s*import\b|require\(/.test(l));
      expect(imports.join('\n')).not.toMatch(/bigquery/i);
    }
    // The route's forecast step builds only from Supabase (the award steps are separate and guarded on their own).
    const route = readFileSync(join(__dirname, '../../app/api/cron/seo-materialize/route.ts'), 'utf8');
    const step = route.slice(route.indexOf('async function forecasts()'), route.indexOf('const LOCK_KEY'));
    expect(step).toContain('buildForecastSummary(createClient(');
    expect(step).not.toMatch(/bigquery|getLatestAwards|getLargestAwards|liveBq/i);
  });
});

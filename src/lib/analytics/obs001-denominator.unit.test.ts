import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { applyObs001Denominator, isInObs001Denominator, notStaleOrFilter, OBS001_NOTICE_TYPES } from './obs001-denominator';
import { METHODOLOGY } from './observatory-methodology';

const NOW = new Date('2026-11-30T12:00:00Z');
const day = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();
const row = (o: Partial<Parameters<typeof isInObs001Denominator>[0]>) => ({
  active: true, notice_type: 'Solicitation', synced_at: day(-1), response_deadline: day(10), archive_date: null, ...o,
});

describe('OBS-001 v1.1 denominator', () => {
  it('counts open solicitations only (v1.0 counted every active notice type)', () => {
    expect(isInObs001Denominator(row({}), NOW)).toBe(true);
    expect(isInObs001Denominator(row({ notice_type: 'Combined Synopsis/Solicitation' }), NOW)).toBe(true);
    for (const t of ['Sources Sought', 'Special Notice', 'Presolicitation', 'Award Notice', null]) {
      expect(isInObs001Denominator(row({ notice_type: t }), NOW)).toBe(false);
    }
    expect(isInObs001Denominator(row({ active: false }), NOW)).toBe(false);
  });
  it('excludes exactly what the stale cleanup would deactivate, and nothing it would keep', () => {
    // Not re-synced for 8 days, deadline and archive past or absent → the cron would deactivate it.
    expect(isInObs001Denominator(row({ synced_at: day(-8), response_deadline: day(-1), archive_date: null }), NOW)).toBe(false);
    expect(isInObs001Denominator(row({ synced_at: day(-8), response_deadline: null, archive_date: day(-2) }), NOW)).toBe(false);
    // Kept: recently re-synced, or a deadline / archive date still in the future, or never stamped.
    expect(isInObs001Denominator(row({ synced_at: day(-3), response_deadline: day(-1) }), NOW)).toBe(true);
    expect(isInObs001Denominator(row({ synced_at: day(-8), response_deadline: day(2) }), NOW)).toBe(true);
    expect(isInObs001Denominator(row({ synced_at: day(-8), response_deadline: day(-1), archive_date: day(5) }), NOW)).toBe(true);
    expect(isInObs001Denominator(row({ synced_at: null, response_deadline: day(-30) }), NOW)).toBe(true);
  });
  it('the PostgREST filter is the same rule', () => {
    const calls: Array<[string, unknown]> = [];
    const q = { eq: (c: string, v: unknown) => { calls.push([`eq:${c}`, v]); return q; }, in: (c: string, v: unknown) => { calls.push([`in:${c}`, v]); return q; }, or: (f: string) => { calls.push(['or', f]); return q; } };
    applyObs001Denominator(q, NOW);
    expect(calls).toEqual([
      ['eq:active', true],
      ['in:notice_type', [...OBS001_NOTICE_TYPES]],
      ['or', `synced_at.is.null,synced_at.gte."${day(-7)}",response_deadline.gte."${NOW.toISOString()}",archive_date.gte."${NOW.toISOString()}"`],
    ]);
    expect(notStaleOrFilter(NOW)).toContain('synced_at.is.null');
  });
  it('every OBS-001 consumer imports the one definition (no local active-only denominator)', () => {
    for (const f of ['src/lib/analytics/observatory.ts', 'src/lib/analytics/sb-participation-benchmark.ts']) {
      expect(readFileSync(f, 'utf8')).toContain("from './obs001-denominator'");
    }
  });
  it('methodology is versioned v1.1 and states the solicitation-only, stale-excluded denominator', () => {
    const m = METHODOLOGY.sb_participation;
    expect(m.version).toBe('v1.1');
    expect(m.versionHistory.map((v) => v.version)).toEqual(['v1.0', 'v1.1']);
    expect(m.calculation).toContain('Combined Synopsis/Solicitation');
  });
});

describe('RES-003 v1.1 citations', () => {
  it('cites OBS-001 only (it computes nothing from the awarded mix)', async () => {
    const { PUBLICATIONS } = await import('./research-publications');
    const res = PUBLICATIONS.find((p) => p.id === 'RES-003')!;
    expect(res.citesMetrics).toEqual(['OBS-001']);
    expect(res.version).toBe('v1.1');
    const html = readFileSync('src/lib/analytics/sb-benchmark-html.ts', 'utf8');
    expect(html).not.toMatch(/chip cite">Cites OBS-002/);
    expect(html).not.toMatch(/\(OBS-001, OBS-002\)/);
  });
});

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

describe('RES-003 frozen edition (v1.1 only from an Eric-approved snapshot)', () => {
  const bench = { generatedAtNote: 'x', rows: [{ department: 'TEST DEPT', active: 100, withSetAside: 40, pct: 40 }], fleetActive: 100, fleetWithSetAside: 40, fleetPct: 40, agenciesRanked: 1, agenciesExcluded: 0, minActive: 30, error: null };
  const snap = (o: object = {}) => ({
    publication: 'RES-003' as const, edition: '2026', methodologyVersion: 'v1.1' as const, citesMetrics: ['OBS-001'], asOf: '2026-12-01T00:00:00Z',
    queryDefinition: { noticeTypes: ['Solicitation'], staleRule: 'x', minActive: 30, topN: 25 }, benchmark: bench, approvedBy: 'Eric', approvedOn: '2026-12-02', ...o,
  });

  it('no edition is registered yet, so the page stays on live v1.0', async () => {
    const { RES003_EDITIONS, approvedRes003Snapshot } = await import('./editions/res-003');
    expect(RES003_EDITIONS).toEqual([]);
    expect(approvedRes003Snapshot()).toBeNull();
  });
  it('an unapproved, failed or empty snapshot is never rendered; the newest approved one wins', async () => {
    const { approvedRes003Snapshot } = await import('./editions/res-003');
    expect(approvedRes003Snapshot([snap({ approvedBy: null })])).toBeNull();
    expect(approvedRes003Snapshot([snap({ benchmark: { ...bench, error: 'boom' } })])).toBeNull();
    expect(approvedRes003Snapshot([snap({ benchmark: { ...bench, rows: [] } })])).toBeNull();
    const newer = snap({ asOf: '2026-12-08T00:00:00Z' });
    expect(approvedRes003Snapshot([snap(), newer])).toBe(newer);
  });
  it('v1.0 renders exactly as before (cites OBS-002); v1.1 cites OBS-001 only and names the denominator', async () => {
    const { renderSbBenchmarkHtml } = await import('./sb-benchmark-html');
    const opts = { edition: '2026', version: 'v1.0', generatedDate: '2026-12-01', canonical: 'https://getmindy.ai/research/x' };
    const v10 = renderSbBenchmarkHtml(bench, opts);
    expect(v10).toContain('Cites OBS-002');
    // The live Observatory is on OBS-001 v1.1, so the v1.0 page names the version it rests on (Reviewer B).
    expect(v10).toContain('Cites OBS-001 v1.0');
    expect(v10).toContain('(OBS-001 v1.0, OBS-002)');
    expect(v10).toContain('regenerates from the current data each time it is loaded');
    expect(v10).toContain('we count all active solicitations');
    const v11 = renderSbBenchmarkHtml(bench, { ...opts, version: 'v1.1', methodology: 'v1.1' });
    expect(v11).not.toContain('Cites OBS-002');
    expect(v11).toContain('The Mindy Institute (OBS-001 v1.1).');
    expect(v11).toContain('Combined Synopsis/Solicitation');
    // A frozen edition never claims to regenerate on load.
    expect(v11).not.toContain('regenerates from the current data');
    expect(v11).toContain('Frozen edition: figures as of 2026-12-01');
    expect(v11).toContain('J&amp;A');
    expect(v11).toContain('any other notice type');
  });
  it('the live benchmark keeps the v1.0 population; v1.1 uses the shared denominator', async () => {
    const { computeSbBenchmark } = await import('./sb-participation-benchmark');
    const run = async (m: 'v1.0' | 'v1.1') => {
      const ops: string[] = [];
      const chain: Record<string, unknown> = {};
      const proxy: unknown = new Proxy(chain, {
        get(_t, prop: string) {
          if (prop === 'then') return (r: (v: unknown) => void) => r({ count: 50, data: [], error: null });
          return (...a: unknown[]) => { ops.push(`${prop}:${JSON.stringify(a[0])}`); return proxy; };
        },
      });
      await computeSbBenchmark({ from: () => proxy } as never, NOW.toISOString(), m);
      return ops;
    };
    expect((await run('v1.0')).some((o) => o.startsWith('in:"notice_type"'))).toBe(false);
    expect((await run('v1.1')).some((o) => o.startsWith('in:"notice_type"'))).toBe(true);
  });
});

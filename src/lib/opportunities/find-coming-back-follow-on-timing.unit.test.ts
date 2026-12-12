/**
 * find_opportunities: every Coming back row carries the compact follow_on_timing (no repeated copy per row), and the
 * host rules state the band notes and the sample once (rule 9: same window as get_expiring_contracts and the Map).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildFindPresentation, findOpportunities } from './find-opportunities';
import { FOLLOW_ON_TIMING_FIND_RULE, FOLLOW_ON_TIMING_RULE, FOLLOW_ON_TIMING_NOTES, compactRecompeteTiming, recompeteTiming } from '@/lib/recompete/recompete-timing';
import { FOLLOW_ON_OUTCOME_RULE } from '@/lib/recompete/follow-on-outcome';

type Row = Record<string, unknown>;
function fakeClient(tables: Record<string, Row[]>) {
  const make = (table: string) => {
    let head = false;
    const rows = tables[table] || [];
    const builder: Record<string, unknown> = {};
    const chain = () => builder;
    for (const m of ['select', 'or', 'eq', 'is', 'gt', 'lt', 'gte', 'lte', 'ilike', 'like', 'in', 'not', 'order', 'limit', 'range', 'neq', 'filter', 'contains', 'overlaps', 'match', 'textSearch']) {
      builder[m] = (...args: unknown[]) => {
        if (m === 'select' && (args[1] as { head?: boolean } | undefined)?.head) head = true;
        return chain();
      };
    }
    builder.then = (resolve: (v: unknown) => unknown) =>
      resolve(head ? { data: null, count: rows.length, error: null } : { data: rows, count: rows.length, error: null });
    return builder;
  };
  return { from: (t: string) => make(t) } as never;
}
const row = (piid: string, end: string): Row => ({
  contract_id: `CONT_AWD_${piid}`, piid, incumbent_name: `${piid} BUILDERS LLC`, incumbent_uei: null,
  awarding_agency: 'Department of Veterans Affairs', awarding_sub_agency: 'Department of Veterans Affairs',
  naics_code: '236220', naics_description: 'Commercial and Institutional Building Construction', psc_code: 'Y1DA', psc_description: null,
  description: 'hospital renovation construction', total_obligation: 1_000_000, potential_total_value: 1_000_000,
  period_of_performance_current_end: end, place_of_performance_state: 'FL', place_of_performance_city: null,
  set_aside_type: null, map_lat: 28.5, last_synced_at: null, recompete_likelihood: 'high', contract_type: 'DEFINITIVE CONTRACT',
});

// Date frozen; the window test also injects the same fixed now (scripts/audit-test-clock.mjs).
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('find_opportunities Coming back follow-on timing', () => {
  it('host rules carry the follow-on rule with every band note and the sample, once', () => {
    const rules = buildFindPresentation().host_rules;
    expect(rules.filter((r) => r === FOLLOW_ON_TIMING_FIND_RULE)).toHaveLength(1);
    for (const n of Object.values(FOLLOW_ON_TIMING_NOTES)) expect(FOLLOW_ON_TIMING_FIND_RULE).toContain(n);
    expect(FOLLOW_ON_TIMING_FIND_RULE).toMatch(/never a single date/);
    expect(FOLLOW_ON_TIMING_FIND_RULE).toMatch(/Never present it as the solicitation or re-bid date/);
    expect(buildFindPresentation(true).host_rules).toContain(FOLLOW_ON_TIMING_FIND_RULE);
  });

  it('each Coming back row carries follow_on_timing from its end date and today (ended rows: no short)', async () => {
    const res = await findOpportunities(
      { query: 'hospital renovation construction', agency: 'Department of Veterans Affairs', limit_per_horizon: 25 },
      { client: fakeClient({ sam_opportunities: [], recompete_opportunities: [row('NEAR', '2027-02-01'), row('MID', '2027-06-01'), row('FAR', '2028-01-15'), row('PAST', '2026-11-01')], agency_forecasts: [] }) },
    );
    const items = res.horizons.coming_back.items as Array<Record<string, unknown>>;
    const by = Object.fromEntries(items.map((i) => [i.piid, i.follow_on_timing]));
    expect(by.NEAR).toEqual({ band: 'near', window_start: '2027-02-01', window_end: '2027-02-01', short: 'Around Feb 2027', likely_extended: false });
    expect(by.MID).toEqual({ band: 'window', window_start: '2027-03-03', window_end: '2027-08-30', short: 'Mar 2027 \u2013 Aug 2027', likely_extended: false });
    expect(by.FAR).toEqual({ band: 'likely_extended', window_start: '2027-10-17', window_end: null, short: 'Oct 2027 or later', likely_extended: true });
    if (by.PAST !== undefined) expect(by.PAST).toMatchObject({ band: 'ended', short: null });
    for (const i of items) expect(i).not.toHaveProperty('follow_on_timing.note');
  });

  it('the host rules say nothing for a null or ended timing', () => {
    for (const r of [FOLLOW_ON_TIMING_FIND_RULE, FOLLOW_ON_TIMING_RULE]) expect(r).toContain('when follow_on_timing is null or its short is null');
    expect(FOLLOW_ON_TIMING_FIND_RULE).toContain('likely_extended}');
  });

  it('the compact shape has the window but no per-row copy', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    expect(compactRecompeteTiming(recompeteTiming('2027-06-01', now))).toEqual({
      band: 'window', window_start: '2027-03-03', window_end: '2027-08-30', short: 'Mar 2027 – Aug 2027', likely_extended: false,
    });
    expect(compactRecompeteTiming(recompeteTiming(null, now))).toBeNull();
  });
});

describe('find_opportunities Coming back follow_on_outcome (dark, #3153 guard)', () => {
  it('every Coming back row carries {status: "unknown"} while no source is verified, and the rule is stated once', async () => {
    const res = await findOpportunities(
      { query: 'hospital renovation construction', agency: 'Department of Veterans Affairs', limit_per_horizon: 25 },
      { client: fakeClient({ sam_opportunities: [], recompete_opportunities: [row('NEAR', '2027-02-01'), row('PAST', '2026-11-01')], agency_forecasts: [] }) },
    );
    const items = res.horizons.coming_back.items as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) expect(i.follow_on_outcome).toEqual({ status: 'unknown' });
    expect(buildFindPresentation().host_rules.filter((r) => r === FOLLOW_ON_OUTCOME_RULE)).toHaveLength(1);
  });
});

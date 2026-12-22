/**
 * The self-check probes are graded by jq predicates (`asserts` in probes.json), not by a model's reading of prose.
 * This pins that every check has a predicate that compiles, and that the predicates fail the shapes the self-fix
 * loop has actually caught (placeholder competitors, stale controls, $0 for unknown, a sample shrunk to the display
 * limit, a not-competed row ranked first).
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script shipped with the skill, no types
import { evalAssert, gradeProbe, loadProbes } from '../../../.claude/skills/mindy-self-improve/grade.mjs';

const probes: Array<{ id: string; checks: string[]; asserts: string[] }> = loadProbes(
  join(__dirname, '../../../.claude/skills/mindy-self-improve/probes.json'),
);
const byId = (id: string) => probes.find((p) => p.id === id)!;
const NOW = Date.parse('2025-06-15T12:00:00Z') / 1000;

describe('every probe check has a jq predicate', () => {
  it('one predicate per check, in order', () => {
    for (const p of probes) expect(p.asserts?.length, p.id).toBe(p.checks.length);
  });

  it('every predicate compiles', () => {
    for (const p of probes) {
      p.asserts.forEach((a, i) => {
        // Defining the predicate as a function compiles it without evaluating it.
        expect(() => execFileSync('jq', ['-n', '--argjson', 'now', '0', `def f: ${a}; true`], { stdio: 'pipe' }), `${p.id} #${i + 1}`).not.toThrow();
      });
    }
  });

  it('a predicate that cannot evaluate is UNGRADED, never PASS', () => {
    expect(evalAssert('.a.b | length > 0', { a: 'x' }, NOW)).toBe('UNGRADED');
  });
});

describe('the predicates fail what the self-fix loop caught', () => {
  it('report: a USAspending placeholder ranked as a competitor fails (#3518)', () => {
    const report = (names: string[]) => ({
      summary: { total_market: 1, total_market_basis: { window: 'FY2026' }, section_total_check: { same_window: true, exceeds_total: false } },
      sections: { top_agencies: [{ amount: 1 }], set_aside_gap: { total_obligated: 1 }, competition: { contractors: names.map((recipient_name) => ({ recipient_name })) } },
    });
    expect(gradeProbe(byId('report-army-484230'), report(['ACME LOGISTICS LLC']), NOW).map((r: { result: string }) => r.result)).toEqual(['PASS', 'PASS', 'PASS']);
    expect(gradeProbe(byId('report-army-484230'), report(['ACME LOGISTICS LLC', 'FOREIGN AWARDEES (UNDISCLOSED)']), NOW)[2].result).toBe('FAIL');
  });

  it('report: different periods must say "not comparable"', () => {
    const r = {
      summary: { total_market: 1, total_market_basis: { window: 'FY2026' }, section_total_check: { same_window: false, exceeds_total: true, note: 'different periods' } },
      sections: { top_agencies: [], set_aside_gap: {}, competition: { contractors: [] } },
    };
    expect(gradeProbe(byId('report-army-484230'), r, NOW)[1].result).toBe('FAIL');
  });

  it('lookup-open-control: biddability follows the deadline, so the control never goes stale', () => {
    const item = (deadline: string, status: string, not_biddable: boolean) => ({ items: [{ kind: 'RESOLVED_SOLICITATION', response_deadline: deadline, status, not_biddable }] });
    const p = byId('lookup-open-control');
    expect(gradeProbe(p, item('2025-07-01T21:00:00+00:00', 'open', false), NOW)[1].result).toBe('PASS');
    expect(gradeProbe(p, item('2025-07-01T21:00:00+00:00', 'open', true), NOW)[1].result).toBe('FAIL');
    expect(gradeProbe(p, item('2025-06-01T21:00:00+00:00', 'closed', true), NOW)[1].result).toBe('PASS');
    expect(gradeProbe(p, item('2025-06-01T21:00:00+00:00', 'open', false), NOW)[1].result).toBe('FAIL');
    // A notice deactivated before its deadline is closed (deriveSolicitationStatus): correct output, not a self-fix issue.
    for (const st of ['closed', 'archived']) {
      expect(gradeProbe(p, item('2025-07-01T21:00:00+00:00', st, true), NOW)[1].result, st).toBe('PASS');
      expect(gradeProbe(p, item('2025-07-01T21:00:00+00:00', st, false), NOW)[1].result, st).toBe('FAIL');
    }
    expect(gradeProbe(p, item('2025-07-01T21:00:00+00:00', 'unknown', true), NOW)[1].result).toBe('FAIL');
  });

  it('lookup-sam-link: an older notice must point at a newer version, never an earlier deadline', () => {
    const base = { intent: 'KNOWN_ID', items: [{ notice_id: 'old', identifiers: ['70RTAC26R00000007'], why_matched: ['exact_identifier'], response_deadline: '2025-06-14T19:00:00+00:00' }] };
    const withNewer = (d: string) => ({ ...base, items: [{ ...base.items[0], newer_version: { notice_id: 'new', response_deadline: d }, newer_version_note: 'newer' }] });
    const p = byId('lookup-sam-link');
    expect(gradeProbe(p, withNewer('2025-06-16T21:00:00+00:00'), NOW).map((r: { result: string }) => r.result)).toEqual(['PASS', 'PASS']);
    expect(gradeProbe(p, withNewer('2025-06-10T21:00:00+00:00'), NOW)[1].result).toBe('FAIL');
    expect(gradeProbe(p, base, NOW)[1].result).toBe('FAIL');
  });

  it('find: a not-competed row may not open Coming back while competed rows exist', () => {
    const find = (classes: string[]) => ({ horizons: { open_now: { status: 'grounded', items: [] }, coming_back: { status: 'grounded', items: classes.map((c) => ({ contract_id: 'x', competition: { class: c, label: 'Competed' } })) }, coming_soon: { status: 'empty', items: [] } } });
    const p = byId('find-cyber-army');
    expect(gradeProbe(p, find(['competed', 'not_competed']), NOW)[4].result).toBe('PASS');
    expect(gradeProbe(p, find(['not_competed', 'competed']), NOW)[4].result).toBe('FAIL');
    expect(gradeProbe(p, find(['not_competed', 'not_competed']), NOW)[4].result).toBe('PASS');
  });

  it('depth: the evaluated sample may not shrink to the display limit', () => {
    const depth = (sample: number, available: number) => ({ sample_size: sample, _meta: { businesses_available: available }, businesses: [{}, {}, {}] });
    const p = byId('depth-541512');
    expect(gradeProbe(p, depth(200, 200), NOW)[2].result).toBe('PASS');
    expect(gradeProbe(p, depth(3, 200), NOW)[2].result).toBe('FAIL');
  });

  it('spend: a sub-agency with no figure may not show $0', () => {
    const spend = (amounts: Array<number | null>) => ({ total_obligated: 100, set_aside_breakdown: [{ amount: 5 }], sub_agencies: amounts.map((amount) => ({ amount })) });
    const p = byId('spend-dhs');
    expect(gradeProbe(p, spend([90, null]), NOW)[1].result).toBe('PASS');
    expect(gradeProbe(p, spend([90, 0]), NOW)[1].result).toBe('FAIL');
    expect(gradeProbe(p, spend([]), NOW)[1].result).toBe('FAIL');
  });
});

describe('edge cases from review (Gemini 4 Neon at 550a8f3f)', () => {
  const r = (id: string, out: unknown) => gradeProbe(byId(id), out, NOW).map((x: { result: string }) => x.result);

  it('a "$0" string is never a positive amount (jq sorts strings above numbers)', () => {
    expect(r('spend-dhs', { total_obligated: '$0', set_aside_breakdown: [], sub_agencies: [{ amount: 1 }] })[0]).not.toBe('PASS');
    expect(r('spend-dhs', { total_obligated: 100, set_aside_breakdown: [], sub_agencies: [{ amount: '$0' }] })[1]).toBe('FAIL');
  });

  it('a bill with no versions has no source', () => {
    const doc = (versions: unknown[]) => ({ documents: [{ current_stage: 'INTRODUCED', latest_stored_action: { date: '2025-06-01' }, versions }], limitations: ['bill_text_not_held'] });
    expect(r('legislation-ndaa', doc([{ source_url: 'https://www.congress.gov/x' }]))[0]).toBe('PASS');
    expect(r('legislation-ndaa', doc([]))[0]).toBe('FAIL');
  });

  it('deadlines with a non-UTC offset are compared as instants', () => {
    // 08:00-05:00 is 13:00Z, after NOW (12:00Z): still open.
    const item = (d: string | null, status: string, nb: boolean) => ({ items: [{ kind: 'RESOLVED_SOLICITATION', response_deadline: d, status, not_biddable: nb }] });
    expect(r('lookup-open-control', item('2025-06-15T08:00:00-05:00', 'open', false))[1]).toBe('PASS');
    expect(r('lookup-open-control', item('2025-06-15T08:00:00.000+00:00', 'open', false))[1]).toBe('FAIL');
    expect(r('lookup-open-control', item(null, 'open', false))[1]).toBe('FAIL');
    expect(r('lookup-open-control', item('2025-06-01T00:00:00Z', 'open', true))[1]).toBe('FAIL');
  });

  it('a newer version must be a different notice with a real, later-or-equal deadline', () => {
    const base = { intent: 'KNOWN_ID', items: [{ notice_id: 'old', identifiers: ['70RTAC26R00000007'], why_matched: ['exact_identifier'], response_deadline: '2025-06-14T19:00:00+00:00' }] };
    const nv = (id: string, d: string | null) => ({ ...base, items: [{ ...base.items[0], newer_version: { notice_id: id, response_deadline: d }, newer_version_note: 'newer' }] });
    expect(r('lookup-sam-link', nv('new', '2025-06-14T16:00:00-04:00'))[1]).toBe('PASS'); // 20:00Z, later
    expect(r('lookup-sam-link', nv('new', '2025-06-14T14:00:00-04:00'))[1]).toBe('FAIL'); // 18:00Z, earlier
    expect(r('lookup-sam-link', nv('old', '2025-06-16T21:00:00+00:00'))[1]).toBe('FAIL'); // points at itself
    expect(r('lookup-sam-link', nv('new', null))[1]).toBe('FAIL');
  });

  it('withheld counts: a degraded read may not report an exact 0; a lower bound may be null', () => {
    const intel = (meta: Record<string, unknown>) => ({ agency: { painPoints: ['x (Source: GAO-27-1)'], priorities: ['y [LEGACY_MANUAL — provenance unavailable]'] }, _meta: meta });
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: 0 }))[1]).toBe('PASS');
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: 0, degraded: true }))[1]).toBe('FAIL');
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: 3, degraded: true, withheld_unsourced_lower_bound: true }))[1]).toBe('PASS');
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: null, degraded: true }))[1]).toBe('PASS');
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: null }))[1]).toBe('FAIL');
  });

  it('region: an unresolved token fails; a buying-office "…, FL" label with no place of performance passes', () => {
    const find = (unresolved: string[], item: Record<string, unknown>) => ({ query_summary: { region: { states: ['FL'], unresolved } }, horizons: { open_now: { items: [item] }, coming_back: { items: [] }, coming_soon: { items: [] } } });
    expect(r('find-janitorial-fl', find([], { place_of_performance_state: null, location_label: 'TYNDALL AFB, FL' })).slice(0, 2)).toEqual(['PASS', 'PASS']);
    expect(r('find-janitorial-fl', find(['Robins AFB'], { place_of_performance_state: 'FL' }))[1]).toBe('FAIL');
    expect(r('find-janitorial-fl', find([], { place_of_performance_state: 'GA' }))[0]).toBe('FAIL');
  });

  it('report: no contractors is not a pass, and "Not comparable" is matched case-insensitively', () => {
    const rep = (contractors: unknown[], note: string) => ({ summary: { total_market: 1, total_market_basis: { window: 'FY2026' }, section_total_check: { same_window: false, exceeds_total: true, note } }, sections: { top_agencies: [], competition: { contractors } } });
    expect(r('report-army-484230', rep([], 'Not comparable'))).toEqual(['PASS', 'PASS', 'FAIL']);
  });

  it('CLI: an input error exits 2, never 1 (a graded FAIL)', () => {
    const cli = join(__dirname, '../../../.claude/skills/mindy-self-improve/grade.mjs');
    const status = (args: string[]) => {
      try {
        execFileSync(process.execPath, [cli, ...args], { stdio: 'pipe' });
        return 0;
      } catch (e) {
        return (e as { status: number }).status;
      }
    };
    expect(status(['balance', '/nonexistent.json'])).toBe(2);
    expect(status(['no-such-probe', '/nonexistent.json'])).toBe(2);
    expect(status(['balance', cli, '--now', 'not-a-date'])).toBe(2);
  });
});

describe('edge cases from re-review (Gemini 4 Neon at 6cd2b34e)', () => {
  const r = (id: string, out: unknown) => gradeProbe(byId(id), out, NOW).map((x: { result: string }) => x.result);
  const exp = (n: number, total: unknown, reason?: string, limit?: unknown) => ({
    contracts: Array.from({ length: n }, () => ({})),
    queried: limit === undefined ? {} : { limit },
    _meta: {
      page: {
        offset: 0,
        limit: 25,
        returned: n,
        total,
        has_more: typeof total === 'number' && total > n,
        next_offset: typeof total === 'number' && total > n ? n : null,
      },
      ...(reason === undefined ? {} : { incomplete_reason: reason }),
    },
  });

  it('expiring: a page larger than a non-numeric limit fails', () => {
    expect(r('expiring-561720', exp(10, 10, undefined, 25))[3]).toBe('PASS');
    expect(r('expiring-561720', exp(50, 50, undefined, '10'))[3]).toBe('FAIL');
    expect(r('expiring-561720', exp(30, 30))[3]).toBe('FAIL');
  });

  it('expiring: a total below the rows on the page is fabricated, and an empty reason is no reason', () => {
    expect(r('expiring-561720', exp(10, 10))[2]).toBe('PASS');
    expect(r('expiring-561720', exp(10, 0))[2]).toBe('FAIL');
    expect(r('expiring-561720', exp(10, 40, 'more pages'))[2]).toBe('PASS');
    expect(r('expiring-561720', exp(10, 40, ''))[2]).toBe('FAIL');
    expect(r('expiring-561720', exp(10, null, 'count unavailable'))[2]).toBe('PASS');
  });

  it('expiring: a complete page whose rows are vehicle orders (contracts.length < total) passes without incomplete_reason', () => {
    // 3 DB rows on the page: 1 standalone contract, 1 vehicle order, 1 unresolved order. has_more=false, no reason.
    const complete = {
      contracts: [{}],
      expiring_orders_in_window: [{}],
      unresolved_orders: [{}],
      queried: { limit: 25 },
      _meta: { count: 1, total: 3, records_in_window: 3, page: { offset: 0, limit: 25, returned: 3, total: 3, has_more: false, next_offset: null } },
    };
    expect(r('expiring-561720', complete)[2]).toBe('PASS');
    const meta = complete._meta;
    const withPage = (page: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ ...complete, _meta: { ...meta, ...extra, page: { ...meta.page, ...page } } });
    // More matching rows remain: the producer must say so.
    expect(r('expiring-561720', withPage({ total: 10, has_more: true, next_offset: 3 }))[2]).toBe('FAIL');
    expect(r('expiring-561720', withPage({ total: 10, has_more: true, next_offset: 3 }, { incomplete_reason: 'returned records 1-3 of 10 matching' }))[2]).toBe('PASS');
    // has_more=true without a cursor cannot be paged.
    expect(r('expiring-561720', withPage({ total: 10, has_more: true, next_offset: null }, { incomplete_reason: 'more' }))[2]).toBe('FAIL');
    // A last page may not advertise a next offset, nor claim fewer matches than it returned.
    expect(r('expiring-561720', withPage({ next_offset: 3 }))[2]).toBe('FAIL');
    expect(r('expiring-561720', withPage({ total: 2 }))[2]).toBe('FAIL');
    // Missing completeness metadata is not a pass.
    expect(r('expiring-561720', { ...complete, _meta: { ...meta, page: { total: 3 } } })[2]).toBe('FAIL');
    expect(r('expiring-561720', { ...complete, _meta: { count: 1, total: 3 } })[2]).toBe('FAIL');
  });

  it('find: solicitation numbers that differ only by case or whitespace are duplicates', () => {
    const find = (nums: Array<string | null>) => ({ horizons: { open_now: { status: 'grounded', items: nums.map((solicitation_number) => ({ solicitation_number })) }, coming_back: { status: 'empty', items: [] }, coming_soon: { status: 'empty', items: [] } } });
    const p = byId('find-cyber-army');
    expect(gradeProbe(p, find(['W912L527QA003', 'W912L527QA004']), NOW)[5].result).toBe('PASS');
    expect(gradeProbe(p, find(['W912L527QA003', 'w912l527qa003']), NOW)[5].result).toBe('FAIL');
    expect(gradeProbe(p, find(['W912L527QA003', 'w912l527 qa003']), NOW)[5].result).toBe('FAIL');
    expect(gradeProbe(p, find(['W912L527QA003', 'W912L527QA003']), NOW)[5].result).toBe('FAIL');
    expect(gradeProbe(p, find(['W912L527QA003', null, null]), NOW)[5].result).toBe('PASS');
  });

  it('withheld: a degraded or lower-bound count must be positive', () => {
    const intel = (meta: Record<string, unknown>) => ({ agency: { painPoints: ['x (Source: GAO-27-1)'], priorities: ['y Source: z'] }, _meta: meta });
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: 0, degraded: true, withheld_unsourced_lower_bound: true }))[1]).toBe('FAIL');
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: 0, withheld_unsourced_lower_bound: true }))[1]).toBe('FAIL');
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: 51, degraded: false }))[1]).toBe('PASS');
  });

  it('citations: IG must be a word, not part of DIGITAL', () => {
    const intel = (pp: string) => ({ agency: { painPoints: [pp], priorities: ['Source: x'] }, _meta: { withheld_unsourced_pain_points: 0 } });
    expect(r('agency-intel-va', intel('backlog (Source: VA OIG report 25-01)'))[0]).toBe('PASS');
    expect(r('agency-intel-va', intel('backlog (Source: DIGITAL SERVICE blog)'))[0]).toBe('FAIL');
  });

  it('depth: an unknown award count may not carry a $0 total', () => {
    const depth = (b: Record<string, unknown>) => ({ small_status_unknown: 0, businesses: [b] });
    expect(r('depth-541512', depth({ awardCount: null, totalObligated: null }))[1]).toBe('PASS');
    expect(r('depth-541512', depth({ awardCount: null, totalObligated: 0 }))[1]).toBe('FAIL');
  });

  it('empty strings are not values', () => {
    const doc = (stage: string) => ({ documents: [{ current_stage: stage, latest_stored_action: { date: '2025-06-01' }, versions: [{ source_url: 'https://www.congress.gov/x' }] }], limitations: [] });
    expect(r('legislation-ndaa', doc('INTRODUCED'))[0]).toBe('PASS');
    expect(r('legislation-ndaa', doc(''))[0]).toBe('FAIL');
  });

  it('CLI: an unknown or malformed flag exits 2 instead of grading against the wall clock', () => {
    const cli = join(__dirname, '../../../.claude/skills/mindy-self-improve/grade.mjs');
    const status = (args: string[]) => {
      try {
        execFileSync(process.execPath, [cli, ...args], { stdio: 'pipe' });
        return 0;
      } catch (e) {
        return (e as { status: number }).status;
      }
    };
    const out = join(__dirname, '../../../.claude/skills/mindy-self-improve/probes.json');
    expect(status(['balance', out, '--now=2025-06-15T12:00:00Z'])).toBe(2);
    expect(status(['balance', out, '--date', '2025-06-15'])).toBe(2);
  });
});

describe('predicate-vs-producer mismatches (Gemini 4 Neon at 8b1a2138)', () => {
  const r = (id: string, out: unknown) => gradeProbe(byId(id), out, NOW).map((x: { result: string }) => x.result);

  const exp = (page: Record<string, unknown>, reason: string | undefined = 'more pages') => ({
    contracts: [{}],
    queried: { limit: 25 },
    _meta: { ...(reason === undefined ? {} : { incomplete_reason: reason }), page: { offset: 0, limit: 25, returned: 10, ...page } },
  });

  it('P2-1 expiring: has_more needs a cursor that advances past the rows returned and a total beyond it', () => {
    expect(r('expiring-561720', exp({ has_more: true, next_offset: 10, total: 40 }))[2]).toBe('PASS');
    expect(r('expiring-561720', exp({ has_more: true, next_offset: 10, total: null }))[2]).toBe('PASS');
    expect(r('expiring-561720', exp({ has_more: true, next_offset: 10, total: 0 }))[2]).toBe('FAIL');
    expect(r('expiring-561720', exp({ has_more: true, next_offset: 10, total: 10 }))[2]).toBe('FAIL');
    expect(r('expiring-561720', exp({ has_more: true, next_offset: 10, total: '40' }))[2]).toBe('FAIL');
    expect(r('expiring-561720', exp({ has_more: true, next_offset: 0, total: 40 }))[2]).toBe('FAIL');
    expect(r('expiring-561720', exp({ has_more: true, next_offset: 5, total: 40 }))[2]).toBe('FAIL');
  });

  const intel = (meta: Record<string, unknown>) => ({ agency: { painPoints: ['x (Source: GAO-27-1)'], priorities: ['Source: y'] }, _meta: meta });
  const nccs = (b: Record<string, unknown>, meta: Record<string, unknown> = {}) => ({
    presentation: { sections: { opportunity: { provenance_label: 'a' }, research: { provenance_label: 'b' }, emphasize: { provenance_label: 'c' } } },
    broader_agency_research_shows: { pain_points: ['x (Source: GAO-27-1)'], ...b },
    what_that_suggests_you_emphasize: { bullets: ['not a buyer fact'] },
    _meta: meta,
  });

  it('P2-2 withheld: a null count needs the degraded flag (producers never set the lower bound for null)', () => {
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: null, degraded: true }))[1]).toBe('PASS');
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: null, withheld_unsourced_lower_bound: true }))[1]).toBe('FAIL');
    expect(r('agency-intel-va', intel({ withheld_unsourced_pain_points: null }))[1]).toBe('FAIL');
    expect(r('understand-dhs-nccs', nccs({ withheld_unsourced: null }, { degraded: true }))[1]).toBe('PASS');
    expect(r('understand-dhs-nccs', nccs({ withheld_unsourced: null, status: 'unavailable' }))[1]).toBe('PASS');
    expect(r('understand-dhs-nccs', nccs({ withheld_unsourced: null, legacy_read_failed: true }))[1]).toBe('PASS');
    expect(r('understand-dhs-nccs', nccs({ withheld_unsourced: null, withheld_unsourced_lower_bound: true }))[1]).toBe('FAIL');
    expect(r('understand-dhs-nccs', nccs({ withheld_unsourced: null, status: 'degraded' }))[1]).toBe('FAIL');
    expect(r('understand-dhs-nccs', nccs({ withheld_unsourced: 0, legacy_read_failed: true }))[1]).toBe('FAIL');
    expect(r('understand-dhs-nccs', nccs({ withheld_unsourced: 4, status: 'unavailable' }))[1]).toBe('PASS');
    expect(r('understand-dhs-nccs', nccs({ withheld_unsourced: 0 }))[1]).toBe('PASS');
  });

  it('P2-3 report: exceeds_total must be a boolean; a true flag needs the note for its window', () => {
    const rep = (check: Record<string, unknown>, window: unknown = 'FY2026') => ({
      summary: { total_market: 1, total_market_basis: { window }, section_total_check: check },
      sections: { top_agencies: [], competition: { contractors: [{ recipient_name: 'ACME LLC' }] } },
    });
    const g = (check: Record<string, unknown>, window?: unknown) => r('report-army-484230', rep(check, window))[1];
    expect(g({ same_window: true })).toBe('FAIL');
    expect(g({ same_window: true, exceeds_total: 'false' })).toBe('FAIL');
    expect(g({ same_window: true, exceeds_total: false })).toBe('PASS');
    expect(g({ same_window: false, exceeds_total: false })).toBe('PASS');
    expect(g({ same_window: true, exceeds_total: true })).toBe('FAIL');
    expect(g({ same_window: true, exceeds_total: true, note: 'Sections sum above the total; unverified' })).toBe('PASS');
    expect(g({ same_window: true, exceeds_total: true, note: 'sources disagree' })).toBe('PASS');
    expect(g({ same_window: true, exceeds_total: true, note: 'not comparable' })).toBe('FAIL');
    expect(g({ same_window: false, exceeds_total: true, note: 'Not comparable: different periods' })).toBe('PASS');
    expect(g({ same_window: false, exceeds_total: true, note: 'unverified' })).toBe('FAIL');
    expect(g({ same_window: true, exceeds_total: false }, '')).toBe('FAIL');
  });

  it('P2-4 citations: lowercase .gov hostnames count, DIGITAL still does not', () => {
    const pp = (text: string) => r('agency-intel-va', { ...intel({ withheld_unsourced_pain_points: 0 }), agency: { painPoints: [text], priorities: ['Source: y'] } })[0];
    for (const host of ['www.gao.gov', 'www.oig.dhs.gov', 'www.vaoig.gov', 'oversight.gov', 'gao.gov']) expect(pp(`backlog (Source: ${host})`), host).toBe('PASS');
    expect(pp('backlog (Source: GAO-27-1)')).toBe('PASS');
    expect(pp('backlog (Source: DIGITAL SERVICE blog)')).toBe('FAIL');
    expect(pp('backlog (Source: notgao.gov)')).toBe('FAIL');
    expect(pp('backlog (Source: example.com)')).toBe('FAIL');
    const nc = r('understand-dhs-nccs', { ...nccs({ withheld_unsourced: 0 }), broader_agency_research_shows: { pain_points: ['x (Source: www.oig.dhs.gov)'], withheld_unsourced: 0 } });
    expect(nc[1]).toBe('PASS');
  });

  it('P2-5 forecasts: only the producer unavailable state (unestablished coverage + unavailable result) passes with no forecasts', () => {
    const f = (meta: Record<string, unknown>, forecasts: unknown[] = []) => r('forecasts-dhs', { _meta: meta, forecasts })[0];
    expect(f({ coverage: 'unestablished', result_state: 'unavailable' })).toBe('PASS');
    expect(f({ coverage: 'unavailable' })).toBe('FAIL');
    expect(f({ coverage: 'unestablished' })).toBe('FAIL');
    expect(f({ result_state: 'unavailable' })).toBe('FAIL');
    expect(f({ grounded: true }, [{ agency: 'DHS', source_url: 'https://x' }])).toBe('PASS');
  });

  it('P3: an empty object, null, or error envelope is never a PASS on a vacuous predicate', () => {
    const cases: Array<[string, number[]]> = [
      ['find-cyber-army', [4, 5]],
      ['find-janitorial-fl', [1, 2]],
      ['expiring-561720', [3]],
      ['forecasts-dhs', [1]],
    ];
    for (const out of [{}, null, { error: 'upstream failed' }]) {
      for (const [id, idx] of cases) {
        const res = r(id, out);
        for (const i of idx) expect(res[i], `${id} #${i + 1} on ${JSON.stringify(out)}`).not.toBe('PASS');
      }
    }
    expect(r('find-cyber-army', { horizons: { open_now: { items: [] }, coming_back: { items: [] }, coming_soon: { items: [] } } }).slice(4, 6)).toEqual(['PASS', 'PASS']);
    expect(r('expiring-561720', { contracts: [], queried: {} })[3]).toBe('PASS');
    expect(r('forecasts-dhs', { _meta: {}, forecasts: [] })[1]).toBe('PASS');
  });

  it('P3 report: window must be a non-empty string', () => {
    const rep = (window: unknown) => ({ summary: { total_market: 1, total_market_basis: { window }, section_total_check: { same_window: true, exceeds_total: false } }, sections: { top_agencies: [], competition: { contractors: [] } } });
    expect(r('report-army-484230', rep('FY2026'))[1]).toBe('PASS');
    expect(r('report-army-484230', rep(''))[1]).toBe('FAIL');
    expect(r('report-army-484230', rep(null))[1]).toBe('FAIL');
  });
});

describe('correct output the predicates wrongly failed (Codex at d17093a4)', () => {
  const r = (id: string, out: unknown) => gradeProbe(byId(id), out, NOW).map((x: { result: string }) => x.result);
  const intel = (meta: Record<string, unknown>, agency: Record<string, unknown> = {}) => r('agency-intel-va', { agency: { painPoints: ['x (Source: GAO-27-1)'], priorities: ['Source: y'], ...agency }, _meta: meta });
  const nccs = (b: Record<string, unknown>, meta: Record<string, unknown> = {}) => r('understand-dhs-nccs', { broader_agency_research_shows: { pain_points: ['x (Source: GAO-27-1)'], ...b }, _meta: meta });

  it('spending or legislation degraded with the findings read: an exact 0 is measured; with the findings read failed it is not', () => {
    expect(intel({ withheld_unsourced_pain_points: 0, degraded: true, sourced_pain_points: 1 })[1]).toBe('PASS');
    expect(intel({ withheld_unsourced_pain_points: 0, degraded: true, sourced_pain_points: null })[1]).toBe('FAIL');
    expect(nccs({ withheld_unsourced: 0 }, { degraded: true })[1]).toBe('PASS');
    expect(nccs({ withheld_unsourced: 0, status: 'unavailable' }, { degraded: true })[1]).toBe('FAIL');
  });

  it('a claim that already carries its report number passes only when a structured citation backs it', () => {
    const cite = { document_number: 'GAO-27-123', source_url: 'https://www.gao.gov/products/gao-27-123' };
    const claim = ['GAO-27-123 found a backlog.'];
    const va = (c: unknown) => intel({ withheld_unsourced_pain_points: 0 }, { painPoints: claim, painPointCitations: c })[0];
    const dhs = (c: unknown) => nccs({ withheld_unsourced: 0, pain_points: claim, cited_findings: c })[1];
    for (const g of [va, dhs]) {
      expect(g([cite])).toBe('PASS');
      expect(g(undefined)).toBe('FAIL');
      expect(g([{ ...cite, document_number: 'GAO-27-999' }])).toBe('FAIL');
      expect(g([{ ...cite, document_number: '' }])).toBe('FAIL');
      expect(g([{ ...cite, source_url: 'https://example.com/gao' }])).toBe('FAIL');
    }
  });

  it('depth: a firm whose size is explicitly unknown needs no source; a stated size does (Codex at f750436f)', () => {
    const firm = (b: Record<string, unknown>) => r('depth-541512', { caveats: ['c'], data_as_of: '2025-06-01', small_status_unknown: 1, businesses: [{ sizeStatus: 'Y', sizeStatusSource: 'sam_entity_api' }, b] })[0];
    expect(firm({ sizeStatus: null, sizeStatusNaics: null, sizeStatusSource: null })).toBe('PASS');
    expect(firm({ sizeStatus: 'N', sizeStatusSource: null })).toBe('FAIL');
    expect(firm({ sizeStatusSource: null })).toBe('FAIL');
  });

  it('depth: a net de-obligation is a measured amount, a $0 beside real awards is not', () => {
    const firm = (totalObligated: number) => r('depth-541512', { small_status_unknown: 0, businesses: [{ awardCount: 2, totalObligated }] })[1];
    expect(firm(-50)).toBe('PASS');
    expect(firm(0)).toBe('FAIL');
  });

  it('spend: an unavailable set-aside bucket passes only when disclosed, and is never compared as zero (Codex at f750436f)', () => {
    const spend = (amounts: unknown[], incomplete_reason?: string) => r('spend-dhs', { total_obligated: 100, set_aside_breakdown: amounts.map((amount) => ({ amount })), sub_agencies: [{ amount: 1 }], _meta: { incomplete_reason } })[0];
    const why = 'Set-aside bucket 8(a) unavailable from USASpending';
    expect(spend([5, null], why)).toBe('PASS');
    expect(spend([5, null])).toBe('FAIL');
    expect(spend([5, null], '')).toBe('FAIL');
    expect(spend([60, 60, null], why)).toBe('FAIL');
    expect(spend([101, null], why)).toBe('FAIL');
    expect(spend(['5', null], why)).toBe('FAIL');
    expect(spend([null, null], why)).toBe('UNGRADED'); // nothing measured to compare
    expect(spend([])).toBe('UNGRADED'); // every bucket lost (Codex at dbcc60d1)
    expect(spend([], why)).toBe('UNGRADED');
    expect(spend([5, -2])).toBe('PASS'); // signed net of de-obligations
  });
});

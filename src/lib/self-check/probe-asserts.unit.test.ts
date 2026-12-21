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
      summary: { total_market: 1, total_market_basis: { window: 'FY2026' }, section_total_check: { same_window: true } },
      sections: { top_agencies: [{ amount: 1 }], set_aside_gap: { total_obligated: 1 }, competition: { contractors: names.map((recipient_name) => ({ recipient_name })) } },
    });
    expect(gradeProbe(byId('report-army-484230'), report(['ACME LOGISTICS LLC']), NOW).map((r: { result: string }) => r.result)).toEqual(['PASS', 'PASS', 'PASS']);
    expect(gradeProbe(byId('report-army-484230'), report(['ACME LOGISTICS LLC', 'FOREIGN AWARDEES (UNDISCLOSED)']), NOW)[2].result).toBe('FAIL');
  });

  it('report: different periods must say "not comparable"', () => {
    const r = {
      summary: { total_market: 1, total_market_basis: { window: 'FY2026' }, section_total_check: { same_window: false, note: 'different periods' } },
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
  });

  it('lookup-sam-link: an older notice must point at a newer version, never an earlier deadline', () => {
    const base = { intent: 'KNOWN_ID', items: [{ identifiers: ['70RTAC26R00000007'], why_matched: ['exact_identifier'], response_deadline: '2025-06-14T19:00:00+00:00' }] };
    const withNewer = (d: string) => ({ ...base, items: [{ ...base.items[0], newer_version: { response_deadline: d }, newer_version_note: 'newer' }] });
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

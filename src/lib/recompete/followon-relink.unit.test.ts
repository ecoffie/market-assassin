import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FindAnyResult } from './find-followon-any';
import type { FollowOnCandidate } from './followon-match';
import {
  applyWriteSet, attachNewLinkChecks, countOverwrites, LINK_SELECT, PARENT_SELECT, pickParent, PLAN_FORMAT, planRefusal, planRelink, publicRow, rollbackLines, seededSample, uniqueRunName, writeSetOf,
  type Finder, type RelinkParent, type RelinkRow, type RelinkWriter, type StoredLink,
} from './followon-relink';

const NOW = '2026-12-14T00:00:00.000Z';

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW)); });
afterAll(() => { vi.useRealTimers(); });

const parent = (piid: string, extra: Partial<RelinkParent> = {}): RelinkParent => ({
  contract_id: `CONT_AWD_${piid}`, piid, incumbent_name: 'ACME LLC', incumbent_uei: 'UEI111111111', naics_code: '541512', psc_code: 'D302',
  awarding_agency: 'Department of the Army', awarding_sub_agency: 'Department of the Army', awarding_office: 'ACC', description: 'IT SUPPORT',
  place_of_performance_state: 'VA', period_of_performance_start: '2021-01-01', period_of_performance_current_end: '2026-01-01',
  total_obligation: 5_000_000, potential_total_value: 5_000_000, data_source: 'usaspending-sync', ...extra,
});
const link = (piid: string, predecessor: string, extra: Partial<StoredLink> = {}): StoredLink => ({
  contract_id: `CONT_AWD_${piid}`, piid, predecessor_piid: predecessor, followon_captured_at: '2026-09-15 02:29:09+00',
  data_source: 'usaspending_followon', awarding_sub_agency: 'Department of the Army', period_of_performance_start: '2026-02-01', ...extra,
});
const award = (piid: string): FollowOnCandidate => ({
  piid, recipient_name: 'OTHER CO', recipient_uei: 'UEI222222222', start: '2026-02-01', end: '2031-01-31', amount: 9_000_000,
  description: 'IT SUPPORT', awarding_office: 'ACC', awarding_sub_agency: 'Department of the Army', place_state: 'VA', naics_code: '541512', psc_code: 'D302',
  source_url: `https://www.usaspending.gov/award/CONT_AWD_${piid}`,
});
const ok = (piid: string, outcome: 'kept' | 'lost' = 'kept'): FindAnyResult => ({ status: 'ok', outcome, award: award(piid), similarity: 0.6, family: outcome === 'kept' ? 'same_uei' : null, reasons: ['description 60%'], runner_up: null });
const unknown = (reason = 'no candidate award in the window'): FindAnyResult => ({ status: 'ok', outcome: 'unknown', award: null, similarity: null, family: null, reasons: [reason], runner_up: null });
const failed: FindAnyResult = { status: 'failed', error: 'HTTP 500' };
const finderOf = (answers: Record<string, FindAnyResult>): Finder => async (p) => answers[p.piid] ?? unknown();

describe('planRelink: per-row old vs new link', () => {
  it('classifies every stored link exactly once and the counts add up', async () => {
    const links = [
      link('K1', 'P-KEEP'), link('C1', 'P-CHANGE'), link('R1', 'P-REMOVE'), link('U1', 'P-NOPARENT'), link('F1', 'P-FAIL'),
    ];
    const parents = [parent('P-KEEP'), parent('P-CHANGE'), parent('P-REMOVE'), parent('P-FAIL')];
    const plan = await planRelink({
      links, parents, nowIso: NOW,
      find: finderOf({ 'P-KEEP': ok('K1'), 'P-CHANGE': ok('NEWAWARD1', 'lost'), 'P-REMOVE': unknown(), 'P-FAIL': failed }),
    });
    const by = Object.fromEntries(plan.rows.map((r) => [r.old_piid, r]));
    expect(by.K1).toMatchObject({ action: 'kept', new_piid: 'K1', new_row: null });
    expect(by.C1).toMatchObject({ action: 'changed', new_piid: 'NEWAWARD1', new_outcome: 'lost', reason_code: 'finder_names_different_award' });
    expect(by.C1.new_row).toMatchObject({ piid: 'NEWAWARD1', predecessor_piid: 'P-CHANGE', data_source: 'usaspending_followon_v2' });
    expect(by.R1).toMatchObject({ action: 'removed', new_piid: null, reason_code: 'no_confident_follow_on' });
    expect(by.U1).toMatchObject({ action: 'unresolved', reason_code: 'parent_not_in_table', new_row: null });
    expect(by.F1).toMatchObject({ action: 'lookup_failed', reason_code: 'usaspending_lookup_failed', new_row: null });
    const c = plan.counts;
    expect([c.kept, c.changed, c.removed, c.unresolved, c.lookup_failed]).toEqual([1, 1, 1, 1, 1]);
    expect(c.kept + c.changed + c.removed + c.unresolved + c.lookup_failed).toBe(c.links_total);
    expect(c.new_links_distinct).toBe(1);
  });

  it('an outage is never read as "no follow-on": a failed lookup does not remove the link', async () => {
    const plan = await planRelink({ links: [link('F1', 'P-FAIL')], parents: [parent('P-FAIL')], nowIso: NOW, find: finderOf({ 'P-FAIL': failed }) });
    expect(plan.counts).toMatchObject({ removed: 0, lookup_failed: 1 });
    const ws = writeSetOf(plan);
    expect(ws.clears).toEqual([]);
    expect(ws.upserts).toEqual([]);
  });

  it('a search too large to read whole gets its own code, apart from an outage', async () => {
    const plan = await planRelink({
      links: [link('F1', 'P-BIG')], parents: [parent('P-BIG')], nowIso: NOW,
      find: finderOf({ 'P-BIG': { status: 'failed', error: 'USAspending search: incomplete candidate pool' } }),
    });
    expect(plan.rows[0]).toMatchObject({ action: 'lookup_failed', reason_code: 'candidate_pool_too_large' });
  });

  it('names why a parent has no follow-on: a one-time parts order and a missing end date have their own reason codes', async () => {
    const plan = await planRelink({
      links: [link('A1', 'P-PARTS'), link('B1', 'P-NOEND')], nowIso: NOW,
      parents: [parent('P-PARTS'), parent('P-NOEND')],
      find: finderOf({ 'P-PARTS': unknown('one-time parts order (product PSC 5305): re-orders have no follow-on'), 'P-NOEND': unknown('parent has no end date') }),
    });
    expect(plan.reason_codes).toMatchObject({ 'removed:one_time_parts_order': 1, 'removed:parent_has_no_end_date': 1 });
  });

  it('two stored links for one parent: the one the finder confirms is kept, the other is removed', async () => {
    const plan = await planRelink({
      links: [link('A1', 'PARENT-X1', { period_of_performance_start: '2026-02-01' }), link('B1', 'PARENT-X1', { period_of_performance_start: '2026-03-01' })],
      parents: [parent('PARENT-X1')], nowIso: NOW, find: finderOf({ 'PARENT-X1': ok('B1') }),
    });
    expect(plan.rows.map((r) => [r.old_piid, r.action, r.reason_code])).toEqual([
      ['A1', 'removed', 'another_stored_link_is_confirmed'], ['B1', 'kept', 'finder_confirms_stored_link'],
    ]);
  });

  it('two stored links for one parent and neither confirmed: the earlier one is changed, the other removed, one new award', async () => {
    const plan = await planRelink({
      links: [link('A1', 'PARENT-X1', { period_of_performance_start: '2026-02-01' }), link('B1', 'PARENT-X1', { period_of_performance_start: '2026-03-01' })],
      parents: [parent('PARENT-X1')], nowIso: NOW, find: finderOf({ 'PARENT-X1': ok('NEWAWARD9') }),
    });
    expect(plan.rows.map((r) => [r.old_piid, r.action])).toEqual([['A1', 'changed'], ['B1', 'removed']]);
    expect(plan.counts.new_links_distinct).toBe(1);
    expect(writeSetOf(plan).upserts).toHaveLength(1);
    expect(writeSetOf(plan).clears.map((c) => c.contract_id)).toEqual(['CONT_AWD_A1', 'CONT_AWD_B1']);
  });

  it('matches PIIDs ignoring case and punctuation, and calls the finder once per parent', async () => {
    const calls: string[] = [];
    const plan = await planRelink({
      links: [link('abc-123', 'p 1')], parents: [parent('P1')], nowIso: NOW,
      find: async (p) => { calls.push(p.piid); return ok('ABC123'); },
    });
    expect(plan.rows[0].action).toBe('kept');
    expect(calls).toEqual(['P1']);
  });

  it('prefers a real parent row over a captured follow-on row that shares its PIID', () => {
    const real = parent('P1', { contract_id: 'REAL', data_source: 'usaspending-sync' });
    const captured = parent('P1', { contract_id: 'CAPT', data_source: 'usaspending_followon', period_of_performance_current_end: '2030-01-01' });
    expect(pickParent('p1', [captured, real])?.contract_id).toBe('REAL');
    expect(pickParent('p1', [real], new Set(['REAL']))).toBeNull();
  });
});

describe('planRelink: newly linked is measured on a sample and never invented', () => {
  it('counts newly linked / still unlinked on the sample, and reports not examined as null, never 0', async () => {
    const find = finderOf({ 'UNLINKED-HIT': ok('NEWAWARD3'), 'U-MISS': unknown() });
    const without = await planRelink({ links: [], parents: [], nowIso: NOW, find });
    expect(without.counts).toMatchObject({ newly_linked: null, still_unlinked: null, unlinked_examined: null, unlinked_population: null });

    const withSample = await planRelink({
      links: [link('K1', 'P-KEEP')], parents: [parent('P-KEEP')], nowIso: NOW,
      unlinked: [parent('UNLINKED-HIT'), parent('U-MISS'), parent('P-KEEP', { contract_id: 'DUP' })], unlinkedPopulation: 67_007,
      find: finderOf({ 'P-KEEP': ok('K1'), 'UNLINKED-HIT': ok('NEWAWARD3'), 'U-MISS': unknown() }),
    });
    expect(withSample.counts).toMatchObject({ newly_linked: 1, still_unlinked: 1, unlinked_examined: 2, unlinked_population: 67_007, kept: 1 });
    expect(withSample.rows.find((r) => r.action === 'newly_linked')).toMatchObject({ contract_id: null, parent_piid: 'UNLINKED-HIT', new_piid: 'NEWAWARD3' });
    expect(writeSetOf(withSample).upserts.map((u) => u.piid)).toEqual(['NEWAWARD3']);
  });
});

describe('writes: nothing is written unless a plan is applied, and only what the plan holds', () => {
  const recorder = () => {
    const calls: string[] = [];
    const w: RelinkWriter = {
      upsertFollowOn: async (r) => { calls.push(`upsert ${r.piid}`); },
      clearLink: async (id, pred) => { calls.push(`clear ${id} ${pred}`); return !id.endsWith('STALE'); },
      readRows: async () => { calls.push('read'); return []; },
    };
    return { calls, w };
  };

  it('a plan is plain data: it survives a JSON round trip and the write set computed from either copy is the same', async () => {
    const plan = await planRelink({ links: [link('C1', 'PARENT-C1'), link('R1', 'P-R')], parents: [parent('PARENT-C1'), parent('P-R')], nowIso: NOW, find: finderOf({ 'PARENT-C1': ok('NEWAWARD1'), 'P-R': unknown() }) });
    const revived = JSON.parse(JSON.stringify(plan)) as typeof plan;
    expect(writeSetOf(revived)).toEqual(writeSetOf(plan));
    expect(writeSetOf(plan).upserts).toHaveLength(1);
  });

  it('the write set is upserts for changed and newly linked, clears for changed and removed, and nothing for kept / unresolved / failed', async () => {
    const plan = await planRelink({
      links: [link('K1', 'P-K'), link('C1', 'PARENT-C1'), link('R1', 'P-R'), link('U1', 'P-U'), link('F1', 'P-F')],
      parents: [parent('P-K'), parent('PARENT-C1'), parent('P-R'), parent('P-F')],
      unlinked: [parent('UNLINKED-HIT')], nowIso: NOW,
      find: finderOf({ 'P-K': ok('K1'), 'PARENT-C1': ok('NEWAWARD1'), 'P-R': unknown(), 'P-F': failed, 'UNLINKED-HIT': ok('NEWAWARD2') }),
    });
    const ws = writeSetOf(plan);
    expect(ws.upserts.map((u) => u.piid).sort()).toEqual(['NEWAWARD1', 'NEWAWARD2']);
    expect(ws.clears.map((c) => c.contract_id).sort()).toEqual(['CONT_AWD_C1', 'CONT_AWD_R1']);
    expect(ws.held_back_suspect).toBe(0);
    const { calls, w } = recorder();
    expect(await applyWriteSet(ws, w)).toEqual({ upserted: 2, cleared: 2, clear_skipped: 0 });
    expect(calls).toHaveLength(4);
  });

  it('a clear is a compare-and-set: a row that changed since the plan is skipped and counted, not overwritten', async () => {
    const { w } = recorder();
    const r = await applyWriteSet({ upserts: [], held_back_suspect: 0, held_back_owned: 0, clears: [{ contract_id: 'X_STALE', expected_predecessor: 'P', old_followon_captured_at: null }, { contract_id: 'Y', expected_predecessor: 'P', old_followon_captured_at: null }] }, w);
    expect(r).toEqual({ upserted: 0, cleared: 1, clear_skipped: 1 });
  });
});

describe('validation of the proposed new links', () => {
  it('a new link that starts long before the parent ended is flagged, held back from the write set, and its old link is left alone', async () => {
    const early = { ...award('NEWAWARD1'), start: '2024-01-01' };
    const find: Finder = async () => ({ status: 'ok', outcome: 'kept', award: early, similarity: 0.7, family: 'same_uei', reasons: ['x'], runner_up: null });
    const plan = await planRelink({ links: [link('C1', 'PARENT-C1')], parents: [parent('PARENT-C1')], nowIso: NOW, find });
    expect(plan.rows[0]).toMatchObject({ action: 'changed', new_link_verdict: 'suspect' });
    expect(plan.rows[0].new_link_checks?.starts_after_parent_end).toBe('fail');
    expect(plan.new_link_validation).toMatchObject({ proposed: 1, suspect: 1, consistent: 0 });
    expect(plan.new_link_validation.fails.starts_after_parent_end).toBe(1);
    expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [], held_back_suspect: 1 });
  });

  it('a clean new link is consistent and written', async () => {
    const one = await planRelink({ links: [link('C1', 'PARENT-C1')], parents: [parent('PARENT-C1')], nowIso: NOW, find: finderOf({ 'PARENT-C1': ok('NEWAWARD1') }) });
    expect(one.rows[0].new_link_verdict).toBe('consistent');
    expect(writeSetOf(one).upserts).toHaveLength(1);
  });

  describe('one award can follow only one parent', () => {
    const better = (piid: string, similarity: number): FindAnyResult => ({ ...ok(piid), similarity });

    it('the better match keeps the award; the other stored link is removed, never written as a duplicate', async () => {
      const plan = await planRelink({
        links: [link('C1', 'PARENT-A1'), link('C2', 'PARENT-B1')], parents: [parent('PARENT-A1'), parent('PARENT-B1')], nowIso: NOW,
        find: finderOf({ 'PARENT-A1': better('SAMEAWARD', 0.4), 'PARENT-B1': better('SAMEAWARD', 0.7) }),
      });
      const by = Object.fromEntries(plan.rows.map((r) => [r.parent_piid, r]));
      expect(by['PARENT-B1']).toMatchObject({ action: 'changed', new_piid: 'SAMEAWARD' });
      expect(by['PARENT-A1']).toMatchObject({ action: 'removed', new_piid: null, new_row: null, reason_code: 'award_claimed_by_better_parent' });
      expect(plan.new_link_validation.fails.not_duplicate).toBe(0);
      expect(plan.counts.new_links_distinct).toBe(1);
      expect(writeSetOf(plan).upserts).toHaveLength(1);
    });

    it('an existing stored link wins a tie, then the lower parent PIID', async () => {
      const tie = await planRelink({
        links: [link('SAMEAWARD', 'PARENT-B1'), link('C2', 'PARENT-A1')], parents: [parent('PARENT-A1'), parent('PARENT-B1')], nowIso: NOW,
        find: finderOf({ 'PARENT-A1': better('SAMEAWARD', 0.5), 'PARENT-B1': better('SAMEAWARD', 0.5) }),
      });
      const by = Object.fromEntries(tie.rows.map((r) => [r.parent_piid, r]));
      expect(by['PARENT-B1']).toMatchObject({ action: 'kept' });
      expect(by['PARENT-A1']).toMatchObject({ action: 'removed', reason_code: 'award_claimed_by_better_parent' });
    });

    it('an unlinked parent that loses the claim stays unlinked', async () => {
      const plan = await planRelink({
        links: [link('C1', 'PARENT-A1')], parents: [parent('PARENT-A1')], unlinked: [parent('PARENT-U1')], nowIso: NOW,
        find: finderOf({ 'PARENT-A1': better('SAMEAWARD', 0.8), 'PARENT-U1': better('SAMEAWARD', 0.3) }),
      });
      expect(plan.rows.find((r) => r.action === 'still_unlinked')).toMatchObject({ parent_piid: 'PARENT-U1', new_piid: null, reason_code: 'award_claimed_by_better_parent' });
      expect(plan.counts.newly_linked).toBe(0);
    });
  });

  describe('same_sub_agency compares the award, not the parent copied onto it', () => {
    const fromAgency = (piid: string, subAgency: string | null): FindAnyResult => ({ ...ok(piid), award: { ...award(piid), awarding_sub_agency: subAgency } });
    const planFor = (subAgency: string | null) => planRelink({
      links: [link('C1', 'PARENT-C1')], parents: [parent('PARENT-C1')], nowIso: NOW, find: finderOf({ 'PARENT-C1': fromAgency('NEWAWARD1', subAgency) }),
    });

    it('a Navy award for an Army parent is not consistent: it fails the check, is suspect, and is held back from the write set', async () => {
      const plan = await planFor('Department of the Navy');
      expect(plan.rows[0].new_row?.awarding_sub_agency).toBe('Department of the Army');
      expect(plan.rows[0].new_link_checks?.same_sub_agency).toBe('fail');
      expect(plan.rows[0].new_link_verdict).toBe('suspect');
      expect(plan.new_link_validation).toMatchObject({ proposed: 1, suspect: 1, consistent: 0 });
      expect(plan.new_link_validation.fails.same_sub_agency).toBe(1);
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [], held_back_suspect: 1 });
    });

    it('the same sub-agency (case and punctuation aside) is consistent and written', async () => {
      const plan = await planFor('DEPARTMENT OF THE ARMY');
      expect(plan.rows[0].new_link_checks?.same_sub_agency).toBe('pass');
      expect(plan.rows[0].new_link_verdict).toBe('consistent');
      expect(writeSetOf(plan).upserts).toHaveLength(1);
    });

    it('an award with no reported sub-agency is unknown, never a pass', async () => {
      const plan = await planFor(null);
      expect(plan.rows[0].new_link_checks?.same_sub_agency).toBe('unknown');
      expect(plan.rows[0].new_link_verdict).toBe('unchecked');
    });

    it('a newly linked parent is checked the same way', async () => {
      const plan = await planRelink({ links: [], parents: [], unlinked: [parent('PARENT-U1')], nowIso: NOW, find: finderOf({ 'PARENT-U1': fromAgency('NEWAWARD1', 'Department of the Navy') }) });
      expect(plan.rows[0]).toMatchObject({ action: 'newly_linked', new_link_verdict: 'suspect' });
      expect(plan.rows[0].new_link_checks?.same_sub_agency).toBe('fail');
    });
  });

  describe('a stored link left in place still owns its award', () => {
    it('a lookup_failed link owns its award: another parent proposing it is blocked, and nothing is written for either', async () => {
      const plan = await planRelink({
        links: [link('NEWAWARD1', 'PARENT-1'), link('OLD2', 'PARENT-2')], parents: [parent('PARENT-1'), parent('PARENT-2')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('NEWAWARD1') }),
      });
      const by = Object.fromEntries(plan.rows.map((r) => [r.parent_piid, r]));
      expect(by['PARENT-1']).toMatchObject({ action: 'lookup_failed', old_piid: 'NEWAWARD1' });
      expect(by['PARENT-2']).toMatchObject({ action: 'unresolved', old_piid: 'OLD2', new_piid: null, new_row: null, reason_code: 'award_owned_by_unresolved_link' });
      expect(by['PARENT-2'].new_link_verdict).toBeUndefined();
      expect(plan.counts).toMatchObject({ changed: 0, lookup_failed: 1, unresolved: 1, new_links_distinct: 0 });
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [] });
    });

    it('an unresolved link (parent not in the table) owns its award too', async () => {
      const plan = await planRelink({
        links: [link('NEWAWARD1', 'PARENT-GONE'), link('OLD2', 'PARENT-2')], parents: [parent('PARENT-2')], nowIso: NOW,
        find: finderOf({ 'PARENT-2': ok('NEWAWARD1') }),
      });
      const by = Object.fromEntries(plan.rows.map((r) => [r.parent_piid, r]));
      expect(by['PARENT-GONE']).toMatchObject({ action: 'unresolved', reason_code: 'parent_not_in_table' });
      expect(by['PARENT-2']).toMatchObject({ action: 'unresolved', reason_code: 'award_owned_by_unresolved_link', new_row: null });
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [] });
    });

    it('matches the owned award ignoring case and punctuation', async () => {
      const plan = await planRelink({
        links: [link('new-award-1', 'PARENT-1'), link('OLD2', 'PARENT-2')], parents: [parent('PARENT-1'), parent('PARENT-2')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('NEWAWARD1') }),
      });
      expect(plan.rows.find((r) => r.parent_piid === 'PARENT-2')).toMatchObject({ action: 'unresolved', reason_code: 'award_owned_by_unresolved_link' });
    });

    it('an unlinked parent that would take the owned award stays unlinked', async () => {
      const plan = await planRelink({
        links: [link('NEWAWARD1', 'PARENT-1')], parents: [parent('PARENT-1')], unlinked: [parent('PARENT-U1')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-U1': ok('NEWAWARD1') }),
      });
      expect(plan.rows.find((r) => r.parent_piid === 'PARENT-U1')).toMatchObject({ action: 'still_unlinked', new_piid: null, new_row: null, reason_code: 'award_owned_by_unresolved_link' });
      expect(plan.counts.newly_linked).toBe(0);
      expect(writeSetOf(plan).upserts).toEqual([]);
    });

    it('a blocked change leaves the parent\'s second stored link alone too (it was only to be cleared because of the replacement)', async () => {
      const plan = await planRelink({
        links: [link('NEWAWARD1', 'PARENT-1'), link('OLD2', 'PARENT-2'), link('OLD3', 'PARENT-2', { period_of_performance_start: '2026-03-01' })],
        parents: [parent('PARENT-1'), parent('PARENT-2')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('NEWAWARD1') }),
      });
      expect(plan.rows.filter((r) => r.parent_piid === 'PARENT-2').map((r) => r.action)).toEqual(['unresolved', 'unresolved']);
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [] });
    });

    it('an unrelated award is unaffected by a lookup_failed link', async () => {
      const plan = await planRelink({
        links: [link('OLDAWARD1', 'PARENT-1'), link('OLD2', 'PARENT-2')], parents: [parent('PARENT-1'), parent('PARENT-2')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('NEWAWARD2') }),
      });
      expect(plan.rows.find((r) => r.parent_piid === 'PARENT-2')).toMatchObject({ action: 'changed', new_piid: 'NEWAWARD2' });
      expect(writeSetOf(plan).upserts).toHaveLength(1);
    });
  });
});

describe('ownership of awards left as stored, held-back proposals, and a fail-closed write set', () => {
  const cont = (piid: string) => `CONT_AWD_${piid}`;
  const early = (piid: string, extra: Partial<FollowOnCandidate> = {}): FindAnyResult => ({ ...ok(piid), award: { ...award(piid), start: '2024-01-01', ...extra } });
  const by = (rows: RelinkRow[]) => Object.fromEntries(rows.map((r) => [r.parent_piid, r]));

  describe('ownership is transitive', () => {
    it('a parent blocked because its proposal is owned also owns ITS stored award: a third parent cannot take it', async () => {
      const plan = await planRelink({
        links: [link('AWARD-1', 'PARENT-1'), link('AWARD-2', 'PARENT-2'), link('AWARD-3', 'PARENT-3')],
        parents: [parent('PARENT-1'), parent('PARENT-2'), parent('PARENT-3')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('AWARD-1'), 'PARENT-3': ok('AWARD-2') }),
      });
      const r = by(plan.rows);
      expect(r['PARENT-1']).toMatchObject({ action: 'lookup_failed' });
      expect(r['PARENT-2']).toMatchObject({ action: 'unresolved', reason_code: 'award_owned_by_unresolved_link', new_row: null });
      expect(r['PARENT-3']).toMatchObject({ action: 'unresolved', reason_code: 'award_owned_by_unresolved_link', new_row: null });
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [] });
      expect(plan.counts.new_links_distinct).toBe(0);
    });

    it('an unlinked parent at the end of the chain stays unlinked', async () => {
      const plan = await planRelink({
        links: [link('AWARD-1', 'PARENT-1'), link('AWARD-2', 'PARENT-2')], parents: [parent('PARENT-1'), parent('PARENT-2')], unlinked: [parent('PARENT-U')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('AWARD-1'), 'PARENT-U': ok('AWARD-2') }),
      });
      expect(by(plan.rows)['PARENT-U']).toMatchObject({ action: 'still_unlinked', reason_code: 'award_owned_by_unresolved_link' });
      expect(writeSetOf(plan).upserts).toEqual([]);
    });

    it('the reverted second stored link of a blocked parent is reserved too', async () => {
      const plan = await planRelink({
        links: [link('AWARD-1', 'PARENT-1'), link('AWARD-2', 'PARENT-2'), link('AWARD-2B', 'PARENT-2', { period_of_performance_start: '2026-03-01' }), link('AWARD-3', 'PARENT-3')],
        parents: [parent('PARENT-1'), parent('PARENT-2'), parent('PARENT-3')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('AWARD-1'), 'PARENT-3': ok('AWARD-2B') }),
      });
      expect(plan.rows.find((x) => x.parent_piid === 'PARENT-3')).toMatchObject({ action: 'unresolved', reason_code: 'award_owned_by_unresolved_link' });
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [] });
    });

    it('a legacy link with a null or corrupt PIID owns its award by contract_id', async () => {
      const plan = await planRelink({
        links: [link('X', 'PARENT-1', { piid: null, contract_id: cont('NEWAWARD1') }), link('OLD2', 'PARENT-2')], parents: [parent('PARENT-1'), parent('PARENT-2')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('NEWAWARD1') }),
      });
      expect(by(plan.rows)['PARENT-2']).toMatchObject({ action: 'unresolved', reason_code: 'award_owned_by_unresolved_link' });
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [] });
    });

    it('a stored link with an empty normalised PIID reserves nothing', async () => {
      const plan = await planRelink({
        links: [link('X', 'PARENT-1', { piid: '--' }), link('OLD2', 'PARENT-2')], parents: [parent('PARENT-1'), parent('PARENT-2')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': failed, 'PARENT-2': ok('NEWAWARD1') }),
      });
      expect(by(plan.rows)['PARENT-2']).toMatchObject({ action: 'changed', new_piid: 'NEWAWARD1' });
    });

    it('the duplicate check counts every claim on an award, not only the proposals', () => {
      const base = { contract_id: 'C', old_piid: null, old_data_source: null, old_followon_captured_at: null, parent_contract_id: null, awarding_sub_agency: null, new_outcome: null, reason_code: '', reason: '', similarity: null, family: null } as const;
      const newRow = (piid: string) => ({ contract_id: cont(piid), piid, data_source: 'usaspending_followon_v2', incumbent_uei: null, awarding_sub_agency: null, naics_code: null, psc_code: null, period_of_performance_start: null }) as unknown as RelinkRow['new_row'];
      const kept: RelinkRow = { ...base, action: 'kept', parent_piid: 'PARENT-1', old_piid: 'AWARD-X', new_piid: 'AWARD-X', new_row: null };
      const proposal: RelinkRow = { ...base, action: 'newly_linked', parent_piid: 'PARENT-2', new_piid: 'AWARD-X', new_row: newRow('AWARD-X') };
      attachNewLinkChecks([kept, proposal], new Map());
      expect(proposal.new_link_checks?.not_duplicate).toBe('fail');
      expect(proposal.new_link_verdict).toBe('suspect');
    });
  });

  describe('a proposal held back as suspect leaves its parent as stored, end to end', () => {
    it('its second stored link is not cleared', async () => {
      const plan = await planRelink({
        links: [link('OLD1', 'PARENT-1'), link('OLD2', 'PARENT-1', { period_of_performance_start: '2026-03-01' })], parents: [parent('PARENT-1')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': early('NEWAWARD1') }),
      });
      expect(plan.rows.find((x) => x.old_piid === 'OLD1')).toMatchObject({ action: 'changed', new_link_verdict: 'suspect' });
      expect(plan.rows.find((x) => x.old_piid === 'OLD2')).toMatchObject({ action: 'unresolved' });
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [], held_back_suspect: 1 });
    });

    it('writeSetOf alone also keeps the second link when the plan file says removed (defence in depth)', async () => {
      const plan = await planRelink({
        links: [link('OLD1', 'PARENT-1'), link('OLD2', 'PARENT-1', { period_of_performance_start: '2026-03-01' })], parents: [parent('PARENT-1')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': early('NEWAWARD1') }),
      });
      const sib = plan.rows.find((x) => x.old_piid === 'OLD2')!;
      Object.assign(sib, { action: 'removed', reason_code: 'superseded_by_changed_link' });
      expect(writeSetOf(plan).clears).toEqual([]);
    });

    it('its old award stays reserved: another parent cannot overwrite it', async () => {
      const plan = await planRelink({
        links: [link('AWARD-Y', 'PARENT-1'), link('OLD2', 'PARENT-2')], parents: [parent('PARENT-1'), parent('PARENT-2')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': early('NEWAWARD1'), 'PARENT-2': ok('AWARD-Y') }),
      });
      expect(by(plan.rows)['PARENT-1']).toMatchObject({ action: 'changed', new_link_verdict: 'suspect' });
      expect(by(plan.rows)['PARENT-2']).toMatchObject({ action: 'unresolved', reason_code: 'award_owned_by_unresolved_link' });
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [] });
    });

    it('a suspect proposal cannot evict a confirmed link', async () => {
      const navy = 'Department of the Navy';
      const plan = await planRelink({
        links: [link('AWARD-N', 'PARENT-1', { awarding_sub_agency: navy }), link('OLD2', 'PARENT-2')],
        parents: [parent('PARENT-1', { awarding_sub_agency: navy }), parent('PARENT-2')], nowIso: NOW,
        find: finderOf({
          'PARENT-1': { ...ok('AWARD-N'), similarity: 0.4, award: { ...award('AWARD-N'), awarding_sub_agency: navy } },
          'PARENT-2': { ...ok('AWARD-N'), similarity: 0.7, award: { ...award('AWARD-N'), awarding_sub_agency: navy } },
        }),
      });
      expect(by(plan.rows)['PARENT-1']).toMatchObject({ action: 'kept', new_piid: 'AWARD-N' });
      expect(by(plan.rows)['PARENT-2']).toMatchObject({ action: 'changed', new_link_verdict: 'suspect' });
      expect(writeSetOf(plan)).toMatchObject({ upserts: [], clears: [], held_back_suspect: 1 });
    });
  });

  describe('the write set fails closed', () => {
    const proposed = (verdict: unknown): RelinkRow => ({
      action: 'changed', contract_id: 'C1', old_piid: 'OLD1', old_data_source: null, old_followon_captured_at: null, parent_piid: 'PARENT-1', parent_contract_id: null,
      awarding_sub_agency: null, new_piid: 'NEWAWARD1', new_outcome: 'kept', reason_code: '', reason: '', similarity: 0.5, family: null,
      new_row: { contract_id: 'CONT_NEW', piid: 'NEWAWARD1' } as unknown as RelinkRow['new_row'], new_award_sub_agency: null, new_award_naics_code: null,
      ...(verdict === undefined ? {} : { new_link_verdict: verdict as RelinkRow['new_link_verdict'] }),
    });

    it('writes only an explicit consistent or unchecked verdict; anything else is held back with its old link', () => {
      for (const v of ['consistent', 'unchecked']) {
        expect(writeSetOf({ rows: [proposed(v)] })).toMatchObject({ upserts: [{ piid: 'NEWAWARD1' }], clears: [{ contract_id: 'C1' }], held_back_suspect: 0 });
      }
      for (const v of [undefined, null, 'suspect', 'CONSISTENT', 'fine']) {
        expect(writeSetOf({ rows: [proposed(v)] }), String(v)).toMatchObject({ upserts: [], clears: [], held_back_suspect: 1 });
      }
    });

    it('holds back a proposal whose award is owned by a stored link left as it is, even when the plan file says consistent', () => {
      const owner: RelinkRow = { ...proposed('consistent'), action: 'lookup_failed', parent_piid: 'PARENT-0', contract_id: 'C0', old_piid: 'NEWAWARD1', new_piid: null, new_row: null };
      expect(writeSetOf({ rows: [owner, proposed('consistent')] })).toMatchObject({ upserts: [], clears: [], held_back_owned: 1 });
    });

    it('never clears the row an upsert already rewrites (a legacy row sharing the new row\'s contract_id)', async () => {
      const plan = await planRelink({
        links: [link('X', 'PARENT-1', { piid: null, contract_id: cont('NEWAWARD1') })], parents: [parent('PARENT-1')], nowIso: NOW,
        find: finderOf({ 'PARENT-1': ok('NEWAWARD1') }),
      });
      expect(plan.rows[0]).toMatchObject({ action: 'changed' });
      const ws = writeSetOf(plan);
      expect(ws.upserts).toHaveLength(1);
      expect(ws.clears).toEqual([]);
    });

    it('planRefusal rejects a missing, unparseable, future or old at, and a proposed row that is not fully validated', () => {
      const now = Date.parse(NOW);
      const full = { format: PLAN_FORMAT, source: 'database', limit_links: 0 };
      const good = { ...full, at: NOW, rows: [{ ...proposed('consistent'), new_award_sub_agency: null, new_award_naics_code: null }] };
      expect(planRefusal(good, now)).toBeNull();
      for (const at of [undefined, null, '', 'garbage', 12345, '2026-12-20T00:00:00.000Z']) expect(planRefusal({ ...good, at }, now), String(at)).toMatch(/at|future/);
      expect(planRefusal({ ...good, at: '2026-12-10T00:00:00.000Z' }, now)).toMatch(/older than 48 hours/);
      expect(planRefusal({ ...full, at: NOW }, now)).toMatch(/no rows/);
      expect(planRefusal({ ...full, at: NOW, rows: [proposed(undefined)] }, now)).toMatch(/new_link_verdict/);
      expect(planRefusal({ ...full, at: NOW, rows: [proposed('fine')] }, now)).toMatch(/new_link_verdict/);
      expect(planRefusal({ ...full, at: NOW, rows: [{ ...proposed('consistent'), new_row: null }] }, now)).toMatch(/no new row/);
      expect(planRefusal({ ...full, at: NOW, rows: [{ ...proposed('consistent'), new_award_naics_code: undefined }] }, now)).toMatch(/before the award sub-agency and NAICS/);
      expect(planRefusal({ ...full, at: NOW, rows: [{ ...proposed('consistent'), new_award_sub_agency: undefined }] }, now)).toMatch(/before the award sub-agency and NAICS/);
    });

    it('planRefusal refuses any plan not built from the full live table in the current format', () => {
      const now = Date.parse(NOW);
      const good = { format: PLAN_FORMAT, source: 'database', limit_links: 0, at: NOW, rows: [] as unknown[] };
      expect(planRefusal(good, now)).toBeNull();
      for (const format of [undefined, null, 'followon-relink-plan/v2', 'followon-relink-plan/v4', 3]) expect(planRefusal({ ...good, format }, now), String(format)).toMatch(/plan format/);
      for (const source of [undefined, 'snapshot', 'file', 'DATABASE']) expect(planRefusal({ ...good, source }, now), String(source)).toMatch(/not "database"/);
      for (const limit_links of [undefined, null, 200, 1, '0']) expect(planRefusal({ ...good, limit_links }, now), String(limit_links)).toMatch(/limited sample/);
    });
  });

  describe('the award\'s own fields are what is checked', () => {
    it('an award with no NAICS or PSC is unknown for the work code, not a pass on the parent\'s copied NAICS', async () => {
      const bare: FindAnyResult = { ...ok('NEWAWARD1'), award: { ...award('NEWAWARD1'), naics_code: null, psc_code: null } };
      const plan = await planRelink({ links: [link('C1', 'PARENT-C1')], parents: [parent('PARENT-C1')], nowIso: NOW, find: finderOf({ 'PARENT-C1': bare }) });
      expect(plan.rows[0].new_row?.naics_code).toBe('541512');
      expect(plan.rows[0].new_link_checks?.same_work_code).toBe('unknown');
      expect(plan.rows[0].new_link_verdict).toBe('unchecked');
    });
  });

  describe('the rollback file', () => {
    const row = (piid: string) => ({ contract_id: cont(piid), piid, predecessor_piid: 'P' }) as never;
    const existingOnly = (suffix: string, asked: string[][] = []) => ({ readRows: async (ids: string[], cols: string[]) => { asked.push(cols); return ids.filter((i) => i.endsWith(suffix)).map((i) => ({ contract_id: i, piid: 'OLDPIID', predecessor_piid: 'OLDPRED' })); } });

    it('captures cleared links and the rows an upsert overwrites, notes the rows it creates, and counts the overwrites', async () => {
      const ws = { upserts: [row('OVERWRITTEN'), row('CREATED')], clears: [{ contract_id: 'C9', expected_predecessor: 'P9', old_followon_captured_at: '2026-09-15' }], held_back_suspect: 0, held_back_owned: 0 };
      const asked: string[][] = [];
      const saved = await rollbackLines(ws, existingOnly('OVERWRITTEN', asked));
      expect(saved.overwritten).toBe(1);
      expect(saved.lines.map((l) => JSON.parse(l))).toEqual([
        { kind: 'cleared_link', contract_id: 'C9', predecessor_piid: 'P9', followon_captured_at: '2026-09-15' },
        { kind: 'overwritten_row', contract_id: cont('OVERWRITTEN'), row: { contract_id: cont('OVERWRITTEN'), piid: 'OLDPIID', predecessor_piid: 'OLDPRED' } },
        { kind: 'inserted_row', contract_id: cont('CREATED') },
      ]);
      expect(asked[0]).toEqual(['contract_id', 'piid', 'predecessor_piid']);
    });

    it('countOverwrites (the dry run summary) reads only contract_id, in chunks, and counts the upserts that replace an existing row', async () => {
      const upserts = Array.from({ length: 250 }, (_, i) => row(`A${i}`));
      const asked: string[][] = [];
      let reads = 0;
      const n = await countOverwrites({ upserts }, { readRows: async (ids, cols) => { reads++; asked.push(cols); return ids.filter((i) => Number(i.replace('CONT_AWD_A', '')) % 2 === 0).map((i) => ({ contract_id: i })); } });
      expect(n).toBe(125);
      expect(reads).toBe(3);
      expect(asked.every((c) => c.length === 1 && c[0] === 'contract_id')).toBe(true);
      expect(await countOverwrites({ upserts: [] }, { readRows: async () => { throw new Error('no read needed'); } })).toBe(0);
    });

    it('a failed read stops the apply before any write: the pre-image is never skipped', async () => {
      const ws = { upserts: [row('A')], clears: [], held_back_suspect: 0, held_back_owned: 0 };
      await expect(rollbackLines(ws, { readRows: async () => { throw new Error('rollback read failed: boom'); } })).rejects.toThrow(/rollback read failed/);
    });
  });

  it('a run name is unique per run, so a second apply the same day never overwrites the first one\'s rollback', () => {
    const a = uniqueRunName('2026-12-14T13:44:05.123Z', true), b = uniqueRunName('2026-12-14T13:44:06.456Z', true);
    expect(a).toBe('followon-relink-2026-12-14T13-44-05-123Z-applied');
    expect(a).not.toBe(b);
    expect(uniqueRunName('2026-12-14T13:44:05.123Z', false)).not.toBe(a);
  });
});

describe('report and inputs', () => {
  it('the public row carries contract ids, agency and reason code but no vendor names or descriptions', async () => {
    const plan = await planRelink({ links: [link('C1', 'PARENT-C1')], parents: [parent('PARENT-C1')], nowIso: NOW, find: finderOf({ 'PARENT-C1': ok('NEWAWARD1', 'lost') }) });
    const pub = JSON.stringify(publicRow(plan.rows[0]));
    expect(pub).not.toMatch(/ACME|OTHER CO|UEI|IT SUPPORT/);
    expect(pub).toContain('CONT_AWD_C1');
    expect(pub).toContain('Department of the Army');
  });

  it('seededSample is reproducible and bounded', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ id: `r${i}` }));
    const a = seededSample(rows, 10, 's', (r) => r.id), b = seededSample([...rows].reverse(), 10, 's', (r) => r.id);
    expect(a).toEqual(b);
    expect(a).toHaveLength(10);
    expect(seededSample(rows, 10, 'other', (r) => r.id)).not.toEqual(a);
  });

  it('reads the parent with the same columns the sync cron reads, so the dry run sees what the cron sees', () => {
    const route = readFileSync(fileURLToPath(new URL('../../app/api/cron/sync-recompete-contracts/route.ts', import.meta.url)), 'utf8');
    const cron = route.match(/\.select\('(contract_id, quality_flag, piid[^']*)'\)/)?.[1];
    expect(cron).toBeTruthy();
    const mine = new Set(PARENT_SELECT.split(',').map((s) => s.trim()));
    for (const col of cron!.split(',').map((s) => s.trim())) expect(mine.has(col), col).toBe(true);
    expect(LINK_SELECT).toContain('predecessor_piid');
  });
});

describe('CLI safety', () => {
  const script = fileURLToPath(new URL('../../../scripts/ops/relink-stored-followons.ts', import.meta.url));
  const tsx = fileURLToPath(new URL('../../../node_modules/.bin/tsx', import.meta.url));
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(tsx, [script, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }, timeout: 60_000 });

  it('apply without a plan, a write count and an approver refuses before it opens any database connection', () => {
    for (const args of [['--apply'], ['--apply', '--plan', '/nonexistent.json'], ['--apply', '--plan', '/nonexistent.json', '--expect-writes', '1']]) {
      const r = run(args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr).toMatch(/needs|missing/);
    }
  });

  it('refuses dry-run together with apply, and unknown arguments', () => {
    expect(run(['--dry-run', '--apply']).status).toBe(2);
    expect(run(['--go']).status).toBe(2);
  });

  it('a dry run with no database credentials and a snapshot plans, writes only a private plan file, and says nothing was written', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relink-'));
    try {
      const snapshot = join(dir, 'snap.json');
      // The parent has no end date, so the finder answers without any network call.
      writeFileSync(snapshot, JSON.stringify({ links: [link('R1', 'P-R')], parents: [parent('P-R', { period_of_performance_current_end: null })] }));
      const out = join(dir, 'plan.json');
      const r = run(['--snapshot', snapshot, '--unlinked-limit', '0', '--out', out]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/removed 1/);
      expect(r.stdout).toMatch(/NOTHING was written to the database/);
      expect(r.stdout).toMatch(/not examined/);
      expect(existsSync(out) && existsSync(`${out}.meta.json`)).toBe(true);
      const plan = JSON.parse(readFileSync(out, 'utf8'));
      expect(plan.rows[0]).toMatchObject({ action: 'removed', reason_code: 'parent_has_no_end_date' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('apply refuses a plan edited after its dry run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relink-'));
    try {
      const plan = join(dir, 'plan.json');
      writeFileSync(plan, JSON.stringify({ at: new Date().toISOString(), rows: [] }));
      writeFileSync(`${plan}.meta.json`, JSON.stringify({ output_sha256: 'deadbeef', write_set: { total: 0 } }));
      const r = run(['--apply', '--plan', plan, '--expect-writes', '0', '--approved-by', 'test', '--out', join(dir, 'o.json')]);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/edited after the dry run/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  const realNow = () => new Date(performance.timeOrigin + performance.now()).toISOString();
  const full = { format: PLAN_FORMAT, source: 'database', limit_links: 0 };
  const signed = (dir: string, body: Record<string, unknown>, writeSet: unknown, metaExtra: Record<string, unknown> = full) => {
    const plan = join(dir, 'plan.json');
    const text = JSON.stringify(body);
    writeFileSync(plan, text);
    writeFileSync(`${plan}.meta.json`, JSON.stringify({ output_sha256: createHash('sha256').update(text).digest('hex'), write_set: writeSet, ...metaExtra }));
    return plan;
  };
  const applyArgs = (plan: string, dir: string, n: number) => ['--apply', '--plan', plan, '--expect-writes', String(n), '--approved-by', 'test', '--out', join(dir, 'o.json')];

  it('apply refuses a missing, unparseable or future plan.at, even with a valid hash', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relink-'));
    try {
      for (const at of [undefined, 'not-a-date', '2099-01-01T00:00:00.000Z']) {
        const plan = signed(dir, { ...full, at, rows: [] }, { upserts: 0, clears: 0, total: 0 });
        const r = run(applyArgs(plan, dir, 0));
        expect(r.status, String(at)).toBe(2);
        expect(r.stderr, String(at)).toMatch(/"at" timestamp|future/);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('apply refuses a recorded write_set that does not match the one recomputed, upserts and clears separately', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relink-'));
    try {
      const rows = [{ action: 'changed', contract_id: 'C1', parent_piid: 'P1', old_followon_captured_at: null, new_piid: 'NEWAWARD1', new_row: { contract_id: 'CONT_NEW', piid: 'NEWAWARD1' }, new_link_verdict: 'consistent', new_award_sub_agency: null, new_award_naics_code: null }];
      for (const recorded of [{ upserts: 2, clears: 0, total: 2 }, { upserts: 1, clears: 0, total: 1 }, { upserts: 1, clears: 1 }]) {
        const plan = signed(dir, { ...full, at: realNow(), rows }, recorded);
        const r = run(applyArgs(plan, dir, 2));
        expect(r.status, JSON.stringify(recorded)).toBe(2);
        expect(r.stderr, JSON.stringify(recorded)).toMatch(/recorded write_set/);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('apply refuses a plan not built from the full live table, in the current format, even with a valid hash', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relink-'));
    try {
      const zero = { upserts: 0, clears: 0, total: 0 };
      const cases: Array<[string, Record<string, unknown>, Record<string, unknown> | undefined, RegExp]> = [
        ['snapshot plan', { ...full, source: 'snapshot', at: realNow(), rows: [] }, { ...full, source: 'snapshot' }, /not "database"/],
        ['limited plan', { ...full, limit_links: 200, at: realNow(), rows: [] }, { ...full, limit_links: 200 }, /limited sample/],
        ['no limit recorded', { format: PLAN_FORMAT, source: 'database', at: realNow(), rows: [] }, undefined, /limited sample/],
        ['old format', { ...full, format: 'followon-relink-plan/v2', at: realNow(), rows: [] }, { ...full, format: 'followon-relink-plan/v2' }, /plan format/],
        ['no format', { source: 'database', limit_links: 0, at: realNow(), rows: [] }, undefined, /plan format/],
        ['body fine, meta says snapshot', { ...full, at: realNow(), rows: [] }, { ...full, source: 'snapshot' }, /meta\.json does not say/],
        ['body fine, meta says limited', { ...full, at: realNow(), rows: [] }, { ...full, limit_links: 5 }, /meta\.json does not say/],
      ];
      for (const [name, body, meta, expected] of cases) {
        const plan = signed(dir, body, zero, meta);
        const r = run(applyArgs(plan, dir, 0));
        expect(r.status, name).toBe(2);
        expect(r.stderr, name).toMatch(expected);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('apply never overwrites an earlier apply\'s rollback or result file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relink-'));
    try {
      const plan = signed(dir, { ...full, at: realNow(), rows: [] }, { upserts: 0, clears: 0, total: 0 });
      writeFileSync(join(dir, 'o.json.rollback.jsonl'), 'earlier rollback\n');
      const r = run(applyArgs(plan, dir, 0));
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/already exists/);
      expect(readFileSync(join(dir, 'o.json.rollback.jsonl'), 'utf8')).toBe('earlier rollback\n');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('apply refuses a plan made before the sub-agency fix, even with a valid hash: its verdicts compared the parent with itself', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relink-'));
    try {
      const plan = join(dir, 'plan.json');
      const body = JSON.stringify({ at: realNow(), rows: [{ action: 'changed', new_row: { piid: 'NEWAWARD1' }, new_link_verdict: 'consistent' }] });
      writeFileSync(plan, body);
      writeFileSync(`${plan}.meta.json`, JSON.stringify({ output_sha256: createHash('sha256').update(body).digest('hex'), write_set: { total: 2 } }));
      const r = run(['--apply', '--plan', plan, '--expect-writes', '2', '--approved-by', 'test', '--out', join(dir, 'o.json')]);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/re-run the dry run/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

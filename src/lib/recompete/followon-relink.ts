/**
 * Re-link of stored follow-on links (#3153, #3171): recompute every stored link with the current finder
 * (`findFollowOnAnyWinner`) and say, per row, what would change. Pure planning only: nothing here writes (the gated
 * writer lives in the stacked apply PR, #3457); the IO lives in `scripts/ops/relink-stored-followons.ts`.
 *
 * A stored link is a `recompete_opportunities` row carrying `predecessor_piid`: the follow-on row, pointing at the
 * parent contract it continues. Measured 2026-12-07 (AG-2, #3147): about 84% of the stored links are wrong, and the
 * read path withholds all of them (`unverified-follow-on.ts`). This module decides, per link, one of:
 *
 *   kept          the current finder names the same award the row stores
 *   changed       the current finder names a different award; the stored one is replaced
 *   removed       the finder has no confident follow-on for the parent (or another stored row already is it); the link is cleared
 *   unresolved    the parent contract is not in the table, so the finder cannot be run; the row is left as it is
 *   lookup_failed USAspending failed; the row is left as it is (an outage is never read as "no follow-on")
 *   newly_linked  a parent with no stored link for which the finder now names a follow-on (measured on a bounded sample)
 *   still_unlinked  the same kind of parent, where the finder still has no confident follow-on
 *
 * Unknown is never zero: `removed` means "not supported by the finder", never "there was no follow-on". Nothing here
 * deletes a row; a removal clears `predecessor_piid` and `followon_captured_at` and nothing else.
 */
import { createHash } from 'node:crypto';
import type { FollowOnCandidate, FollowOnParentRecord } from './followon-match';
import { followOnRow, type FindAnyResult } from './find-followon-any';
import type { CapturedFollowOn } from './find-followon';
import { CAPTURED_FOLLOW_ON_SOURCES } from './unverified-follow-on';
import { CHECKS, checkRow, duplicateCounts, startsWithinFlatTolerance, verdict, type CheckName, type CheckResult, type RowVerdict, type StoredLinkRow } from './stored-followon-checks';

/** The columns the sync's follow-on capture reads for a parent (sync-recompete-contracts/route.ts), so a dry run sees what the cron sees. */
export const PARENT_SELECT = 'contract_id, quality_flag, piid, incumbent_name, incumbent_uei, naics_code, psc_code, awarding_agency, awarding_sub_agency, awarding_office, description, place_of_performance_state, period_of_performance_start, period_of_performance_current_end, total_obligation, potential_total_value, data_source';
export const LINK_SELECT = 'contract_id, piid, predecessor_piid, followon_captured_at, data_source, awarding_sub_agency, period_of_performance_start';

export interface StoredLink {
  contract_id: string;
  piid: string | null;
  predecessor_piid: string | null;
  followon_captured_at: string | null;
  data_source: string | null;
  awarding_sub_agency: string | null;
  period_of_performance_start: string | null;
}

/** The parent as the sync's follow-on capture reads it (same columns as the cron), plus what the report needs. */
export type RelinkParent = FollowOnParentRecord & {
  contract_id: string;
  awarding_agency: string | null;
  data_source?: string | null;
};

export type RelinkAction = 'kept' | 'changed' | 'removed' | 'unresolved' | 'lookup_failed' | 'newly_linked' | 'still_unlinked';

export interface RelinkRow {
  action: RelinkAction;
  /** The stored link row (null for newly_linked / still_unlinked: there is none). */
  contract_id: string | null;
  old_piid: string | null;
  old_data_source: string | null;
  old_followon_captured_at: string | null;
  parent_piid: string;
  parent_contract_id: string | null;
  awarding_sub_agency: string | null;
  new_piid: string | null;
  new_outcome: 'kept' | 'lost' | null;
  reason_code: string;
  reason: string;
  similarity: number | null;
  family: string | null;
  /** What apply would upsert: set for changed and newly_linked, null otherwise. */
  new_row: CapturedFollowOn | null;
  /**
   * The selected award's own sub-agency as USAspending reports it (changed / newly_linked only). `new_row.awarding_sub_agency` is
   * copied from the PARENT, so it can never say whether the award is from a different buyer; this field can. null = not reported.
   */
  new_award_sub_agency?: string | null;
  /** The deterministic stored-link checks run on the NEW link (changed / newly_linked only). Consistent is not "right": it takes the hand sample. */
  new_link_checks?: Record<CheckName, CheckResult> | null;
  new_link_verdict?: RowVerdict | null;
  /** The stricter, finder-independent start reading: false = the new link starts more than 30 days before the parent's end (bridges included); null = cannot be judged. */
  new_link_flat30?: boolean | null;
}

export type Finder = (parent: RelinkParent) => Promise<FindAnyResult>;

export const norm = (v: unknown): string => (typeof v === 'string' ? v.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
const isCaptured = (src: unknown) => typeof src === 'string' && CAPTURED_FOLLOW_ON_SOURCES.includes(src);

/** The parent record for a PIID: not a link row itself when avoidable, else the latest end date. */
export function pickParent(piid: string, rows: readonly RelinkParent[], excludeContractIds: ReadonlySet<string> = new Set()): RelinkParent | null {
  const key = norm(piid);
  const cands = rows.filter((r) => norm(r.piid) === key && !excludeContractIds.has(r.contract_id));
  if (!cands.length) return null;
  const rank = (r: RelinkParent) => (isCaptured(r.data_source) ? 0 : 1);
  return [...cands].sort((a, b) => rank(b) - rank(a)
    || String(b.period_of_performance_current_end ?? '').localeCompare(String(a.period_of_performance_current_end ?? ''))
    || a.contract_id.localeCompare(b.contract_id))[0];
}

type Decision = { kind: 'link'; award: FollowOnCandidate; outcome: 'kept' | 'lost'; similarity: number | null; family: string | null; reasons: string[]; newRow: CapturedFollowOn | null }
  | { kind: 'none'; code: string; reason: string; similarity: number | null }
  | { kind: 'failed'; error: string; code: string };

function decide(parent: RelinkParent, found: FindAnyResult, nowIso: string): Decision {
  if (found.status === 'failed') return { kind: 'failed', error: found.error, code: /incomplete candidate pool/.test(found.error) ? 'candidate_pool_too_large' : 'usaspending_lookup_failed' };
  if (found.outcome === 'unknown' || !found.award) {
    const first = found.reasons[0] ?? 'no confident follow-on';
    const code = /^one-time parts order/.test(first) ? 'one_time_parts_order'
      : /no end date/.test(first) ? 'parent_has_no_end_date'
      : /no sub-agency, NAICS, PSC or UEI/.test(first) ? 'parent_has_nothing_to_search_on'
      : 'no_confident_follow_on';
    return { kind: 'none', code, reason: found.reasons.join('; '), similarity: found.similarity };
  }
  return {
    kind: 'link', award: found.award, outcome: found.outcome, similarity: found.similarity, family: found.family,
    reasons: found.reasons, newRow: followOnRow(parent, found, nowIso),
  };
}

export interface PlanInput {
  links: readonly StoredLink[];
  /** Candidate parent rows (every row whose PIID some stored link names). */
  parents: readonly RelinkParent[];
  /** Expired parents with no stored link: the bounded sample for "newly linked". */
  unlinked?: readonly RelinkParent[];
  /** Size of the unlinked population the sample was drawn from (for the report; never extrapolated). */
  unlinkedPopulation?: number | null;
  find: Finder;
  nowIso: string;
  concurrency?: number;
}

export interface Counts {
  links_total: number;
  kept: number;
  changed: number;
  removed: number;
  unresolved: number;
  lookup_failed: number;
  new_links_distinct: number;
  /** null = not examined (never 0). */
  newly_linked: number | null;
  still_unlinked: number | null;
  unlinked_lookup_failed: number | null;
  unlinked_examined: number | null;
  unlinked_population: number | null;
}

export interface RelinkPlan {
  counts: Counts;
  by_data_source: Record<string, Record<'links' | 'kept' | 'changed' | 'removed' | 'unresolved' | 'lookup_failed', number>>;
  reason_codes: Record<string, number>;
  /** The stored-link checks on the proposed new links (changed + newly linked). */
  new_link_validation: { proposed: number; suspect: number; unchecked: number; consistent: number; fails: Record<CheckName, number>; starts_over_30d_before_parent_end: number };
  rows: RelinkRow[];
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

const startKey = (l: StoredLink) => `${l.period_of_performance_start ?? '9999-99-99'}|${l.contract_id}`;

export async function planRelink(input: PlanInput): Promise<RelinkPlan> {
  const { links, parents, find, nowIso } = input;
  const concurrency = input.concurrency ?? 4;
  const linkIds = new Set(links.map((l) => l.contract_id));

  const byParent = new Map<string, StoredLink[]>();
  for (const l of links) {
    const k = norm(l.predecessor_piid);
    byParent.set(k, [...(byParent.get(k) ?? []), l]);
  }

  const groups = [...byParent.entries()].sort(([a], [b]) => a.localeCompare(b));
  const rows: RelinkRow[] = [];

  const resolved = await mapLimit(groups, concurrency, async ([key, children]) => {
    const parent = pickParent(key, parents, linkIds) ?? pickParent(key, parents.filter((p) => !children.some((c) => c.contract_id === p.contract_id)));
    return { key, children, parent, found: parent ? await find(parent) : null };
  });

  for (const { key, children, parent, found } of resolved) {
    const sorted = [...children].sort((a, b) => startKey(a).localeCompare(startKey(b)));
    const base = (l: StoredLink) => ({
      contract_id: l.contract_id, old_piid: l.piid, old_data_source: l.data_source, old_followon_captured_at: l.followon_captured_at,
      parent_piid: l.predecessor_piid ?? key, parent_contract_id: parent?.contract_id ?? null, awarding_sub_agency: l.awarding_sub_agency,
    });
    const blank = { new_piid: null, new_outcome: null, similarity: null, family: null, new_row: null } as const;
    if (!parent || !found) {
      for (const l of sorted) rows.push({ ...base(l), ...blank, action: 'unresolved', reason_code: 'parent_not_in_table', reason: 'the parent contract is not in recompete_opportunities, so the finder cannot run; link left as stored' });
      continue;
    }
    const d = decide(parent, found, nowIso);
    if (d.kind === 'failed') {
      for (const l of sorted) rows.push({ ...base(l), ...blank, action: 'lookup_failed', reason_code: d.code, reason: `${d.error}; link left as stored` });
      continue;
    }
    if (d.kind === 'none') {
      for (const l of sorted) rows.push({ ...base(l), ...blank, similarity: d.similarity, action: 'removed', reason_code: d.code, reason: d.reason });
      continue;
    }
    const newPiid = d.award.piid;
    const match = sorted.find((l) => norm(l.piid) === norm(newPiid));
    const common = { new_piid: newPiid, new_outcome: d.outcome, similarity: d.similarity, family: d.family };
    const primaryWhenNoMatch = match ? null : sorted[0];
    for (const l of sorted) {
      if (match) {
        if (l === match) rows.push({ ...base(l), ...common, action: 'kept', reason_code: 'finder_confirms_stored_link', reason: d.reasons.join('; '), new_row: null });
        else rows.push({ ...base(l), ...common, action: 'removed', reason_code: 'another_stored_link_is_confirmed', reason: `the finder names ${newPiid}, which another stored row already is`, new_row: null });
      } else if (l === primaryWhenNoMatch) {
        rows.push({ ...base(l), ...common, action: 'changed', reason_code: 'finder_names_different_award', reason: d.reasons.join('; '), new_row: d.newRow, new_award_sub_agency: d.award.awarding_sub_agency ?? null });
      } else {
        rows.push({ ...base(l), ...common, action: 'removed', reason_code: 'superseded_by_changed_link', reason: `the finder names ${newPiid}; this row is a second link for the same parent`, new_row: null });
      }
    }
  }

  const unlinkedRows: RelinkRow[] = [];
  const unlinked = input.unlinked;
  if (unlinked) {
    const linkedParents = new Set(byParent.keys());
    const todo = unlinked.filter((p) => !linkedParents.has(norm(p.piid)));
    const out = await mapLimit(todo, concurrency, async (p) => ({ p, d: decide(p, await find(p), nowIso) }));
    for (const { p, d } of out) {
      const base = { contract_id: null, old_piid: null, old_data_source: null, old_followon_captured_at: null, parent_piid: p.piid, parent_contract_id: p.contract_id, awarding_sub_agency: p.awarding_sub_agency };
      if (d.kind === 'failed') unlinkedRows.push({ ...base, action: 'lookup_failed', new_piid: null, new_outcome: null, reason_code: d.code, reason: d.error, similarity: null, family: null, new_row: null });
      else if (d.kind === 'none') unlinkedRows.push({ ...base, action: 'still_unlinked', new_piid: null, new_outcome: null, reason_code: d.code, reason: d.reason, similarity: d.similarity, family: null, new_row: null });
      else unlinkedRows.push({ ...base, action: 'newly_linked', new_piid: d.award.piid, new_outcome: d.outcome, reason_code: 'finder_links_unlinked_parent', reason: d.reasons.join('; '), similarity: d.similarity, family: d.family, new_row: d.newRow, new_award_sub_agency: d.award.awarding_sub_agency ?? null });
    }
  }

  const parentById = new Map([...parents, ...(unlinked ?? [])].map((p) => [p.contract_id, p]));
  resolveContestedAwards([...rows, ...unlinkedRows]);
  attachNewLinkChecks([...rows, ...unlinkedRows], parentById);
  return summarize(rows, unlinkedRows, links.length, unlinked ? { examined: unlinkedRows.length, population: input.unlinkedPopulation ?? null } : null);
}

/**
 * Run the deterministic stored-link checks (stored-followon-checks.ts) on every NEW link a plan proposes. The finder
 * deliberately allows a successor that starts before the parent's recorded end (bridge extensions move that end later), and
 * the old links failed exactly there, so the plan reports how many new links the same checks still flag.
 */
export function attachNewLinkChecks(rows: RelinkRow[], parentById: ReadonlyMap<string, RelinkParent>): void {
  const proposed = rows.filter((r) => (r.action === 'changed' || r.action === 'newly_linked') && r.new_row);
  const asStored = (r: RelinkRow): StoredLinkRow => ({
    contract_id: r.new_row!.contract_id, piid: r.new_row!.piid, predecessor_piid: r.parent_piid, data_source: r.new_row!.data_source,
    incumbent_uei: r.new_row!.incumbent_uei, awarding_sub_agency: r.new_award_sub_agency ?? null, naics_code: r.new_row!.naics_code,
    psc_code: r.new_row!.psc_code, period_of_performance_start: r.new_row!.period_of_performance_start,
  });
  const dup = duplicateCounts(proposed.map(asStored));
  for (const r of proposed) {
    const p = r.parent_contract_id ? parentById.get(r.parent_contract_id) ?? null : null;
    const res = checkRow(asStored(r), p, dup.get(norm(r.new_piid)) ?? 0);
    r.new_link_checks = res;
    r.new_link_verdict = verdict(res);
    r.new_link_flat30 = startsWithinFlatTolerance(asStored(r), p);
  }
}

/**
 * One award has one predecessor_piid, so two parents cannot both own it. Two kinds of claim are resolved here:
 *
 * 1. A stored link left in place because its parent could not be searched (`lookup_failed`) or is not in the table
 *    (`unresolved`) still owns its award. Any OTHER parent whose result would write that award (changed / newly linked) is
 *    blocked: nothing is written for it and its own stored link is left as stored (`unresolved`), because who the award
 *    really follows is unknown until the owner's lookup succeeds. Never a "replacement" next to a link the plan promises to keep.
 * 2. Of the remaining parents whose finder result names the same award (kept, changed or newly linked), the better match keeps
 *    it: the higher similarity, then an existing stored link, then the lower parent PIID. A loser is not linked at all (a
 *    stored row is removed, an unlinked parent stays unlinked).
 *
 * Mutates `rows`; returns how many claims lost or were blocked.
 */
export function resolveContestedAwards(rows: RelinkRow[]): number {
  let lost = 0;
  const reserved = new Map<string, Set<string>>();
  for (const r of rows) {
    if ((r.action === 'lookup_failed' || r.action === 'unresolved') && r.old_piid) {
      const k = norm(r.old_piid);
      reserved.set(k, (reserved.get(k) ?? new Set()).add(norm(r.parent_piid)));
    }
  }
  for (const r of rows) {
    if ((r.action !== 'changed' && r.action !== 'newly_linked') || !r.new_piid) continue;
    const owners = reserved.get(norm(r.new_piid));
    if (!owners || [...owners].every((o) => o === norm(r.parent_piid))) continue;
    const owner = [...owners].find((o) => o !== norm(r.parent_piid))!;
    const blocked = r.new_piid;
    r.reason_code = 'award_owned_by_unresolved_link';
    r.reason = `${blocked} is already linked to ${owner}, whose stored link is left as it is (lookup failed or parent not in the table); one award cannot follow two contracts, so no link is proposed for this parent until that lookup succeeds`;
    r.new_piid = null; r.new_outcome = null; r.family = null; r.new_row = null; r.new_award_sub_agency = null;
    r.action = r.action === 'newly_linked' ? 'still_unlinked' : 'unresolved';
    lost++;
    // A second stored link of this parent was only to be cleared because the changed link replaced it; with no replacement it stays too.
    for (const sib of rows) {
      if (sib.action === 'removed' && sib.reason_code === 'superseded_by_changed_link' && norm(sib.parent_piid) === norm(r.parent_piid)) {
        sib.action = 'unresolved'; sib.reason_code = 'award_owned_by_unresolved_link';
        sib.reason = `${blocked} is already linked to ${owner}, so this parent's replacement link is blocked and this second stored link is left as stored`;
        sib.new_piid = null; sib.new_outcome = null; sib.family = null;
      }
    }
  }

  const claims = new Map<string, RelinkRow[]>();
  for (const r of rows) {
    if ((r.action === 'kept' || r.action === 'changed' || r.action === 'newly_linked') && r.new_piid) {
      const k = norm(r.new_piid);
      claims.set(k, [...(claims.get(k) ?? []), r]);
    }
  }
  for (const [, group] of [...claims.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (new Set(group.map((r) => norm(r.parent_piid))).size < 2) continue;
    const rank = (r: RelinkRow) => [r.similarity ?? -1, r.action === 'kept' ? 1 : 0] as const;
    const best = [...group].sort((a, b) => rank(b)[0] - rank(a)[0] || rank(b)[1] - rank(a)[1] || norm(a.parent_piid).localeCompare(norm(b.parent_piid)))[0];
    for (const r of group) {
      if (norm(r.parent_piid) === norm(best.parent_piid)) continue;
      const reason = `${r.new_piid} is the better match of ${best.parent_piid}; one award cannot follow two contracts`;
      r.reason_code = 'award_claimed_by_better_parent';
      r.reason = reason;
      r.new_piid = null; r.new_outcome = null; r.family = null; r.new_row = null; r.new_award_sub_agency = null;
      r.action = r.action === 'newly_linked' ? 'still_unlinked' : 'removed';
      lost++;
    }
  }
  return lost;
}

const ACTIONS_ON_STORED = ['kept', 'changed', 'removed', 'unresolved', 'lookup_failed'] as const;

export function summarize(stored: readonly RelinkRow[], unlinked: readonly RelinkRow[], linksTotal: number, sample: { examined: number; population: number | null } | null): RelinkPlan {
  const n = (rows: readonly RelinkRow[], a: RelinkAction) => rows.filter((r) => r.action === a).length;
  const by: RelinkPlan['by_data_source'] = {};
  for (const r of stored) {
    const s = r.old_data_source ?? '(none)';
    by[s] ??= { links: 0, kept: 0, changed: 0, removed: 0, unresolved: 0, lookup_failed: 0 };
    by[s].links++;
    if ((ACTIONS_ON_STORED as readonly string[]).includes(r.action)) by[s][r.action as (typeof ACTIONS_ON_STORED)[number]]++;
  }
  const reason_codes: Record<string, number> = {};
  for (const r of [...stored, ...unlinked]) reason_codes[`${r.action}:${r.reason_code}`] = (reason_codes[`${r.action}:${r.reason_code}`] ?? 0) + 1;
  const newPiids = new Set([...stored, ...unlinked].filter((r) => (r.action === 'changed' || r.action === 'newly_linked') && r.new_piid).map((r) => norm(r.new_piid)));
  const proposed = [...stored, ...unlinked].filter((r) => r.new_link_verdict);
  const fails = Object.fromEntries(CHECKS.map((c) => [c, proposed.filter((r) => r.new_link_checks?.[c] === 'fail').length])) as Record<CheckName, number>;
  return {
    new_link_validation: {
      proposed: proposed.length, suspect: proposed.filter((r) => r.new_link_verdict === 'suspect').length,
      unchecked: proposed.filter((r) => r.new_link_verdict === 'unchecked').length, consistent: proposed.filter((r) => r.new_link_verdict === 'consistent').length, fails,
      starts_over_30d_before_parent_end: proposed.filter((r) => r.new_link_flat30 === false).length,
    },
    counts: {
      links_total: linksTotal,
      kept: n(stored, 'kept'), changed: n(stored, 'changed'), removed: n(stored, 'removed'), unresolved: n(stored, 'unresolved'), lookup_failed: n(stored, 'lookup_failed'),
      new_links_distinct: newPiids.size,
      newly_linked: sample ? n(unlinked, 'newly_linked') : null,
      still_unlinked: sample ? n(unlinked, 'still_unlinked') : null,
      unlinked_lookup_failed: sample ? n(unlinked, 'lookup_failed') : null,
      unlinked_examined: sample ? sample.examined : null,
      unlinked_population: sample ? sample.population : null,
    },
    by_data_source: by,
    reason_codes,
    rows: [...stored, ...unlinked],
  };
}

/** A seeded, reproducible sample of rows: same seed and rows give the same picks. */
export function seededSample<T>(rows: readonly T[], n: number, seed: string, key: (r: T) => string): T[] {
  const h = (r: T) => createHash('sha256').update(`${seed}\n${key(r)}`).digest('hex');
  return [...rows].sort((a, b) => h(a).localeCompare(h(b))).slice(0, n);
}

/** What the public report may show about a row: contract ids, agency, dates and a reason, no vendor names. */
export function publicRow(r: RelinkRow) {
  return {
    action: r.action, contract_id: r.contract_id, parent_piid: r.parent_piid, awarding_sub_agency: r.awarding_sub_agency,
    old_piid: r.old_piid, old_data_source: r.old_data_source, new_piid: r.new_piid, new_outcome: r.new_outcome,
    reason_code: r.reason_code, similarity: r.similarity, new_link_verdict: r.new_link_verdict ?? null,
  };
}

/* ------------------------------------------------------------------------------------------------------------------ *
 * Writer. Only the apply path calls it; planning never does. Every write is a compare-and-set or an upsert of the row
 * the validated plan holds.
 * ------------------------------------------------------------------------------------------------------------------ */

export interface RelinkWriter {
  upsertFollowOn(row: CapturedFollowOn): Promise<void>;
  /** Clear the link on one row, only if it still carries `expectedPredecessor`. Returns whether a row changed. */
  clearLink(contractId: string, expectedPredecessor: string): Promise<boolean>;
}

export interface WriteSet {
  upserts: CapturedFollowOn[];
  clears: Array<{ contract_id: string; expected_predecessor: string; old_followon_captured_at: string | null }>;
  /** Proposed new links the deterministic checks flag. Neither written nor used to clear the old link: left for the hand check. */
  held_back_suspect: number;
}

/**
 * The exact writes a plan implies: upsert the new row for changed and newly_linked; clear the old link for changed and
 * removed. A proposed new link the stored-link checks mark `suspect` is held back whole (no upsert, and its old link is
 * not cleared on its account), so a link the checks reject is never written on the finder's word alone.
 */
export function writeSetOf(plan: Pick<RelinkPlan, 'rows'>): WriteSet {
  const upserts = new Map<string, CapturedFollowOn>();
  const clears: WriteSet['clears'] = [];
  let held = 0;
  for (const r of plan.rows) {
    const proposes = r.action === 'changed' || r.action === 'newly_linked';
    if (proposes && r.new_link_verdict === 'suspect') { held++; continue; }
    if (proposes && r.new_row) upserts.set(r.new_row.contract_id, r.new_row);
    if ((r.action === 'changed' || r.action === 'removed') && r.contract_id && r.parent_piid) {
      clears.push({ contract_id: r.contract_id, expected_predecessor: r.parent_piid, old_followon_captured_at: r.old_followon_captured_at });
    }
  }
  return { upserts: [...upserts.values()], clears, held_back_suspect: held };
}

export async function applyWriteSet(ws: WriteSet, w: RelinkWriter): Promise<{ upserted: number; cleared: number; clear_skipped: number }> {
  let upserted = 0, cleared = 0, clear_skipped = 0;
  for (const row of ws.upserts) { await w.upsertFollowOn(row); upserted++; }
  for (const c of ws.clears) { if (await w.clearLink(c.contract_id, c.expected_predecessor)) cleared++; else clear_skipped++; }
  return { upserted, cleared, clear_skipped };
}

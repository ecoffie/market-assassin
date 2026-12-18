/**
 * Re-link of stored follow-on links (#3153, #3171): recompute every stored link with the current finder
 * (`findFollowOnAnyWinner`) and say, per row, what would change. Pure planning plus a gated writer; the IO lives in
 * `scripts/ops/relink-stored-followons.ts`.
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
import { CHECKS, checkRow, startsWithinFlatTolerance, verdict, type CheckName, type CheckResult, type RowVerdict, type StoredLinkRow } from './stored-followon-checks';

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
  /** The selected award's own NAICS (`new_row.naics_code` falls back to the parent's, which would make the work-code check compare the parent with itself). */
  new_award_naics_code?: string | null;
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
        rows.push({ ...base(l), ...common, action: 'changed', reason_code: 'finder_names_different_award', reason: d.reasons.join('; '), new_row: d.newRow, new_award_sub_agency: d.award.awarding_sub_agency ?? null, new_award_naics_code: d.award.naics_code ?? null });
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
      else unlinkedRows.push({ ...base, action: 'newly_linked', new_piid: d.award.piid, new_outcome: d.outcome, reason_code: 'finder_links_unlinked_parent', reason: d.reasons.join('; '), similarity: d.similarity, family: d.family, new_row: d.newRow, new_award_sub_agency: d.award.awarding_sub_agency ?? null, new_award_naics_code: d.award.naics_code ?? null });
    }
  }

  const parentById = new Map([...parents, ...(unlinked ?? [])].map((p) => [p.contract_id, p]));
  reconcileProposals([...rows, ...unlinkedRows], parentById);
  return summarize(rows, unlinkedRows, links.length, unlinked ? { examined: unlinkedRows.length, population: input.unlinkedPopulation ?? null } : null);
}

const proposing = (r: RelinkRow) => (r.action === 'changed' || r.action === 'newly_linked') && !!r.new_row;
/** A proposal the stored-link checks mark suspect is held back: the parent is treated as left as stored, end to end. */
const isHeld = (r: RelinkRow) => proposing(r) && r.new_link_verdict === 'suspect';
/** A row whose stored link stays exactly as it is, so its award keeps its one predecessor. */
const isLeftAsStored = (r: RelinkRow) => r.action === 'lookup_failed' || r.action === 'unresolved' || isHeld(r);

/** The checks that need only the row and its parent. The duplicate check needs every other claim and is run last. */
function runChecks(rows: RelinkRow[], parentById: ReadonlyMap<string, RelinkParent>, claims: ReadonlyMap<string, number> | null): void {
  const asStored = (r: RelinkRow): StoredLinkRow => ({
    contract_id: r.new_row!.contract_id, piid: r.new_row!.piid, predecessor_piid: r.parent_piid, data_source: r.new_row!.data_source,
    incumbent_uei: r.new_row!.incumbent_uei, awarding_sub_agency: r.new_award_sub_agency ?? null, naics_code: r.new_award_naics_code ?? null,
    psc_code: r.new_row!.psc_code, period_of_performance_start: r.new_row!.period_of_performance_start,
  });
  for (const r of rows.filter(proposing)) {
    const p = r.parent_contract_id ? parentById.get(r.parent_contract_id) ?? null : null;
    // A held row's own award is not in the claims, so count it back: a row held for a duplicate must stay held (no flip-flop).
    const res = checkRow(asStored(r), p, claims ? (claims.get(norm(r.new_piid)) ?? 0) + (isHeld(r) ? 1 : 0) : 0);
    r.new_link_checks = res;
    r.new_link_verdict = verdict(res);
    r.new_link_flat30 = startsWithinFlatTolerance(asStored(r), p);
  }
}

/** How many claims each award has: confirmed links, proposals that will be written, and the stored links left as they are. */
function claimedAwardCounts(rows: readonly RelinkRow[]): Map<string, number> {
  const m = new Map<string, number>();
  const add = (piid: string | null) => { const k = norm(piid); if (k) m.set(k, (m.get(k) ?? 0) + 1); };
  for (const r of rows) {
    if (r.action === 'kept') add(r.new_piid);
    else if (isLeftAsStored(r)) add(r.old_piid);
    else if (proposing(r)) add(r.new_piid);
  }
  return m;
}

/**
 * Run the deterministic stored-link checks (stored-followon-checks.ts) on every NEW link a plan proposes, against the award's
 * OWN sub-agency and NAICS (the row copies the parent's). The finder deliberately allows a successor that starts before the
 * parent's recorded end (bridge extensions move that end later), and the old links failed exactly there, so the plan reports
 * how many new links the same checks still flag. The duplicate check counts every claim on the award, not only the proposals.
 */
export function attachNewLinkChecks(rows: RelinkRow[], parentById: ReadonlyMap<string, RelinkParent>): void {
  runChecks(rows, parentById, claimedAwardCounts(rows));
}

/** Who owns an award that stays as stored: by normalised PIID (never the empty key) and by the stored row's contract_id (legacy rows have a null or corrupt PIID). */
interface OwnerIndex { piids: Map<string, Set<string>>; contracts: Map<string, Set<string>> }
function indexOwners(left: Iterable<RelinkRow>): OwnerIndex {
  const idx: OwnerIndex = { piids: new Map(), contracts: new Map() };
  const put = (m: Map<string, Set<string>>, k: string, parent: string) => { if (k) m.set(k, (m.get(k) ?? new Set()).add(parent)); };
  for (const r of left) {
    const parent = norm(r.parent_piid);
    put(idx.piids, norm(r.old_piid), parent);
    put(idx.contracts, r.contract_id ?? '', parent);
  }
  return idx;
}
/** The parent that owns the award a proposal would write, when it is not the proposing parent itself. */
function ownerOf(r: RelinkRow, idx: OwnerIndex): string | null {
  const mine = norm(r.parent_piid);
  const owners = [...(idx.piids.get(norm(r.new_piid)) ?? []), ...(idx.contracts.get(r.new_row?.contract_id ?? '') ?? [])];
  return owners.find((o) => o !== mine) ?? null;
}

function clearProposal(r: RelinkRow): void {
  r.new_piid = null; r.new_outcome = null; r.family = null; r.new_row = null; r.new_award_sub_agency = null; r.new_award_naics_code = null;
  delete r.new_link_checks; delete r.new_link_verdict; delete r.new_link_flat30;
}

/** A parent's second stored link was only to be cleared because the changed link replaced it; with no replacement it stays too. */
function keepSiblings(rows: RelinkRow[], parent: string, code: string, reason: string): void {
  for (const sib of rows) {
    if (sib.action === 'removed' && sib.reason_code === 'superseded_by_changed_link' && norm(sib.parent_piid) === parent) {
      sib.action = 'unresolved'; sib.reason_code = code; sib.reason = reason;
      sib.new_piid = null; sib.new_outcome = null; sib.family = null;
    }
  }
}

/**
 * A stored link left as it is still owns its award: one that could not be searched (`lookup_failed`), whose parent is not in
 * the table (`unresolved`), or whose replacement is held back as suspect. Any OTHER parent whose result would write that
 * award is blocked: nothing is written for it, and its own stored link is left as stored (`unresolved`), because who the
 * award really follows is unknown. A blocked row is itself left as stored, so its award is owned in turn: this runs to a fixed
 * point (a chain PARENT-3 -> AWARD-2 -> PARENT-2 -> AWARD-1 -> PARENT-1 failed blocks all the way down). Returns the blocked count.
 */
export function blockOwnedAwards(rows: RelinkRow[]): number {
  let blocked = 0;
  for (let again = true; again;) {
    again = false;
    for (const r of rows) {
      if (isHeld(r)) keepSiblings(rows, norm(r.parent_piid), 'replacement_held_back_suspect', `the replacement for this parent's link is held back (suspect), so this second stored link is left as stored`);
    }
    const idx = indexOwners(rows.filter(isLeftAsStored));
    for (const r of rows) {
      if (!proposing(r) || isHeld(r)) continue;
      const owner = ownerOf(r, idx);
      if (!owner) continue;
      const award = r.new_piid;
      clearProposal(r);
      r.reason_code = 'award_owned_by_unresolved_link';
      r.reason = `${award} is already linked to ${owner}, whose stored link is left as it is (lookup failed, parent not in the table, or its replacement held back); one award cannot follow two contracts, so no link is proposed for this parent until that is resolved`;
      r.action = r.action === 'newly_linked' ? 'still_unlinked' : 'unresolved';
      keepSiblings(rows, norm(r.parent_piid), 'award_owned_by_unresolved_link', `${award} is already linked to ${owner}, so this parent's replacement link is blocked and this second stored link is left as stored`);
      blocked++; again = true;
    }
  }
  return blocked;
}

/**
 * One award has one predecessor_piid, so two parents cannot both own it. Of the parents whose finder result names the same
 * award (kept, changed or newly linked), the better match keeps it: the higher similarity, then an existing stored link, then
 * the lower parent PIID. A loser is not linked at all (a stored row is removed, an unlinked parent stays unlinked). A proposal
 * held back as suspect takes no part: it can neither win nor evict a confirmed link. Mutates `rows`; returns how many claims lost.
 */
export function resolveContestedAwards(rows: RelinkRow[]): number {
  const claims = new Map<string, RelinkRow[]>();
  for (const r of rows) {
    if ((r.action === 'kept' || r.action === 'changed' || r.action === 'newly_linked') && r.new_piid && !isHeld(r)) {
      const k = norm(r.new_piid);
      claims.set(k, [...(claims.get(k) ?? []), r]);
    }
  }
  let lost = 0;
  for (const [, group] of [...claims.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (new Set(group.map((r) => norm(r.parent_piid))).size < 2) continue;
    const rank = (r: RelinkRow) => [r.similarity ?? -1, r.action === 'kept' ? 1 : 0] as const;
    const best = [...group].sort((a, b) => rank(b)[0] - rank(a)[0] || rank(b)[1] - rank(a)[1] || norm(a.parent_piid).localeCompare(norm(b.parent_piid)))[0];
    for (const r of group) {
      if (norm(r.parent_piid) === norm(best.parent_piid)) continue;
      const reason = `${r.new_piid} is the better match of ${best.parent_piid}; one award cannot follow two contracts`;
      clearProposal(r);
      r.reason_code = 'award_claimed_by_better_parent';
      r.reason = reason;
      r.action = r.action === 'newly_linked' ? 'still_unlinked' : 'removed';
      lost++;
    }
  }
  return lost;
}

/**
 * Validate every proposed link first (checks that need only the row), then settle who owns each award. The order matters: a
 * suspect proposal is held back, so it must not contest a confirmed link, and its parent's stored links are left as stored and
 * their awards reserved. Held and blocked rows only grow, so the loop ends; the final duplicate check is the last word.
 */
export function reconcileProposals(rows: RelinkRow[], parentById: ReadonlyMap<string, RelinkParent>): void {
  runChecks(rows, parentById, null);
  for (;;) {
    blockOwnedAwards(rows);
    resolveContestedAwards(rows);
    const heldBefore = rows.filter(isHeld).length;
    runChecks(rows, parentById, claimedAwardCounts(rows));
    if (rows.filter(isHeld).length === heldBefore) return;
  }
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
  /** The current values of `columns` for the rows that exist among `contractIds` (read-only; for the rollback file). */
  readRows(contractIds: string[], columns: string[]): Promise<Array<Record<string, unknown>>>;
}

export interface WriteSet {
  upserts: CapturedFollowOn[];
  clears: Array<{ contract_id: string; expected_predecessor: string; old_followon_captured_at: string | null }>;
  /** Proposed new links not written: suspect, or without an explicit consistent/unchecked verdict. Left for the hand check; their old links stay. */
  held_back_suspect: number;
  /** Proposed new links not written because their award is owned by a stored link that stays as it is (or two proposals name it). */
  held_back_owned: number;
}

const WRITABLE_VERDICTS = new Set(['consistent', 'unchecked']);
const VERDICTS = new Set(['consistent', 'unchecked', 'suspect']);

/**
 * The exact writes a plan implies: upsert the new row for changed and newly_linked; clear the old link for changed and
 * removed. Fails closed: only a proposal with an explicit `consistent` or `unchecked` verdict is written. Every other
 * proposal is held back whole, and its parent is treated as left as stored end to end: its old link is not cleared, its second
 * stored link is not cleared, and its old award stays reserved against every other parent. A proposal whose award is owned by
 * a stored link that stays (or claimed twice) is held back too. A clear is skipped when an upsert already rewrites that row.
 */
export function writeSetOf(plan: Pick<RelinkPlan, 'rows'>): WriteSet {
  const rows = plan.rows;
  const isProposal = (r: RelinkRow) => r.action === 'changed' || r.action === 'newly_linked';
  const written = new Set(rows.filter((r) => isProposal(r) && r.new_row && WRITABLE_VERDICTS.has(String(r.new_link_verdict))));
  const heldVerdict = rows.filter((r) => isProposal(r) && !written.has(r)).length;

  const blocked = new Set<RelinkRow>();
  for (let again = true; again;) {
    again = false;
    const left = rows.filter((r) => r.action === 'lookup_failed' || r.action === 'unresolved' || (isProposal(r) && !written.has(r)));
    const idx = indexOwners(left);
    const claims = new Map<string, Set<string>>();
    for (const r of rows) {
      if ((r.action === 'kept' || written.has(r)) && r.new_piid) claims.set(norm(r.new_piid), (claims.get(norm(r.new_piid)) ?? new Set()).add(norm(r.parent_piid)));
    }
    for (const r of [...written]) {
      const twice = (claims.get(norm(r.new_piid)) ?? new Set()).size > 1;
      if (ownerOf(r, idx) || twice) { written.delete(r); blocked.add(r); again = true; }
    }
  }

  const upserts = new Map<string, CapturedFollowOn>();
  for (const r of written) upserts.set(r.new_row!.contract_id, r.new_row!);
  const unwrittenParents = new Set(rows.filter((r) => isProposal(r) && !written.has(r)).map((r) => norm(r.parent_piid)));
  const clears: WriteSet['clears'] = [];
  for (const r of rows) {
    if (!r.contract_id || !r.parent_piid || upserts.has(r.contract_id)) continue;
    const clear = (r.action === 'changed' && written.has(r))
      || (r.action === 'removed' && !(r.reason_code === 'superseded_by_changed_link' && unwrittenParents.has(norm(r.parent_piid))));
    if (clear) clears.push({ contract_id: r.contract_id, expected_predecessor: r.parent_piid, old_followon_captured_at: r.old_followon_captured_at });
  }
  return { upserts: [...upserts.values()], clears, held_back_suspect: heldVerdict, held_back_owned: blocked.size };
}

/** The age a plan may have, and the clock skew it may be ahead by. */
export const MAX_PLAN_AGE_MS = 48 * 3_600_000;
const MAX_PLAN_SKEW_MS = 5 * 60_000;

/** The plan file format apply accepts. Bump it whenever the meaning of a plan row changes, so an older plan cannot drive a write. */
export const PLAN_FORMAT = 'followon-relink-plan/v3';

/** `followon-relink-2026-12-14T13-44-05-123Z[-applied]`: unique per run, so a second apply on the same day never overwrites the first one's rollback or result. */
export function uniqueRunName(nowIso: string, applied: boolean): string {
  return `followon-relink-${nowIso.replace(/[:.]/g, '-')}${applied ? '-applied' : ''}`;
}

/**
 * What apply must see in a plan before it trusts it. Returns a refusal, or null. Fails closed: the plan must be the one
 * format apply knows, built from the full live table (ownership and contest resolution only hold over the whole population,
 * and a snapshot file is not the database), a missing or unparseable `at` is not "fresh", a plan from the future is not
 * fresh, and every proposed row must carry a recognised verdict and the award's own fields.
 */
export function planRefusal(plan: { at?: unknown; rows?: unknown; format?: unknown; source?: unknown; limit_links?: unknown }, nowMs: number): string | null {
  const at = typeof plan.at === 'string' ? Date.parse(plan.at) : NaN;
  if (!Number.isFinite(at)) return 'plan has no valid "at" timestamp: re-run the dry run';
  if (at > nowMs + MAX_PLAN_SKEW_MS) return 'plan is dated in the future: re-run the dry run';
  if (nowMs - at > MAX_PLAN_AGE_MS) return 'plan is older than 48 hours: re-run the dry run';
  if (plan.format !== PLAN_FORMAT) return `plan format ${JSON.stringify(plan.format ?? null)} is not ${PLAN_FORMAT}: re-run the dry run`;
  if (plan.source !== 'database') return `plan source is ${JSON.stringify(plan.source ?? null)}, not "database": only a dry run on the live table can drive a write`;
  if (plan.limit_links !== 0) return `plan was built on a limited sample of links (limit_links ${JSON.stringify(plan.limit_links ?? null)}): only a dry run on every stored link can drive a write`;
  if (!Array.isArray(plan.rows)) return 'plan has no rows: re-run the dry run';
  for (const r of plan.rows as RelinkRow[]) {
    if (r.action !== 'changed' && r.action !== 'newly_linked') continue;
    if (!r.new_row) return `plan row ${r.parent_piid} (${r.action}) has no new row: re-run the dry run`;
    if (!VERDICTS.has(String(r.new_link_verdict))) return `plan row ${r.parent_piid} (${r.action}) has no valid new_link_verdict: re-run the dry run`;
    if (r.new_award_sub_agency === undefined || r.new_award_naics_code === undefined) {
      return 'plan was made before the award sub-agency and NAICS checks (same_sub_agency and same_work_code compared the parent with itself): re-run the dry run';
    }
  }
  return null;
}

/** The rows an apply's upserts would overwrite, as they are now (read-only). A row not in the map does not exist: the upsert would create it. */
export async function existingUpsertRows(ws: Pick<WriteSet, 'upserts'>, w: Pick<RelinkWriter, 'readRows'>, columns?: string[]): Promise<Map<string, Record<string, unknown>>> {
  const existing = new Map<string, Record<string, unknown>>();
  if (!ws.upserts.length) return existing;
  const cols = columns ?? Object.keys(ws.upserts[0]);
  const ids = ws.upserts.map((u) => u.contract_id);
  for (let i = 0; i < ids.length; i += 100) {
    for (const row of await w.readRows(ids.slice(i, i + 100), cols)) existing.set(String(row.contract_id), row);
  }
  return existing;
}

/**
 * The rollback file: what apply is about to change, captured before any write. A link it clears is saved as it was; a row an
 * upsert overwrites is saved whole (the columns the upsert sets); a row an upsert creates is noted so it can be found.
 * `overwritten` is how many upserts replace a row that already exists.
 */
export async function rollbackLines(ws: WriteSet, w: Pick<RelinkWriter, 'readRows'>): Promise<{ lines: string[]; overwritten: number }> {
  const lines = ws.clears.map((c) => JSON.stringify({ kind: 'cleared_link', contract_id: c.contract_id, predecessor_piid: c.expected_predecessor, followon_captured_at: c.old_followon_captured_at }));
  const existing = await existingUpsertRows(ws, w);
  let overwritten = 0;
  for (const u of ws.upserts) {
    const row = existing.get(u.contract_id);
    if (row) overwritten++;
    lines.push(JSON.stringify(row ? { kind: 'overwritten_row', contract_id: u.contract_id, row } : { kind: 'inserted_row', contract_id: u.contract_id }));
  }
  return { lines, overwritten };
}

/** How many of a plan's upserts overwrite a row that already exists (read-only). The dry run reports it, and apply refuses if it changed. */
export async function countOverwrites(ws: Pick<WriteSet, 'upserts'>, w: Pick<RelinkWriter, 'readRows'>): Promise<number> {
  return (await existingUpsertRows(ws, w, ['contract_id'])).size;
}

export async function applyWriteSet(ws: WriteSet, w: RelinkWriter): Promise<{ upserted: number; cleared: number; clear_skipped: number }> {
  let upserted = 0, cleared = 0, clear_skipped = 0;
  for (const row of ws.upserts) { await w.upsertFollowOn(row); upserted++; }
  for (const c of ws.clears) { if (await w.clearLink(c.contract_id, c.expected_predecessor)) cleared++; else clear_skipped++; }
  return { upserted, cleared, clear_skipped };
}

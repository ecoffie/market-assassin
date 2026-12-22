/**
 * Recompete outcome: did the incumbent keep the work, lose it to a named winner, get a bridge, or is it unknown?
 *
 * ONE place that turns a stored follow-on link into a customer-facing outcome, for every surface (Expiring Contracts
 * panel, Maps recompete drawer, find_opportunities Coming back, get_expiring_contracts — CLAUDE.md rule 9).
 *
 * It reads ONLY links whose source is in VERIFIED_FOLLOW_ON_SOURCES (the #3153 guard, unverified-follow-on.ts). While that
 * list is empty (today: the legacy cohort is ~84% wrong, and usaspending_followon_v2 is still being hand-checked), every
 * outcome is `unknown`, and the loader does not even query. When Eric adds a source to the verified list, outcomes light up
 * with no UI change.
 *
 * Unknown is never zero and never "not recompeted": a missing or withheld link is silence about the follow-on, not a claim
 * that there was none.
 *
 * Kept vs lost compares the winner's UEI with the parent incumbent's UEI. A missing UEI on either side is `unknown` (a
 * name match is not proof). `bridged` is part of the vocabulary but no stored field signals a bridge or extension yet, so
 * nothing produces it today.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { VERIFIED_FOLLOW_ON_SOURCES } from './unverified-follow-on';

export type FollowOnOutcomeStatus = 'kept' | 'lost' | 'bridged' | 'unknown';

export type FollowOnOutcome = {
  status: FollowOnOutcomeStatus;
  /** The follow-on award's holder, named only on a verified link. */
  winner_name: string | null;
  winner_uei: string | null;
  follow_on_piid: string | null;
  /** One line a surface can show as is. Unknown reads "Follow-on not established yet", never "not recompeted". */
  label: string;
  /** Why this status: the verified source, or why it is unknown. */
  basis: string;
};

/** A stored follow-on row, as the loader selects it. */
export type FollowOnLinkRow = {
  predecessor_piid: string | null;
  piid: string | null;
  incumbent_name: string | null;
  incumbent_uei: string | null;
  data_source: string | null;
  period_of_performance_start: string | null;
};

export const FOLLOW_ON_LINK_SELECT = 'predecessor_piid, piid, incumbent_name, incumbent_uei, data_source, period_of_performance_start';

export const UNKNOWN_OUTCOME_LABEL = 'Follow-on not established yet';

const norm = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');

export function unknownOutcome(basis: string): FollowOnOutcome {
  return { status: 'unknown', winner_name: null, winner_uei: null, follow_on_piid: null, label: UNKNOWN_OUTCOME_LABEL, basis };
}

/**
 * The outcome for one parent contract, from the follow-on rows loaded for it. Rows from an unverified source are ignored
 * here even if a caller passes them (defence in depth: the loader already filters by source).
 */
export function followOnOutcome(
  parent: { piid?: string | null; incumbent_uei?: string | null },
  rows: readonly FollowOnLinkRow[],
  verifiedSources: readonly string[] = VERIFIED_FOLLOW_ON_SOURCES,
): FollowOnOutcome {
  const piid = norm(parent.piid);
  if (!piid) return unknownOutcome('no contract number on the record');
  if (!verifiedSources.length) return unknownOutcome('no follow-on source is verified yet');
  const links = rows
    .filter((r) => norm(r.predecessor_piid) === piid && typeof r.data_source === 'string' && verifiedSources.includes(r.data_source))
    .sort((a, b) => String(a.period_of_performance_start ?? '9999').localeCompare(String(b.period_of_performance_start ?? '9999')));
  const link = links[0];
  if (!link) return unknownOutcome('no verified follow-on link for this contract');
  const winnerUei = norm(link.incumbent_uei);
  const parentUei = norm(parent.incumbent_uei);
  const base = { winner_name: link.incumbent_name, winner_uei: link.incumbent_uei, follow_on_piid: link.piid };
  if (!winnerUei || !parentUei) {
    return { status: 'unknown', ...base, label: UNKNOWN_OUTCOME_LABEL, basis: `verified follow-on ${link.piid ?? '(no contract number)'} found, but a UEI is missing, so kept or lost cannot be told` };
  }
  if (winnerUei === parentUei) {
    return { status: 'kept', ...base, label: 'Kept by the incumbent', basis: `verified follow-on ${link.piid ?? '(no contract number)'} (${link.data_source}) is held by the same UEI` };
  }
  const who = (link.incumbent_name || '').trim() || 'another company';
  return { status: 'lost', ...base, label: `Lost to ${who}`, basis: `verified follow-on ${link.piid ?? '(no contract number)'} (${link.data_source}) is held by a different UEI` };
}

/** Most contract numbers looked up in one query; parents past it are "not looked up", never "no link". */
export const FOLLOW_ON_LOOKUP_LIMIT = 200;

/**
 * The verified follow-on lookup with its own status, so an outcome's basis says what actually happened:
 *   ok      = the query ran for `looked_up`;
 *   skipped = no verified source (today) or no contract numbers, so nothing was queried;
 *   failed  = the query errored, so nothing is known.
 * A parent outside `looked_up` (past FOLLOW_ON_LOOKUP_LIMIT) was not looked up.
 */
export type FollowOnLookup = { status: 'ok' | 'skipped' | 'failed'; rows: FollowOnLinkRow[]; looked_up: string[] };

const piidKey = (p: unknown): string => (typeof p === 'string' ? p.trim() : '');

export async function lookupVerifiedFollowOns(
  client: Pick<SupabaseClient, 'from'> | (() => Pick<SupabaseClient, 'from'>),
  piids: readonly (string | null | undefined)[],
  verifiedSources: readonly string[] = VERIFIED_FOLLOW_ON_SOURCES,
): Promise<FollowOnLookup> {
  const keys = [...new Set(piids.map(piidKey).filter(Boolean))];
  if (!verifiedSources.length || !keys.length) return { status: 'skipped', rows: [], looked_up: [] };
  const looked_up = keys.slice(0, FOLLOW_ON_LOOKUP_LIMIT);
  try {
    const c = typeof client === 'function' ? client() : client;
    const { data, error } = await c
      .from('recompete_opportunities')
      .select(FOLLOW_ON_LINK_SELECT)
      .in('predecessor_piid', looked_up)
      .in('data_source', [...verifiedSources]);
    if (error || !Array.isArray(data)) return { status: 'failed', rows: [], looked_up: [] };
    return { status: 'ok', rows: data as unknown as FollowOnLinkRow[], looked_up };
  } catch {
    return { status: 'failed', rows: [], looked_up: [] };
  }
}

/**
 * Follow-on rows for these parent contract numbers, from VERIFIED sources only. With no verified source (today) it returns
 * [] without touching the database, so the dark display costs nothing. A query error is unknown (empty), never a claim.
 */
export async function loadVerifiedFollowOns(
  client: Pick<SupabaseClient, 'from'> | (() => Pick<SupabaseClient, 'from'>),
  piids: readonly (string | null | undefined)[],
  verifiedSources: readonly string[] = VERIFIED_FOLLOW_ON_SOURCES,
): Promise<FollowOnLinkRow[]> {
  return (await lookupVerifiedFollowOns(client, piids, verifiedSources)).rows;
}

/**
 * Outcomes for a list of parents in one load (one query at most). The basis is accurate about the lookup (Reviewer A,
 * #3236): a failed query reads "follow-on lookup failed" and a parent past the per-query limit reads "not looked up",
 * never "no verified follow-on link". Every one of them is still unknown.
 */
export async function outcomesFor<T extends { piid?: string | null; incumbent_uei?: string | null }>(
  client: Pick<SupabaseClient, 'from'> | (() => Pick<SupabaseClient, 'from'>),
  parents: readonly T[],
  verifiedSources: readonly string[] = VERIFIED_FOLLOW_ON_SOURCES,
): Promise<FollowOnOutcome[]> {
  const lookup = await lookupVerifiedFollowOns(client, parents.map((p) => p.piid), verifiedSources);
  const looked = new Set(lookup.looked_up.map((k) => k.toUpperCase()));
  return parents.map((p) => {
    if (lookup.status === 'failed' && piidKey(p.piid)) return unknownOutcome('follow-on lookup failed');
    if (lookup.status === 'ok' && piidKey(p.piid) && !looked.has(piidKey(p.piid).toUpperCase())) {
      return unknownOutcome(`not looked up: more than ${FOLLOW_ON_LOOKUP_LIMIT} contracts in one request`);
    }
    return followOnOutcome(p, lookup.rows, verifiedSources);
  });
}

/** Host rule for MCP tools that return follow_on_outcome. */
export const FOLLOW_ON_OUTCOME_RULE =
  'FOLLOW-ON OUTCOME: a recompete row may carry follow_on_outcome {status, winner_name, label, basis}. status "kept" or "lost" comes only from a verified follow-on link: '
  + 'say "Kept by the incumbent" or "Lost to <winner_name>". status "unknown" means the follow-on is not established: say nothing, or "follow-on not established yet" if asked. '
  + 'Never say "not recompeted", "no follow-on" or zero for unknown, and never infer kept or lost from anything else.';

/** The per-row shape for list surfaces: unknown is just {status:'unknown'} (no repeated copy); kept/lost keep winner and basis. */
export type CompactFollowOnOutcome =
  | { status: 'unknown' }
  | { status: Exclude<FollowOnOutcomeStatus, 'unknown'>; winner_name: string | null; label: string; basis: string };

export function compactFollowOnOutcome(o: FollowOnOutcome): CompactFollowOnOutcome {
  return o.status === 'unknown' ? { status: 'unknown' } : { status: o.status, winner_name: o.winner_name, label: o.label, basis: o.basis };
}

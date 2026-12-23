/**
 * MCP tool: get_award_detail — the full USASpending detail for one federal award.
 *
 * Turns a PIID (contract number) OR a USASpending generated_internal_id into the
 * award's real shape: obligated → ceiling (base_and_all_options_value, the true prize
 * size), the parent IDV/vehicle you must hold to compete, period of performance (the
 * recompete-timing window), recipient, NAICS/PSC, and the funding account.
 *
 * Reuses the Award Intelligence spine (src/lib/usaspending/award-detail.ts) — the same
 * resolver the app's award drawer + bid/no-bid grounding use. Public USASpending data
 * (commodity, metered). Transport-agnostic pure fn — same pattern as the other tools.
 *
 * Data-first: `_meta` (grounded/degraded) ALWAYS ships. `_ai_hint` is OFF by default
 * (mcpFlags.aiHint). credits: 10 (a resolve + a detail fetch; both free upstream).
 */
import {
  matchesNarrowing,
  resolvePiidToIdChecked,
  type AwardCandidate,
  type AwardDetail,
  type PiidNarrowing,
} from '@/lib/usaspending/award-detail';
import {
  buildRecordChecksBlock,
  fetchParentAwardContext,
  recordChecksNote,
  type ParentAwardContext,
} from '@/lib/usaspending/award-detail-context';
import { fetchAwardDetailOrWarehouse, INTERACTIVE_PIID_SEARCH_BUDGET_MS, RETRY_REFUSAL_WITHIN_MS, warehouseAwardDetail, warehouseCandidateForPiid } from '@/lib/usaspending/award-warehouse';
import { mcpFlags } from '@/lib/mcp/flags';
import type { ResultState } from '@/lib/mcp/result-contract';
import type { RecordChecks } from '@/lib/usaspending/record-checks';

export { recordChecksNote, type ParentAwardContext };
import {
  computeAwardStatus,
  probeSuccessor,
  SUCCESSOR_PROBE_WITHIN_DAYS,
  type AwardStatus,
  type AwardStatusResult,
  type SuccessorProbe,
} from '@/lib/usaspending/award-status';
import {
  ANNOUNCED_SOURCE_TAG,
  defaultDodAwardsSource,
  unstatedAwardFields,
  type AnnouncedAward,
  type AnnouncedCorrection,
  type DodAwardsSource,
} from '@/lib/dod-contracts/lookup';
import type { AwardAnnouncement } from '@/lib/dod-contracts/award-fill';
import { timedAnnouncementForAward, timedResolveAnnounced, type DodSourceFor } from '@/lib/dod-contracts/timed-check';

export interface AwardDetailInput {
  /** Contract number (PIID), e.g. "140F0822D0024". */
  piid?: string;
  /** USASpending generated_internal_id, if you already have it (skips the resolve). */
  id?: string;
  /** Parent vehicle PIID (the IDV this order sits under). Narrows a contract number shared by several awards. */
  parent_piid?: string;
  /** Awarding agency or sub-agency (name or acronym, e.g. "NIH"). Narrows a shared contract number. */
  agency?: string;
  /** Recipient (vendor) name. Narrows a shared contract number. */
  recipient?: string;
  /** Recipient UEI. Narrows a shared contract number exactly. */
  recipient_uei?: string;
}

/** Candidates listed for an ambiguous contract number (the full count is in candidates_total). */
export const AWARD_CANDIDATES_SHOWN = 50;

export interface AwardDetailResult {
  queried: { piid?: string; id?: string; parent_piid?: string; agency?: string; recipient?: string; recipient_uei?: string };
  award: AwardDetail | null;
  /**
   * #3465: when the contract number names more than one award (task-order PIIDs are reused under different parent
   * vehicles), `award` is null and these are the awards it matched. Nothing is chosen: ask which one, or call again
   * with parent_piid (or recipient / recipient_uei / agency, or the candidate's generated id as `id`).
   */
  candidates?: AwardCandidate[];
  candidates_total?: number;
  /** One instruction for the host when `candidates` is present. */
  disambiguation?: string;
  /**
   * Computed against TODAY from the current period-of-performance end (inclusive). 'unknown' when
   * there is no award or no end date.
   */
  status: AwardStatus;
  /** Whole days from today to the end date; negative once expired; null when unknown. */
  days_until_end: number | null;
  status_basis: AwardStatusResult['status_basis'] | null;
  /**
   * Likely follow-on probe, run when the award is expired or ends within
   * SUCCESSOR_PROBE_WITHIN_DAYS. state: candidates | none_found (checked, with what was checked) |
   * not_checked | unavailable (source error, NOT a "none").
   */
  successor: SuccessorProbe | null;
  /**
   * Compact parent vehicle (IDV) context when `award` is an order under a vehicle: parent PIID, recipient,
   * NAICS/PSC, description, and period. `status: 'unknown'` when the order names a parent that could not be
   * fetched (never omitted silently, never zero); `null` for standalone contracts or when no award was returned.
   */
  parent_award: ParentAwardContext | null;
  /**
   * What Mindy checked in this record and what it found (record-checks.ts). Always ships with a grounded award:
   * a host must not present a field listed in passed_through as verified, and must show an issue as
   * "the record says X; the evidence points to Y", never silently pick one.
   */
  record_checks: (RecordChecks & { note: string }) | null;
  /**
   * Present when `award` is null and the contract number matches an announced Defense award: the award's contractor(s),
   * amount, date, buying command and description. `award` stays null (no full record fields are invented).
   */
  announced_award?: AnnouncedAward;
  /**
   * Announced orders or modifications referencing this contract, newest first. Each amount is that action's value,
   * never the award's. Present without `announced_award` when only modifications or referencing orders are on file.
   */
  related_announced_actions?: AnnouncedAward[];
  /**
   * No award record, and more than one DIFFERENT announced award claims this contract number (different amount, firm or
   * work location). All are listed; none is presented as the award.
   */
  announced_awards_sharing_number?: AnnouncedAward[];
  /** DoD CORRECTION notices for this contract that could not be tied to one announced action. State them as unplaced. */
  announced_unmatched_corrections?: AnnouncedCorrection[];
  /**
   * A Department of Defense award that IS in the record: the matching DoD announcement beside it. `fields` lists the
   * description, work location, completion date and (multiple awards) every firm, each with the record's value first,
   * the announcement's beside it, its source ("from DoD announcement, <first-post date>") and `filled` = true only where
   * the record is empty. Never an amount. `matched` is the full announcement paragraph.
   */
  dod_announcement?: AwardAnnouncement;
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean; // an award was resolved + fetched
    degraded: boolean; // the wrapper errored (USASpending unreachable) — not a genuine miss
    resolved_id: string | null;
    /** Announced-award check, run only when no award record was returned for a contract number. */
    /** not_checked: USAspending was unreachable, so a published award cannot be ruled out. */
    announced_award_check?: 'found' | 'none_found' | 'unavailable' | 'not_checked';
    announced_award_source?: typeof ANNOUNCED_SOURCE_TAG;
    /**
     * Set when no award record came back but the announced-award check decides what the result means (the shared
     * contract would otherwise read grounded=false as a verified zero): results = an announced award is returned;
     * partial = only announced modifications or orders referencing this contract; unavailable = the check failed.
     */
    result_state?: Extract<ResultState, 'results' | 'partial' | 'unavailable'>;
    incomplete_reason?: string;
    /**
     * How the contract number resolved (#3465): found (one award), ambiguous (several; see candidates), capped (more
     * than the search cap and narrowing left 0 or 1), not_found (every group answered, none matched), unavailable.
     */
    resolution?: 'found' | 'ambiguous' | 'capped' | 'not_found' | 'unavailable' | 'id_given';
    /** How many awards the contract number matched before narrowing (null when not searched). */
    piid_matches?: number | null;
    /** An ambiguous or capped answer chose no award, so it is not charged (credit-integrity precedence 1). */
    billing_outcome?: 'nonbillable_invalid_input' | 'nonbillable_system_failure';
    /**
     * mindy_warehouse: live USAspending could not answer, so `award` (or the one candidate) is from Mindy's weekly
     * warehouse. warehouse_as_of = when it was built; not_available lists what it cannot give (unknown, not "none").
     */
    data_source?: 'mindy_warehouse';
    warehouse_as_of?: string | null;
    not_available?: string[];
  };
}

/** The DoD source for one time-boxed check: the injected one (tests), else production cancelled by the box's signal. */
const dodSourceFor = (injected: DodAwardsSource | null | undefined): DodSourceFor =>
  (signal) => (injected !== undefined ? injected : defaultDodAwardsSource({ signal }));

export async function getAwardDetail(
  input: AwardDetailInput,
  opts: { now?: Date; fetcher?: typeof fetch; announcedSource?: DodAwardsSource | null; warehouse?: { detail: typeof warehouseAwardDetail; candidate: typeof warehouseCandidateForPiid } } = {},
): Promise<AwardDetailResult> {
  const now = opts.now ?? new Date();
  const piid = String(input.piid ?? '').trim();
  const rawId = String(input.id ?? '').trim();
  let degraded = false;
  let id: string | null = rawId || null;
  let award: AwardDetail | null = null;

  // #2432: an upstream failure is UNAVAILABLE (degraded, non-billable), never "no such award". A transient failure
  // gets one immediate retry, the same request the customer would otherwise have to re-ask for.
  let unavailableReason: string | null = null;
  let timedOut = false; // out of time, not refused: asking again would only wait again
  const narrowing: PiidNarrowing = {
    parentPiid: input.parent_piid, agency: input.agency, recipient: input.recipient, recipientUei: input.recipient_uei,
  };
  const fetcher = opts.fetcher ?? fetch;
  let resolution: NonNullable<AwardDetailResult['_meta']['resolution']> = rawId ? 'id_given' : 'not_found';
  let piidMatches: number | null = null;
  let candidates: AwardCandidate[] | null = null;
  let cappedReason: string | null = null;
  let warehouseCandidate: AwardCandidate | null = null;
  const lookup = async (): Promise<void> => {
    unavailableReason = null;
    timedOut = false;
    if (!rawId && piid) {
      // #3465: never pick one of several awards sharing this PIID. Only `found` yields an id.
      const r = await resolvePiidToIdChecked(piid, fetcher, narrowing, { budgetMs: INTERACTIVE_PIID_SEARCH_BUDGET_MS });
      if (r.state === 'unavailable') { unavailableReason = r.reason; timedOut = !!r.timedOut; resolution = 'unavailable'; return; }
      resolution = r.state;
      piidMatches = r.matched;
      candidates = r.state === 'ambiguous' || r.state === 'capped' ? r.candidates : null;
      cappedReason = r.state === 'capped' ? r.reason : r.state === 'ambiguous' && r.capped ? 'the search stopped at its cap; more awards may share this number' : null;
      id = r.state === 'found' ? r.value : null;
    }
    if (id) {
      const d = await fetchAwardDetailOrWarehouse(id, fetcher, { warehouse: opts.warehouse?.detail });
      if (d.state === 'unavailable') { unavailableReason = d.reason; timedOut = !!d.timedOut; return; }
      award = d.state === 'found' ? d.value : null;
    }
  };
  try {
    const startedAt = Date.now();
    await lookup();
    // One more try after a quick refusal (a 403 or 5xx). Never after a long wait: Ask Mindy allows 45 s for the whole call.
    if (unavailableReason && !timedOut && Date.now() - startedAt < RETRY_REFUSAL_WITHIN_MS) await lookup();
    if (unavailableReason) {
      console.error('[mcp:get_award_detail] USASpending unavailable:', unavailableReason);
      // The number could not be searched live. The warehouse keeps one award per number, so it can only offer a candidate.
      // A filter the stored award contradicts, or cannot confirm (it holds no UEI or agency here), means no candidate.
      if (!id && piid) {
        const stored = await (opts.warehouse?.candidate ?? warehouseCandidateForPiid)(piid);
        if (stored && matchesNarrowing(stored, narrowing)) warehouseCandidate = stored;
      }
      degraded = true;
    }
  } catch (err) {
    degraded = true;
    console.error('[mcp:get_award_detail] lookup failed:', err);
  }

  const grounded = !!award;
  const statusResult = award ? computeAwardStatus(award, now) : null;
  let successor: SuccessorProbe | null = null;
  const fromWarehouse = (award as AwardDetail | null)?.dataSource === 'mindy_warehouse';
  if (award && statusResult) {
    const days = statusResult.days_until_end;
    const due = statusResult.status === 'expired' || (days !== null && days <= SUCCESSOR_PROBE_WITHIN_DAYS);
    if (due && !fromWarehouse) {
      try {
        successor = await probeSuccessor(award, statusResult.status_basis.end_date_used, now, opts.fetcher ?? fetch);
      } catch (err) {
        console.error('[mcp:get_award_detail] successor probe failed:', err);
        successor = null;
      }
    } else {
      successor = {
        state: 'not_checked',
        candidates: [],
        checked: { piid_office_prefix: null, naics: null, psc: null, start_window: null, award_types: '', rows_seen: 0, same_office_same_code_rows: 0, truncated: false },
        method: '',
        note: due
          ? 'USASpending is not answering, so follow-on awards were not checked. This is not "no successor".'
          : `Award is active with more than ${SUCCESSOR_PROBE_WITHIN_DAYS} days remaining; no successor probe run.`,
      };
    }
  }
  const narrowed = Object.fromEntries(
    (['parent_piid', 'agency', 'recipient', 'recipient_uei'] as const)
      .map((k) => [k, String(input[k] ?? '').trim()])
      .filter(([, v]) => v),
  );
  const foundAward = award as AwardDetail | null;
  const parent_award = foundAward
    ? await fetchParentAwardContext(
        { id: foundAward.parentIdvId, piid: foundAward.parentIdvPiid, selfId: foundAward.generatedId },
        { fetcher: opts.fetcher },
      )
    : null;
  const result: AwardDetailResult = {
    queried: { ...(piid ? { piid } : {}), ...(rawId ? { id: rawId } : {}), ...narrowed },
    award: foundAward,
    status: statusResult?.status ?? 'unknown',
    days_until_end: statusResult?.days_until_end ?? null,
    status_basis: statusResult?.status_basis ?? null,
    successor,
    parent_award,
    record_checks: buildRecordChecksBlock(foundAward?.recordChecks),
    _meta: { grounded, degraded, resolved_id: id, resolution, piid_matches: piidMatches },
  };
  // Live USAspending could not answer and the weekly warehouse did. Not charged: before this fallback the same call was a
  // free failure, and the offers and competition facts the caller pays for are still missing.
  if (foundAward && fromWarehouse) {
    Object.assign(result._meta, {
      data_source: 'mindy_warehouse', warehouse_as_of: foundAward.dataAsOf ?? null, not_available: foundAward.notInWarehouse ?? [],
      result_state: 'partial', incomplete_reason: 'live_source_unavailable', billing_outcome: 'nonbillable_system_failure',
    } satisfies Partial<AwardDetailResult['_meta']>);
  }
  const offered = warehouseCandidate as AwardCandidate | null;
  if (degraded && offered) {
    result.candidates = [offered];
    result.disambiguation = `USASpending could not be searched for ${piid} just now. Mindy's own warehouse has an award with this number (${offered.recipient ?? 'recipient not stated'}), but other awards can share it, so it is not confirmed. If it is the one meant, call get_award_detail with id = ${offered.generatedId}.`;
    result._meta.data_source = 'mindy_warehouse';
  }
  // Several awards (or a capped search) and none chosen: list them, ask, charge nothing. No announced-award fallback:
  // USAspending HAS awards for this number, so an announcement lookup could only attach an unrelated record.
  const listed = candidates as AwardCandidate[] | null;
  const resolved = resolution as NonNullable<AwardDetailResult['_meta']['resolution']>;
  const undecided = !award && !degraded && (resolved === 'ambiguous' || resolved === 'capped');
  if (undecided) {
    const all = listed ?? [];
    result.candidates = all.slice(0, AWARD_CANDIDATES_SHOWN);
    result.candidates_total = all.length;
    result.disambiguation = resolved === 'ambiguous'
      ? `Contract number ${piid} names ${all.length} different awards${cappedReason ? ` (${cappedReason})` : ''}. Do not present any one of them as the award. Ask which one is meant, or call get_award_detail again with parent_piid (the vehicle), recipient, recipient_uei, agency, or the chosen candidate's generatedId as id.`
      : `Contract number ${piid} matched more awards than the search returns (${cappedReason}). ${all.length ? 'One candidate fits the filters given, but another may sit past the cap: confirm it before relying on it.' : 'None of the returned awards fit the filters given.'} Narrow with parent_piid (the vehicle), or pass the full award id as id.`;
    result._meta.result_state = 'partial';
    result._meta.incomplete_reason = resolved === 'ambiguous' ? 'ambiguous_contract_number' : 'piid_search_capped';
    result._meta.billing_outcome = 'nonbillable_invalid_input';
  }

  // Narrowing removed every award of a contract number USAspending HAS (Reviewer A on #3471): not "no such award".
  // Say how many awards it matched, charge nothing, and never run the announced-award fallback (an announcement could
  // only attach an unrelated record).
  const matchedCount = (piidMatches as number | null) ?? 0;
  const excludedAll = !award && !degraded && !undecided && resolved === 'not_found' && matchedCount > 0;
  if (excludedAll) {
    result.candidates_total = 0;
    result.disambiguation = `Contract number ${piid} matched ${matchedCount} award${matchedCount === 1 ? '' : 's'} on USAspending, but none fit the filters given (${Object.entries(narrowed).map(([k, v]) => `${k}: ${v}`).join(', ')}). This is not "no such award". Remove or change a filter, or pass the award's full id as id.`;
    result._meta.result_state = 'partial';
    result._meta.incomplete_reason = 'narrowing_excluded_all';
    result._meta.billing_outcome = 'nonbillable_invalid_input';
  }

  // No award record for this contract number: an announced Defense award fills the gap (record fields stay null).
  // Only after USAspending ANSWERED "no such award": during an outage (degraded) the award may well be published, so
  // the response stays degraded and the announcement is not checked.
  let announced: AnnouncedAward | null = null;
  if (!award && piid && degraded) {
    result._meta.announced_award_check = 'not_checked';
  } else if (!award && piid && !undecided && !excludedAll) {
    // A miss checks announcements; an ambiguous or capped contract number never does (#3465): USAspending HAS awards
    // for it, so an announcement could only attach an unrelated record.
    // The shared decision (resolveAnnouncedForContract), also used by the app's /api/app/award-detail (rule 9), with the
    // same time box: a slow check reads as unavailable, never a hung tool call. A modification's or referencing order's
    // amount is that action's value, never the award's: with only those on file, they are listed as related actions and
    // no announced_award is shown.
    const r = await timedResolveAnnounced(dodSourceFor(opts.announcedSource), piid);
    result._meta.announced_award_check = r.check;
    if (r.check === 'unavailable') console.error('[mcp:get_award_detail] announced awards unavailable:', r.unavailable_reason);
    announced = r.announced;
    if (r.check === 'found') {
      if (announced) result.announced_award = announced;
      if (r.shared?.length) result.announced_awards_sharing_number = r.shared;
      if (r.related.length) result.related_announced_actions = r.related;
      if (r.unmatched_corrections?.length) result.announced_unmatched_corrections = r.unmatched_corrections;
      result._meta.announced_award_source = ANNOUNCED_SOURCE_TAG;
    }
    // grounded stays false (no award record was fetched), so say what the result is: never a verified zero when an
    // announced award or related actions are returned, or when the announcement check could not run.
    if (r.result_state) result._meta.result_state = r.result_state;
    if (r.incomplete_reason) result._meta.incomplete_reason = r.incomplete_reason;
  }

  // A Defense award that IS in the record: attach the DoD announcement beside it. Only empty record fields are filled,
  // each labelled with its source; official values are never changed and amounts are never taken from the announcement.
  if (award) {
    const block = await timedAnnouncementForAward(dodSourceFor(opts.announcedSource), award, piid || (award as AwardDetail).awardId);
    if (block.check !== 'not_applicable') {
      result.dod_announcement = block;
      if (block.check === 'unavailable') console.error('[mcp:get_award_detail] DoD announcement check unavailable');
    }
  }

  if (mcpFlags.aiHint) {
    const hintedAward = result.award;
    const holder = hintedAward?.recipientMasked
      ? `Award ${hintedAward.awardId} has a masked recipient; the actual holder is unknown`
      : `${hintedAward?.recipientName} holds ${hintedAward?.awardId}`;
    const isPartialAnnounced = announced?.parse_status === 'partial';
    const partialMissing = announced && announced.parse_status === 'partial' ? unstatedAwardFields(announced) : [];
    const partialMissingList = partialMissing.join(', ');
    const partialSummaryNote = isPartialAnnounced
      ? ` Partially parsed announcement${partialMissingList ? ` — not stated: ${partialMissingList}` : ' — some fields are not stated'}.`
      : '';
    const partialUseNote = isPartialAnnounced
      ? ` This is a partially parsed announcement${partialMissingList ? ` (not stated: ${partialMissingList})` : ''}: explicitly state which fields are not stated rather than stating them with full confidence.`
      : '';
    const warehouseNote = fromWarehouse && hintedAward
      ? ` Source: Mindy's weekly warehouse${hintedAward.dataAsOf ? `, built ${hintedAward.dataAsOf}` : ''}, because live USASpending did not answer. Not available from it (unknown, not "none"): ${(hintedAward.notInWarehouse ?? []).join(', ')}. Say so, and offer to retry later.`
      : '';
    const relatedCount = result.related_announced_actions?.length ?? 0;
    const sharedCount = result.announced_awards_sharing_number?.length ?? 0;
    const dodBlock = result.dod_announcement;
    const announcementNote = dodBlock?.check === 'found'
      ? dodBlock.shared?.length
        ? ` ${dodBlock.shared.length} different DoD announcements name this contract number (dod_announcement.shared): show all, pick none.`
        : !dodBlock.matched && dodBlock.note
        ? ` dod_announcement.note: ${dodBlock.note} Say so; never use that announcement's fields for this award.`
        : dodBlock.fields.length
        ? ` dod_announcement adds the DoD announcement: for each field show the record's value first and the announcement's beside it with its source label; where official is null, the announcement fills the gap (labelled). Never replace a record value or take an amount from the announcement. A field with conflict=true disagrees with the record: say so with its note (official record first). work_location_statement is what DoD stated instead of a location (e.g. determined with each order): show it as that statement, never as a place.`
        : ''
      : '';
    result._ai_hint = {
      summary: announced
        ? `${announced.contractors.map((c) => c.name).join('; ') || 'Contractor not stated'} — ${announced.multiple_award ? `shared ceiling ${announced.shared_ceiling_usd != null ? `$${announced.shared_ceiling_usd.toLocaleString()}` : 'not stated'} across all listed contractors` : announced.announced_amount_usd != null ? `$${announced.announced_amount_usd.toLocaleString()}` : 'amount not stated'}, awarded ${announced.announcement_date ?? '(date not stated)'}${announced.contract_number ? ` (${announced.contract_number})` : ''} (announced by DoD; not yet in the federal award record). Present announced_award as the award.${partialSummaryNote}`
        : undecided || excludedAll
        ? result.disambiguation!
        : sharedCount
        ? `No award record for ${piid || rawId}; ${sharedCount} different DoD announcements name this contract number (announced_awards_sharing_number). Show all of them; do not pick one as the award.`
        : degraded && offered
        ? result.disambiguation!
        : degraded
        ? `USASpending could not be reached for ${piid || rawId || 'this award'} (temporary error) — retry; do NOT state the award doesn't exist.`
        : grounded
        ? `${holder} — ${award!.ceiling ? `ceiling $${award!.ceiling.toLocaleString()}` : 'ceiling n/a'}${award!.popPotentialEnd ? `, expires ${award!.popPotentialEnd}` : ''}${award!.parentIdvPiid ? `, under vehicle ${award!.parentIdvPiid}` : ''}. Status: ${result.status}${result.days_until_end !== null ? ` (${result.days_until_end} days to end)` : ''}.${successor ? ` Successor probe: ${successor.state}.` : ''}${warehouseNote}`
        : relatedCount
        ? `No award record for ${piid || rawId}; related_announced_actions lists ${relatedCount} announced modification(s) or order(s) referencing this contract (announced by DoD; not yet in the federal award record). Each amount is that action's value, not the award's.`
        : `No USASpending award matched ${piid || rawId}. Do not invent award figures.`,
      how_to_use: announced
        ? `Present announced_award as the award (announced by DoD; not yet in the federal award record): contractor(s), amount, date, buying command and description. The amount is the value announced on the award date (often a maximum or ceiling), not money obligated. Obligations and parent vehicle are not in this result: do not invent them.${partialUseNote}${announced.corrections?.length ? ' DoD published a correction to this award (announced_award.corrections): state it with its date; when it corrects the contract number, the number shown is the corrected one.' : ''}`
        : degraded && offered
        ? 'Say the live source did not answer, name the candidate as unconfirmed, and confirm it (or call again with its id) before stating any figure.'
        : undecided
        ? 'List the candidates (recipient, parent vehicle, agency, dates) and ask which one is meant. Never state one candidate\'s figures as the award.'
        : excludedAll
        ? 'Say the contract number exists on USAspending but no award fits the filters given; ask which filter to change. Never say the award does not exist.'
        : fromWarehouse
        ? `Cite the obligated amount, holder, parent vehicle, dates and set-aside with their source and build date. Do not state a ceiling, option end date, number of offers or whether it was competed.${announcementNote}`
        : grounded
        ? `Cite obligated→ceiling as the prize size, the parent IDV as the gate to compete, and popPotentialEnd as the recompete window. All figures trace to the returned award object.${announcementNote}`
        : relatedCount
        ? 'Present related_announced_actions only as orders or modifications referencing this contract (announced by DoD; not yet in the federal award record), never as the award itself. Never attribute an action\'s amount or contractor to the parent contract.'
        : 'No grounded award; say so rather than inventing numbers.',
      key_caveats: grounded
        ? ['Figures are the award as reported to USASpending; verify against the solicitation.']
        : announced
        ? [
            'Award was announced by DoD; not yet in the federal award record. The amount is the value announced on the award date (often a maximum or ceiling), not money obligated.',
            ...(isPartialAnnounced
              ? [`Partially parsed announcement${partialMissingList ? ` — not stated: ${partialMissingList}` : ''}; state what is not stated rather than asserting unstated fields with full confidence.`]
              : []),
          ]
        : excludedAll
        ? ['The contract number matched awards on USAspending; only the filters excluded them. This is not a confirmed miss.']
        : relatedCount
        ? [
            'No award record returned; related_announced_actions are announced by DoD (not yet in the federal award record) and represent modifications or orders referencing this contract only.',
            'Each action\'s amount and contractor belong to that modification or order, not the parent contract.',
          ]
        : ['No award returned — any figures would be ungrounded.'],
    };
  }

  return result;
}

/**
 * MCP tool: get_award_detail — one federal award, read from Mindy's stored copy.
 *
 * Turns a PIID (contract number) OR a USASpending generated_internal_id into the award's obligated amount, ceiling where
 * reported, parent vehicle, period of performance (the recompete-timing window), recipient and NAICS/PSC.
 *
 * Postgres only: the same single read the app's award panel uses (src/lib/awards/award-row.ts, rule 9). Nothing here
 * calls USAspending or BigQuery while someone waits. A row is a normal answer dated by `_meta.as_of`; a field the row
 * does not hold stays blank; a missing row says "not in the copy as of <date>" and its key is saved for the next ingest;
 * an unreadable table is degraded, never "no such award".
 *
 * Data-first: `_meta` (grounded/degraded) ALWAYS ships. `_ai_hint` is OFF by default (mcpFlags.aiHint). credits: 10.
 */
import type { AwardCandidate, AwardDetail } from '@/lib/usaspending/award-detail';
import { AWARD_COPY_SCOPE, notInAwardCopy, readAward, type AwardKey, type AwardRead } from '@/lib/awards/award-row';
import {
  buildRecordChecksBlock,
  fetchParentAwardContext,
  recordChecksNote,
  type ParentAwardContext,
} from '@/lib/usaspending/award-detail-context';
import { mcpFlags } from '@/lib/mcp/flags';
import type { ResultState } from '@/lib/mcp/result-contract';
import type { RecordChecks } from '@/lib/usaspending/record-checks';

export { recordChecksNote, type ParentAwardContext };
import {
  computeAwardStatus,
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
   * Always `not_checked` while an award is returned: finding a follow-on needs a live USAspending search, which a request
   * never makes. The note says so. NOT a "none".
   */
  successor: SuccessorProbe | null;
  /**
   * Compact parent vehicle (IDV) context when `award` is an order under a vehicle: parent PIID, recipient,
   * NAICS/PSC, description, and period. `status: 'unknown'` when the order names a parent that could not be
   * read from the copy (never omitted silently, never zero); `null` for standalone contracts or when no award was returned.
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
    grounded: boolean; // an award row was read
    degraded: boolean; // the award table could not be read — not a miss
    resolved_id: string | null;
    /** Announced-award check, run only when no award record was returned for a contract number. */
    /** not_checked: the award table could not be read, so a stored award cannot be ruled out. */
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
     * How the key resolved in the copy (#3465): found (one award), ambiguous (several; see candidates), not_found (no row
     * fits), unavailable (unreadable). id_given = one full award id was read.
     */
    resolution?: 'found' | 'ambiguous' | 'not_found' | 'unavailable' | 'id_given';
    /** A hit: when that row was last loaded. A miss: when the copy was last loaded. null = unknown. */
    as_of?: string | null;
    /** What the copy can and cannot settle about this answer. */
    source_note?: string;
    /** How many awards the contract number matched before narrowing (null when not searched). */
    piid_matches?: number | null;
    /** An ambiguous answer chose no award, so it is not charged (credit-integrity precedence 1). */
    billing_outcome?: 'nonbillable_invalid_input';
  };
}

/** The DoD source for one time-boxed check: the injected one (tests), else production cancelled by the box's signal. */
const dodSourceFor = (injected: DodAwardsSource | null | undefined): DodSourceFor =>
  (signal) => (injected !== undefined ? injected : defaultDodAwardsSource({ signal }));

export async function getAwardDetail(
  input: AwardDetailInput,
  opts: { now?: Date; announcedSource?: DodAwardsSource | null; read?: (key: AwardKey) => Promise<AwardRead> } = {},
): Promise<AwardDetailResult> {
  const now = opts.now ?? new Date();
  const piid = String(input.piid ?? '').trim();
  const rawId = String(input.id ?? '').trim();
  const read = opts.read ?? ((key: AwardKey) => readAward(key, 'mcp'));
  const r = await read({
    id: rawId, piid, parentPiid: input.parent_piid, agency: input.agency, recipient: input.recipient, recipientUei: input.recipient_uei,
  });
  // Unreadable is degraded (non-billable), never "no such award" (#2432).
  const degraded = r.state === 'unavailable';
  if (r.state === 'unavailable') console.error('[mcp:get_award_detail] award row unreadable:', r.reason);
  const award = r.state === 'found' ? r.award : null;
  const asOf = r.state === 'unavailable' ? null : r.asOf;
  const resolution: NonNullable<AwardDetailResult['_meta']['resolution']> =
    r.state === 'unavailable' ? 'unavailable' : rawId ? 'id_given' : r.state === 'found' || r.state === 'ambiguous' ? r.state : 'not_found';
  const piidMatches = rawId || r.state === 'unavailable' ? null : r.state === 'not_in_copy' ? 0 : r.matched;

  const grounded = !!award;
  const statusResult = award ? computeAwardStatus(award, now) : null;
  let successor: SuccessorProbe | null = null;
  if (award && statusResult) {
    const days = statusResult.days_until_end;
    const due = statusResult.status === 'expired' || (days !== null && days <= SUCCESSOR_PROBE_WITHIN_DAYS);
    successor = {
      state: 'not_checked',
      candidates: [],
      checked: { piid_office_prefix: null, naics: null, psc: null, start_window: null, award_types: '', rows_seen: 0, same_office_same_code_rows: 0, truncated: false },
      method: '',
      note: due
        ? 'Follow-on awards were not checked: Mindy does not search USAspending live. This is not "none found".'
        : `Award is active with more than ${SUCCESSOR_PROBE_WITHIN_DAYS} days remaining; no successor probe run.`,
    };
  }
  const narrowed = Object.fromEntries(
    (['parent_piid', 'agency', 'recipient', 'recipient_uei'] as const)
      .map((k) => [k, String(input[k] ?? '').trim()])
      .filter(([, v]) => v),
  );
  const parent_award = award
    ? await fetchParentAwardContext(
        { id: award.parentIdvId, piid: award.parentIdvPiid, selfId: award.generatedId },
        { surface: 'mcp', ...(opts.read ? { read: (id: string) => opts.read!({ id }) } : {}) },
      )
    : null;
  const missNote = r.state === 'not_in_copy' ? `${notInAwardCopy(r.asOf)} ${AWARD_COPY_SCOPE}` : null;
  const result: AwardDetailResult = {
    queried: { ...(piid ? { piid } : {}), ...(rawId ? { id: rawId } : {}), ...narrowed },
    award,
    status: statusResult?.status ?? 'unknown',
    days_until_end: statusResult?.days_until_end ?? null,
    status_basis: statusResult?.status_basis ?? null,
    successor,
    parent_award,
    record_checks: buildRecordChecksBlock(award?.recordChecks),
    _meta: {
      grounded, degraded, resolved_id: award?.generatedId ?? (rawId || null), resolution, piid_matches: piidMatches,
      ...(degraded ? {} : { as_of: asOf }),
      ...(missNote ?? (r.state === 'found' && r.note) ? { source_note: missNote ?? (r.state === 'found' ? r.note! : '') } : {}),
    },
  };
  // Several awards and none chosen: list them, ask, charge nothing. No announced-award fallback: the copy HAS awards for
  // this number, so an announcement lookup could only attach an unrelated record.
  const undecided = r.state === 'ambiguous';
  if (r.state === 'ambiguous') {
    result.candidates = r.candidates.slice(0, AWARD_CANDIDATES_SHOWN);
    result.candidates_total = r.candidates.length;
    result.disambiguation = `Contract number ${piid} names ${r.candidates.length} different awards. Do not present any one of them as the award. Ask which one is meant, or call get_award_detail again with parent_piid (the vehicle), recipient, recipient_uei, agency, or the chosen candidate's generatedId as id.`;
    result._meta.result_state = 'partial';
    result._meta.incomplete_reason = 'ambiguous_contract_number';
    result._meta.billing_outcome = 'nonbillable_invalid_input';
  }

  // Narrowing removed every award the copy holds for this number (Reviewer A on #3471): not a miss. Say how many it
  // matched, charge nothing, and never run the announced-award fallback.
  const excludedAll = r.state === 'excluded';
  if (r.state === 'excluded') {
    result.candidates_total = 0;
    result.disambiguation = `Contract number ${piid} matched ${r.matched} award${r.matched === 1 ? '' : 's'} in Mindy's copy, but none fit the filters given (${Object.entries(narrowed).map(([k, v]) => `${k}: ${v}`).join(', ')}). This is not "no such award". Remove or change a filter, or pass the award's full id as id.`;
    result._meta.result_state = 'partial';
    result._meta.incomplete_reason = 'narrowing_excluded_all';
    result._meta.billing_outcome = 'nonbillable_invalid_input';
  }

  // A miss in a partial copy is never a verified zero (result-contract.ts none_found).
  if (r.state === 'not_in_copy') {
    result._meta.result_state = 'partial';
    result._meta.incomplete_reason = 'not_in_copy';
  }

  // Not in the copy: an announced Defense award can still answer (record fields stay null). Not checked when the table was
  // unreadable, because the award may well be stored.
  let announced: AnnouncedAward | null = null;
  if (!award && piid && degraded) {
    result._meta.announced_award_check = 'not_checked';
  } else if (!award && piid && !undecided && !excludedAll) {
    // The shared decision (resolveAnnouncedForContract), also used by the app's /api/app/award-detail (rule 9), with the
    // same time box: a slow check reads as unavailable, never a hung tool call. A modification's or referencing order's
    // amount is that action's value, never the award's: with only those on file, they are listed as related actions and
    // no announced_award is shown.
    const a = await timedResolveAnnounced(dodSourceFor(opts.announcedSource), piid);
    result._meta.announced_award_check = a.check;
    if (a.check === 'unavailable') console.error('[mcp:get_award_detail] announced awards unavailable:', a.unavailable_reason);
    announced = a.announced;
    if (a.check === 'found') {
      if (announced) result.announced_award = announced;
      if (a.shared?.length) result.announced_awards_sharing_number = a.shared;
      if (a.related.length) result.related_announced_actions = a.related;
      if (a.unmatched_corrections?.length) result.announced_unmatched_corrections = a.unmatched_corrections;
      result._meta.announced_award_source = ANNOUNCED_SOURCE_TAG;
    }
    // grounded stays false (no award record was fetched), so say what the result is: never a verified zero when an
    // announced award or related actions are returned, or when the announcement check could not run.
    if (a.result_state) result._meta.result_state = a.result_state;
    if (a.incomplete_reason) result._meta.incomplete_reason = a.incomplete_reason;
  }

  // A Defense award that IS in the record: attach the DoD announcement beside it. Only empty record fields are filled,
  // each labelled with its source; official values are never changed and amounts are never taken from the announcement.
  if (award) {
    const block = await timedAnnouncementForAward(dodSourceFor(opts.announcedSource), award, piid || award.awardId);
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
        ? `${announced.contractors.map((c) => c.name).join('; ') || 'Contractor not stated'} — ${announced.multiple_award ? `shared ceiling ${announced.shared_ceiling_usd != null ? `$${announced.shared_ceiling_usd.toLocaleString()}` : 'not stated'} across all listed contractors` : announced.announced_amount_usd != null ? `$${announced.announced_amount_usd.toLocaleString()}` : 'amount not stated'}, awarded ${announced.announcement_date ?? '(date not stated)'}${announced.contract_number ? ` (${announced.contract_number})` : ''} (announced by DoD; not in our copy of the award record). Present announced_award as the award.${partialSummaryNote}`
        : undecided || excludedAll
        ? result.disambiguation!
        : sharedCount
        ? `No award record for ${piid || rawId}; ${sharedCount} different DoD announcements name this contract number (announced_awards_sharing_number). Show all of them; do not pick one as the award.`
        : degraded
        ? `Mindy's award table could not be read for ${piid || rawId || 'this award'} (temporary error) — retry; do NOT state the award doesn't exist.`
        : grounded
        ? `${holder} — ${award!.ceiling ? `ceiling $${award!.ceiling.toLocaleString()}` : 'ceiling n/a'}${award!.popEnd ? `, current period ends ${award!.popEnd} (options may run later; not in the copy)` : ''}${award!.parentIdvPiid ? `, under vehicle ${award!.parentIdvPiid}` : ''}. Status: ${result.status}${result.days_until_end !== null ? ` (${result.days_until_end} days to end)` : ''}.${successor ? ` Successor probe: ${successor.state}.` : ''}`
        : relatedCount
        ? `No award record for ${piid || rawId}; related_announced_actions lists ${relatedCount} announced modification(s) or order(s) referencing this contract (announced by DoD; not in our copy of the award record). Each amount is that action's value, not the award's.`
        : `${piid || rawId || 'No key given'}: ${missNote ?? 'nothing to look up.'} Do not invent award figures.`,
      how_to_use: announced
        ? `Present announced_award as the award (announced by DoD; not in our copy of the award record): contractor(s), amount, date, buying command and description. The amount is the value announced on the award date (often a maximum or ceiling), not money obligated. Obligations and parent vehicle are not in this result: do not invent them.${partialUseNote}${announced.corrections?.length ? ' DoD published a correction to this award (announced_award.corrections): state it with its date; when it corrects the contract number, the number shown is the corrected one.' : ''}`
        : undecided
        ? 'List the candidates (recipient, parent vehicle, agency, dates) and ask which one is meant. Never state one candidate\'s figures as the award.'
        : excludedAll
        ? 'Say Mindy\'s copy holds the contract number but no award fits the filters given; ask which filter to change. Never say the award does not exist.'
        : grounded
        ? `Cite obligated→ceiling as the prize size, the parent IDV as the gate to compete, and popEnd as the end of the current period (popPotentialEnd is blank: the copy does not hold option years). All figures trace to the returned award object.${announcementNote}`
        : relatedCount
        ? 'Present related_announced_actions only as orders or modifications referencing this contract (announced by DoD; not in our copy of the award record), never as the award itself. Never attribute an action\'s amount or contractor to the parent contract.'
        : 'Repeat _meta.source_note (not in the copy), never that the award does not exist. Do not invent numbers.',
      key_caveats: grounded
        ? ['Figures are the award as reported to USASpending, as of _meta.as_of; verify against the solicitation.']
        : announced
        ? [
            'Award was announced by DoD; not in our copy of the award record. The amount is the value announced on the award date (often a maximum or ceiling), not money obligated.',
            ...(isPartialAnnounced
              ? [`Partially parsed announcement${partialMissingList ? ` — not stated: ${partialMissingList}` : ''}; state what is not stated rather than asserting unstated fields with full confidence.`]
              : []),
          ]
        : excludedAll
        ? ['The contract number matched awards in Mindy\'s copy; only the filters excluded them. This is not a confirmed miss.']
        : relatedCount
        ? [
            'No award record returned; related_announced_actions are announced by DoD (not in our copy of the award record) and represent modifications or orders referencing this contract only.',
            'Each action\'s amount and contractor belong to that modification or order, not the parent contract.',
          ]
        : ['No award returned — any figures would be ungrounded.'],
    };
  }

  return result;
}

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
import { fetchAwardDetailChecked, resolvePiidToIdChecked, type AwardDetail } from '@/lib/usaspending/award-detail';
import { mcpFlags } from '@/lib/mcp/flags';
import type { ResultState } from '@/lib/mcp/result-contract';
import type { RecordChecks } from '@/lib/usaspending/record-checks';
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
  resolveAnnouncedForContract,
  unstatedAwardFields,
  type AnnouncedAward,
  type DodAwardsSource,
} from '@/lib/dod-contracts/lookup';
import { announcementForAward, type AwardAnnouncement } from '@/lib/dod-contracts/award-fill';

export interface AwardDetailInput {
  /** Contract number (PIID), e.g. "140F0822D0024". */
  piid?: string;
  /** USASpending generated_internal_id, if you already have it (skips the resolve). */
  id?: string;
}

export interface AwardDetailResult {
  queried: { piid?: string; id?: string };
  award: AwardDetail | null;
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
  };
}

/** One plain sentence for the host: what was checked, what was found, what was only passed through. */
export function recordChecksNote(c: RecordChecks): string {
  const found = c.issues.length
    ? `${c.issues.length} problem${c.issues.length === 1 ? '' : 's'} found in this USAspending record: ${c.issues.map((i) => `${i.field} (${i.status}${i.likely ? `; likely ${i.likely}` : ''})`).join('; ')}. Report each as "the record says X; the evidence points to Y".`
    : c.checked.length ? 'No conflicts found in the checked fields.' : '';
  const checked = c.checked.length ? `Mindy checked ${c.checked.join(', ')} against the rest of the record.` : 'Mindy could not check any field against the rest of the record.';
  const notChecked = c.not_checked?.length ? ` The record does not report enough for these, so they are unknown: not reported, so not checked: ${c.not_checked.join(', ')}.` : '';
  return `${checked}${found ? ` ${found}` : ''}${notChecked} Shown as reported and NOT verified: ${c.passed_through.join(', ')}. USAspending records contain errors; do not present an unverified field as confirmed.`;
}

export async function getAwardDetail(
  input: AwardDetailInput,
  opts: { now?: Date; fetcher?: typeof fetch; announcedSource?: DodAwardsSource | null } = {},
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
  const lookup = async (): Promise<void> => {
    unavailableReason = null;
    if (!rawId && piid) {
      const r = await resolvePiidToIdChecked(piid);
      if (r.state === 'unavailable') { unavailableReason = r.reason; return; }
      id = r.state === 'found' ? r.value : null;
    }
    if (id) {
      const d = await fetchAwardDetailChecked(id);
      if (d.state === 'unavailable') { unavailableReason = d.reason; return; }
      award = d.state === 'found' ? d.value : null;
    }
  };
  try {
    await lookup();
    if (unavailableReason) await lookup();
    if (unavailableReason) {
      degraded = true;
      console.error('[mcp:get_award_detail] USASpending unavailable:', unavailableReason);
    }
  } catch (err) {
    degraded = true;
    console.error('[mcp:get_award_detail] lookup failed:', err);
  }

  const grounded = !!award;
  const statusResult = award ? computeAwardStatus(award, now) : null;
  let successor: SuccessorProbe | null = null;
  if (award && statusResult) {
    const days = statusResult.days_until_end;
    const due = statusResult.status === 'expired' || (days !== null && days <= SUCCESSOR_PROBE_WITHIN_DAYS);
    if (due) {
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
        note: `Award is active with more than ${SUCCESSOR_PROBE_WITHIN_DAYS} days remaining; no successor probe run.`,
      };
    }
  }
  const result: AwardDetailResult = {
    queried: { ...(piid ? { piid } : {}), ...(rawId ? { id: rawId } : {}) },
    award,
    status: statusResult?.status ?? 'unknown',
    days_until_end: statusResult?.days_until_end ?? null,
    status_basis: statusResult?.status_basis ?? null,
    successor,
    record_checks: award && (award as AwardDetail).recordChecks ? { ...(award as AwardDetail).recordChecks!, note: recordChecksNote((award as AwardDetail).recordChecks!) } : null,
    _meta: { grounded, degraded, resolved_id: id },
  };

  // No award record for this contract number: an announced Defense award fills the gap (record fields stay null).
  // Only after USAspending ANSWERED "no such award": during an outage (degraded) the award may well be published, so
  // the response stays degraded and the announcement is not checked.
  let announced: AnnouncedAward | null = null;
  if (!award && piid && degraded) {
    result._meta.announced_award_check = 'not_checked';
  } else if (!award && piid) {
    const source = opts.announcedSource !== undefined ? opts.announcedSource : defaultDodAwardsSource();
    // The shared decision (resolveAnnouncedForContract), also used by the app's /api/app/award-detail (rule 9). A
    // modification's or referencing order's amount is that action's value, never the award's: with only those on file,
    // they are listed as related actions and no announced_award is shown.
    const r = await resolveAnnouncedForContract(source, piid);
    result._meta.announced_award_check = r.check;
    if (r.check === 'unavailable') console.error('[mcp:get_award_detail] announced awards unavailable:', r.unavailable_reason);
    announced = r.announced;
    if (r.check === 'found') {
      if (announced) result.announced_award = announced;
      if (r.shared?.length) result.announced_awards_sharing_number = r.shared;
      if (r.related.length) result.related_announced_actions = r.related;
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
    const source = opts.announcedSource !== undefined ? opts.announcedSource : defaultDodAwardsSource();
    const block = await announcementForAward(source, award, piid || (award as AwardDetail).awardId);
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
        : dodBlock.fields.length
        ? ` dod_announcement adds the DoD announcement: for each field show the record's value first and the announcement's beside it with its source label; where official is null, the announcement fills the gap (labelled). Never replace a record value or take an amount from the announcement. A field with conflict=true disagrees with the record: say so with its note (official record first). work_location_statement is what DoD stated instead of a location (e.g. determined with each order): show it as that statement, never as a place.`
        : ''
      : '';
    result._ai_hint = {
      summary: announced
        ? `${announced.contractors.map((c) => c.name).join('; ') || 'Contractor not stated'} — ${announced.multiple_award ? `shared ceiling ${announced.shared_ceiling_usd != null ? `$${announced.shared_ceiling_usd.toLocaleString()}` : 'not stated'} across all listed contractors` : announced.announced_amount_usd != null ? `$${announced.announced_amount_usd.toLocaleString()}` : 'amount not stated'}, awarded ${announced.announcement_date ?? '(date not stated)'}${announced.contract_number ? ` (${announced.contract_number})` : ''} (announced by DoD; not yet in the federal award record). Present announced_award as the award.${partialSummaryNote}`
        : sharedCount
        ? `No award record for ${piid || rawId}; ${sharedCount} different DoD announcements name this contract number (announced_awards_sharing_number). Show all of them; do not pick one as the award.`
        : degraded
        ? `USASpending could not be reached for ${piid || rawId || 'this award'} (temporary error) — retry; do NOT state the award doesn't exist.`
        : grounded
        ? `${holder} — ${award!.ceiling ? `ceiling $${award!.ceiling.toLocaleString()}` : 'ceiling n/a'}${award!.popPotentialEnd ? `, expires ${award!.popPotentialEnd}` : ''}${award!.parentIdvPiid ? `, under vehicle ${award!.parentIdvPiid}` : ''}. Status: ${result.status}${result.days_until_end !== null ? ` (${result.days_until_end} days to end)` : ''}.${successor ? ` Successor probe: ${successor.state}.` : ''}`
        : relatedCount
        ? `No award record for ${piid || rawId}; related_announced_actions lists ${relatedCount} announced modification(s) or order(s) referencing this contract (announced by DoD; not yet in the federal award record). Each amount is that action's value, not the award's.`
        : `No USASpending award matched ${piid || rawId}. Do not invent award figures.`,
      how_to_use: announced
        ? `Present announced_award as the award (announced by DoD; not yet in the federal award record): contractor(s), amount, date, buying command and description. The amount is the value announced on the award date (often a maximum or ceiling), not money obligated. Obligations and parent vehicle are not in this result: do not invent them.${partialUseNote}${announced.corrections?.length ? ' DoD published a correction to this award (announced_award.corrections): state it with its date; when it corrects the contract number, the number shown is the corrected one.' : ''}`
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

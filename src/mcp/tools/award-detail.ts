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
import type { RecordChecks } from '@/lib/usaspending/record-checks';
import {
  computeAwardStatus,
  probeSuccessor,
  SUCCESSOR_PROBE_WITHIN_DAYS,
  type AwardStatus,
  type AwardStatusResult,
  type SuccessorProbe,
} from '@/lib/usaspending/award-status';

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
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean; // an award was resolved + fetched
    degraded: boolean; // the wrapper errored (USASpending unreachable) — not a genuine miss
    resolved_id: string | null;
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
  opts: { now?: Date; fetcher?: typeof fetch } = {},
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

  if (mcpFlags.aiHint) {
    const hintedAward = result.award;
    const holder = hintedAward?.recipientMasked
      ? `Award ${hintedAward.awardId} has a masked recipient; the actual holder is unknown`
      : `${hintedAward?.recipientName} holds ${hintedAward?.awardId}`;
    result._ai_hint = {
      summary: degraded
        ? `USASpending could not be reached for ${piid || rawId || 'this award'} (temporary error) — retry; do NOT state the award doesn't exist.`
        : grounded
        ? `${holder} — ${award!.ceiling ? `ceiling $${award!.ceiling.toLocaleString()}` : 'ceiling n/a'}${award!.popPotentialEnd ? `, expires ${award!.popPotentialEnd}` : ''}${award!.parentIdvPiid ? `, under vehicle ${award!.parentIdvPiid}` : ''}. Status: ${result.status}${result.days_until_end !== null ? ` (${result.days_until_end} days to end)` : ''}.${successor ? ` Successor probe: ${successor.state}.` : ''}`
        : `No USASpending award matched ${piid || rawId}. Do not invent award figures.`,
      how_to_use: grounded
        ? 'Cite obligated→ceiling as the prize size, the parent IDV as the gate to compete, and popPotentialEnd as the recompete window. All figures trace to the returned award object.'
        : 'No grounded award; say so rather than inventing numbers.',
      key_caveats: grounded
        ? ['Figures are the award as reported to USASpending; verify against the solicitation.']
        : ['No award returned — any figures would be ungrounded.'],
    };
  }

  return result;
}

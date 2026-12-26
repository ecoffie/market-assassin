/**
 * Shared context helpers for award-detail surfaces (MCP get_award_detail and /api/app/award-detail, rule 9):
 *   1. recordChecksNote / buildRecordChecksBlock — plain-language framing of Mindy's record checks without
 *      claiming a clean automated check verified the record.
 *   2. fetchParentAwardContext — compact parent-vehicle (IDV) context for orders, from the same Postgres award row
 *      (src/lib/awards/award-row.ts), explicit `status: 'unknown'` when the copy does not hold it (never omitted
 *      silently, never zero).
 */
import type { AwardDetail } from '@/lib/usaspending/award-detail';
import type { RecordChecks } from '@/lib/usaspending/record-checks';
import { readAward, type AwardRead } from '@/lib/awards/award-row';
import type { MissedKeySurface } from '@/lib/coverage/log-gap';

const PARENT_DESCRIPTION_MAX_CHARS = 300;

export interface ParentAwardPeriod {
  start: string | null;
  end: string | null;
  potential_end: string | null;
}

export interface ParentAwardContext {
  /** 'found' when the copy holds the parent vehicle; 'unknown' when the order names a parent it does not hold or could not read. */
  status: 'found' | 'unknown';
  id: string | null;
  piid: string | null;
  recipient: string | null;
  naics_code: string | null;
  naics_description: string | null;
  psc_code: string | null;
  psc_description: string | null;
  description: string | null;
  period: ParentAwardPeriod | null;
  /** Present when status === 'unknown' ('not_in_copy', 'unavailable: …', 'missing_parent_id', 'self_reference'). */
  reason?: string;
}

export interface ParentAwardRef {
  id?: string | null;
  piid?: string | null;
  /** Optional child generated_internal_id to guard against self-referential parent links. */
  selfId?: string | null;
}

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed.length ? trimmed : null;
}

function compactDescription(value: string | null | undefined): string | null {
  const cleaned = cleanText(value);
  if (!cleaned) return null;
  if (cleaned.length <= PARENT_DESCRIPTION_MAX_CHARS) return cleaned;
  return `${cleaned.slice(0, PARENT_DESCRIPTION_MAX_CHARS - 3).trimEnd()}...`;
}

/**
 * One plain-language note for hosts and callers: which fields Mindy compared, any rule issues found,
 * what could not be checked, and what is passed through unverified.
 *
 * When no automated rule flagged an issue, the wording states only that no conflict was found between
 * the compared fields — never "verified", "no problems", or "no conflicts found" — and explicitly notes
 * that this does not show the codes, place, or dates are right for the work described.
 */
export function recordChecksNote(c: RecordChecks): string {
  const notChecked = c.not_checked?.length
    ? ` The record does not report enough for these, so they are unknown: not reported, so not checked: ${c.not_checked.join(', ')}.`
    : '';
  const passedThrough = `Shown as reported and NOT verified: ${c.passed_through.join(', ')}. USAspending records contain errors; do not present an unverified field as confirmed.`;

  if (c.issues.length) {
    const checked = c.checked.length
      ? `Mindy checked ${c.checked.join(', ')} against the rest of the record.`
      : 'Mindy could not check any field against the rest of the record.';
    const found = `${c.issues.length} problem${c.issues.length === 1 ? '' : 's'} found in this USAspending record: ${c.issues.map((i) => `${i.field} (${i.status}${i.likely ? `; likely ${i.likely}` : ''})`).join('; ')}. Report each as "the record says X; the evidence points to Y".`;
    return `${checked} ${found}${notChecked} ${passedThrough}`;
  }

  const compared = c.checked.length
    ? `Mindy compared ${c.checked.join(', ')} against the rest of the record; no conflict was found between them. This does not show the codes, place, or dates are right for the work described.`
    : 'Mindy could not check any field against the rest of the record.';
  return `${compared}${notChecked} ${passedThrough}`;
}

export function buildRecordChecksBlock(
  c: RecordChecks | null | undefined,
): (RecordChecks & { note: string }) | null {
  return c ? { ...c, note: recordChecksNote(c) } : null;
}

export function compactParentAward(
  detail: AwardDetail,
  fallback?: { id?: string | null; piid?: string | null },
): ParentAwardContext {
  const start = cleanText(detail.popStart);
  const end = cleanText(detail.popEnd);
  // AwardDetail.popPotentialEnd falls back to the end date when USAspending reports no potential end, so a value
  // equal to `end` cannot be told apart from "not reported". Only a date past `end` is a reported potential end.
  const rawPotentialEnd = cleanText(detail.popPotentialEnd);
  const potentialEnd = rawPotentialEnd && rawPotentialEnd !== end ? rawPotentialEnd : null;
  const period: ParentAwardPeriod | null = start || end || potentialEnd
    ? { start, end, potential_end: potentialEnd }
    : null;
  // AwardDetail.awardId falls back to the generated id when the record has no PIID/FAIN/URI; that is not a PIID.
  const awardIdIsPiid = cleanText(detail.awardId) !== cleanText(detail.generatedId);
  return {
    status: 'found',
    id: cleanText(detail.generatedId) ?? cleanText(fallback?.id),
    piid: awardIdIsPiid ? cleanText(detail.awardId) : cleanText(fallback?.piid),
    recipient: cleanText(detail.recipientName),
    naics_code: cleanText(detail.naicsCode),
    naics_description: cleanText(detail.naicsDescription),
    psc_code: cleanText(detail.pscCode),
    psc_description: cleanText(detail.pscDescription),
    description: compactDescription(detail.description),
    period,
  };
}

export function unknownParentAward(
  parent: { id?: string | null; piid?: string | null },
  reason: string,
): ParentAwardContext {
  return {
    status: 'unknown',
    id: cleanText(parent.id),
    piid: cleanText(parent.piid),
    recipient: null,
    naics_code: null,
    naics_description: null,
    psc_code: null,
    psc_description: null,
    description: null,
    period: null,
    reason,
  };
}

/**
 * Compact parent-vehicle context for an order under an IDV/vehicle. Standalone contracts (no parent id or piid) → null
 * with no read. A parent the copy does not hold, or could not read, is `status: 'unknown'` with a reason.
 */
export async function fetchParentAwardContext(
  parent: ParentAwardRef,
  opts: { surface: MissedKeySurface; read?: (id: string) => Promise<AwardRead> },
): Promise<ParentAwardContext | null> {
  const id = cleanText(parent.id);
  const piid = cleanText(parent.piid);
  if (!id && !piid) return null;
  if (!id) return unknownParentAward({ id, piid }, 'missing_parent_id');
  if (cleanText(parent.selfId) === id) return unknownParentAward({ id, piid }, 'self_reference');
  const r = await (opts.read ?? ((key: string) => readAward({ id: key }, opts.surface)))(id);
  if (r.state === 'found') return compactParentAward(r.award, { id, piid });
  return unknownParentAward({ id, piid }, r.state === 'unavailable' ? `unavailable: ${r.reason}` : 'not_in_copy');
}

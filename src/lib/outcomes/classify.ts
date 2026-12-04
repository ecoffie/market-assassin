/**
 * Outcome Loop step 1: classify one pursuit's outcome from official records (PRD §4, §5, §9.1). PURE.
 *
 * Inputs are what the resolver read; the rules here never infer:
 * - no award found is never "lost" (no_award_yet);
 * - an award to another firm is "lost" ONLY if the customer marked the pursuit Submitted, else "awarded_other";
 * - "won" needs an award whose awardee UEI equals the customer's profile UEI (v1: profile UEI only). A SAM Award
 *   Notice without an awardee UEI never yields won (or lost): it shows the awardee name as awarded_other;
 * - a near match (CANDIDATE) never sets won / lost / awarded_other;
 * - a source failure is not_established / source_unavailable, never no_award_yet;
 * - an archived pursuit alone is not "cancelled".
 */

export type Outcome = 'won' | 'lost' | 'awarded_other' | 'cancelled' | 'no_award_yet' | 'not_established';
export type EvidenceClass = 'CONFIRMED' | 'SUPPORTED' | 'CANDIDATE' | 'NONE';

export interface AwardEvidence {
  source: 'sam_award_notice' | 'usaspending_awards';
  /** SAM notice id or USAspending generated award id. */
  award_id: string;
  notice_id?: string | null;
  piid?: string | null;
  recipient_uei: string | null;
  recipient_name: string | null;
  award_date: string | null;
  amount: number | null;
  /** The raw solicitation number on the award record. */
  matched_on: string;
  evidence_class: Exclude<EvidenceClass, 'NONE' | 'SUPPORTED'>;
  url: string | null;
  /** Set when the warehouse agreed with this SAM award on the awardee UEI. */
  corroborated_by?: 'usaspending_awards';
}

export interface CancellationEvidence {
  notice_id: string;
  posted_date: string | null;
  /** notice_type = a cancellation notice type; title = the notice TITLE states the solicitation was cancelled. */
  basis: 'notice_type' | 'title';
}

export interface OutcomeInput {
  /** Null when the pursuit's solicitation could not be resolved. */
  solicitationKey: string | null;
  /** Why identity failed, when solicitationKey is null. */
  identityReason?: 'no_solicitation_identity' | 'not_a_solicitation_number';
  stage: string | null;
  customerUei: string | null;
  awards: AwardEvidence[];
  cancellations: CancellationEvidence[];
  /** A source the decision depends on failed (SAM award notices). */
  sourceFailed: boolean;
}

export interface OutcomeResult {
  outcome: Outcome;
  evidence_class: EvidenceClass;
  solicitation_key: string | null;
  awards: AwardEvidence[];
  customer_uei_matched: string | null;
  cancellation: CancellationEvidence | null;
  reason: string | null;
}

const norm = (u: string | null | undefined) => String(u ?? '').trim().toUpperCase();

export function classifyOutcome(input: OutcomeInput): OutcomeResult {
  const base = { solicitation_key: input.solicitationKey, awards: [] as AwardEvidence[], customer_uei_matched: null, cancellation: null };
  if (!input.solicitationKey) {
    return { ...base, outcome: 'not_established', evidence_class: 'NONE', reason: input.identityReason ?? 'no_solicitation_identity' };
  }
  if (input.sourceFailed) {
    return { ...base, outcome: 'not_established', evidence_class: 'NONE', reason: 'source_unavailable' };
  }

  const confirmed = input.awards.filter((a) => a.evidence_class === 'CONFIRMED');
  const candidates = input.awards.filter((a) => a.evidence_class === 'CANDIDATE');
  const customer = norm(input.customerUei);

  if (confirmed.length) {
    // Multiple awards (multiple-award contracts, lots): one outcome, every award listed; won if any is the customer.
    const mine = customer ? confirmed.find((a) => norm(a.recipient_uei) === customer) : undefined;
    if (mine) {
      return { ...base, outcome: 'won', evidence_class: 'CONFIRMED', awards: confirmed, customer_uei_matched: norm(mine.recipient_uei), reason: null };
    }
    const knownOther = confirmed.some((a) => norm(a.recipient_uei) && norm(a.recipient_uei) !== customer);
    const submitted = input.stage === 'submitted' || input.stage === 'lost';
    if (knownOther && customer && submitted) {
      return { ...base, outcome: 'lost', evidence_class: 'CONFIRMED', awards: confirmed, reason: null };
    }
    // Another firm won (or the awardee UEI is missing, or we have no customer UEI): name the awardee, no judgement.
    const why = !customer
      ? 'no_customer_uei'
      : !knownOther
        ? 'awardee_uei_not_reported'
        : null;
    return { ...base, outcome: 'awarded_other', evidence_class: 'CONFIRMED', awards: confirmed, reason: why };
  }

  const cancel = input.cancellations.find((c) => c.basis === 'notice_type') ?? input.cancellations[0];
  if (cancel) {
    return { ...base, outcome: 'cancelled', evidence_class: 'CONFIRMED', awards: candidates, cancellation: cancel, reason: null };
  }
  if (candidates.length) {
    // A near match is "possible award, please confirm": shown, never classified.
    return { ...base, outcome: 'no_award_yet', evidence_class: 'CANDIDATE', awards: candidates, reason: 'possible_award_needs_confirmation' };
  }
  return { ...base, outcome: 'no_award_yet', evidence_class: 'NONE', reason: null };
}

/**
 * Outcome Loop step 1: resolve ONE pursuit's outcome, lazily (PRD §7). Never a sweep: every entry point takes a single
 * pursuit id, and no function here lists pursuits.
 *
 * Identity (PRD §3 A): the pursuit's notice_id → sam_opportunities.solicitation_number, plus its confirmed family
 * aliases (solicitation_identifiers for user_pipeline.family_id). Never re-derived from titles.
 * Evidence (PRD §9.1 decision): SAM Award Notices with the same normalized solicitation number are the PRIMARY link;
 * the warehouse awards.solicitation_identifier is CORROBORATION only (and off unless its own flag is on, because it is
 * an unclustered scan). Cancellation: a same-solicitation notice of a cancellation type, else a text statement.
 * Customer identity (v1): user_identity_profile.uei for the pursuit owner, UEI equality only.
 */
import { classifyOutcome, type AwardEvidence, type CancellationEvidence, type OutcomeResult } from './classify';
import { lookupSpellings, solicitationKey } from './solicitation-key';

export interface PursuitRow {
  id: string;
  user_email: string;
  workspace_id: string | null;
  notice_id: string | null;
  family_id: string | null;
  stage: string | null;
}

export interface SamNoticeRow {
  notice_id: string;
  solicitation_number: string | null;
  notice_type: string | null;
  title: string | null;
  description?: string | null;
  posted_date: string | null;
  awardee_uei: string | null;
  awardee_name: string | null;
  award_date: string | null;
  award_amount: number | null;
  ui_link?: string | null;
  synced_at?: string | null;
}

export interface WarehouseAwardRow {
  award_id: string;
  piid: string | null;
  recipient_uei: string | null;
  recipient_name: string | null;
  solicitation_identifier: string;
}

/** Every read the resolver makes. Production wiring is in ./store; tests inject fakes. */
export interface ResolverDeps {
  /** The pursuit's own solicitation number (via its notice_id), or null. */
  solicitationForNotice(noticeId: string): Promise<string | null>;
  /** Confirmed family aliases (raw values) for a family id. */
  familyAliases(familyId: string): Promise<string[]>;
  /** SAM notices whose solicitation_number is one of the raw spellings, or starts with the base (near matches). */
  samNoticesFor(spellings: string[], prefix: string): Promise<SamNoticeRow[]>;
  /**
   * Warehouse awards for a normalized key, from fiscal year `minFiscalYear` on (partition pruning, never a full scan).
   * Optional: undefined = corroboration off.
   */
  warehouseAwardsFor?: (key: string, minFiscalYear: number) => Promise<WarehouseAwardRow[]>;
  /** user_identity_profile.uei for the owner, or null. */
  customerUei(ownerEmail: string): Promise<string | null>;
  now(): Date;
}

export interface ResolvedOutcome extends OutcomeResult {
  checked_at: string;
  source_watermark: Record<string, unknown>;
}

const isAwardNotice = (t: string | null | undefined) => /award/i.test(String(t ?? ''));
const isCancelType = (t: string | null | undefined) => /cancel/i.test(String(t ?? ''));
// TITLE only (Agent 3): a description often says "the previous solicitation was cancelled" on a live recompete.
const CANCEL_TITLE = /\b(?:cancel+ed|cancel+ation)\b/i;

function samUrl(r: SamNoticeRow): string | null {
  if (r.ui_link && /^https:\/\//i.test(r.ui_link)) return r.ui_link;
  return r.notice_id ? `https://sam.gov/opp/${encodeURIComponent(r.notice_id)}/view` : null;
}

export async function resolvePursuitOutcome(pursuit: PursuitRow, deps: ResolverDeps): Promise<ResolvedOutcome> {
  const checked_at = deps.now().toISOString();

  // --- identity: the pursuit's own number, plus confirmed family aliases. ---
  const raws: string[] = [];
  let identityRead = true;
  try {
    if (pursuit.notice_id) {
      const own = await deps.solicitationForNotice(pursuit.notice_id);
      if (own) raws.push(own);
    }
    if (pursuit.family_id) raws.push(...(await deps.familyAliases(pursuit.family_id)));
  } catch {
    identityRead = false;
  }
  if (!identityRead) {
    return { ...classifyOutcome({ solicitationKey: 'x', stage: pursuit.stage, customerUei: null, awards: [], cancellations: [], sourceFailed: true }), solicitation_key: null, checked_at, source_watermark: {} };
  }
  const keyed = raws.map((r) => ({ raw: r.trim(), key: solicitationKey(r) })).filter((x) => x.raw);
  const keys = [...new Set(keyed.map((x) => x.key).filter((k): k is string => !!k))];
  if (!keys.length) {
    const reason = raws.length ? 'not_a_solicitation_number' : 'no_solicitation_identity';
    return { ...classifyOutcome({ solicitationKey: null, identityReason: reason, stage: pursuit.stage, customerUei: null, awards: [], cancellations: [], sourceFailed: false }), checked_at, source_watermark: {} };
  }
  const primaryKey = keys[0]!;

  // --- evidence: SAM notices (primary). A failed read is source_unavailable, never no_award_yet. ---
  let notices: SamNoticeRow[];
  try {
    const spellings = [...new Set(keyed.filter((x) => x.key).flatMap((x) => lookupSpellings(x.raw)))];
    const prefix = keyed.find((x) => x.key)!.raw.replace(/-(?:P\d{1,3}|PR\d{6,})$/i, '');
    notices = await deps.samNoticesFor(spellings, prefix);
  } catch {
    return { ...classifyOutcome({ solicitationKey: primaryKey, stage: pursuit.stage, customerUei: null, awards: [], cancellations: [], sourceFailed: true }), checked_at, source_watermark: {} };
  }

  const awards: AwardEvidence[] = [];
  const cancellations: CancellationEvidence[] = [];
  let samSynced: string | null = null;
  for (const n of notices) {
    if (n.synced_at && (!samSynced || n.synced_at > samSynced)) samSynced = n.synced_at;
    const k = solicitationKey(n.solicitation_number);
    if (!k) continue;
    const exact = keys.includes(k);
    const near = !exact && keys.some((key) => k.startsWith(key) || key.startsWith(k));
    if (!exact && !near) continue;
    if (isAwardNotice(n.notice_type) && (n.awardee_name || n.awardee_uei)) {
      awards.push({
        source: 'sam_award_notice', award_id: n.notice_id, notice_id: n.notice_id, piid: null,
        recipient_uei: n.awardee_uei ? n.awardee_uei.trim().toUpperCase() : null,
        recipient_name: n.awardee_name ?? null,
        award_date: n.award_date ?? null,
        amount: typeof n.award_amount === 'number' ? n.award_amount : null,
        matched_on: String(n.solicitation_number),
        evidence_class: exact ? 'CONFIRMED' : 'CANDIDATE',
        url: samUrl(n),
      });
    } else if (exact && (isCancelType(n.notice_type) || CANCEL_TITLE.test(n.title ?? ''))) {
      cancellations.push({ notice_id: n.notice_id, posted_date: n.posted_date ?? null, basis: isCancelType(n.notice_type) ? 'notice_type' : 'title' });
    }
  }

  // --- corroboration (optional): the warehouse agreeing on the awardee UEI for a CONFIRMED SAM award. ---
  let corroboration: string = 'off';
  // Bounded by the earliest posted fiscal year among the matched notices; with no date, no lookup (never unbounded).
  const posted = notices.filter((n) => keys.includes(solicitationKey(n.solicitation_number) ?? '') && n.posted_date).map((n) => String(n.posted_date)).sort()[0];
  const minFy = posted ? fiscalYear(posted) : null;
  if (deps.warehouseAwardsFor && minFy && awards.some((a) => a.evidence_class === 'CONFIRMED' && a.recipient_uei)) {
    try {
      const rows = await deps.warehouseAwardsFor(primaryKey, minFy);
      const ueis = new Set(rows.map((r) => String(r.recipient_uei ?? '').trim().toUpperCase()).filter(Boolean));
      for (const a of awards) if (a.evidence_class === 'CONFIRMED' && a.recipient_uei && ueis.has(a.recipient_uei)) a.corroborated_by = 'usaspending_awards';
      corroboration = 'checked';
    } catch {
      corroboration = 'unavailable'; // corroboration only: a failure never changes the outcome
    }
  }

  let customerUei: string | null = null;
  try {
    customerUei = await deps.customerUei(pursuit.user_email);
  } catch {
    customerUei = null; // no UEI → awarded_other, never won/lost
  }

  const result = classifyOutcome({ solicitationKey: primaryKey, stage: pursuit.stage, customerUei, awards, cancellations, sourceFailed: false });
  return { ...result, checked_at, source_watermark: { sam_opportunities_synced_at: samSynced, corroboration } };
}

/** Federal fiscal year of an ISO date (October starts the next FY). */
export function fiscalYear(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  return mo >= 10 ? y + 1 : y;
}

/** Re-check policy (PRD §7): confirmed rows never; otherwise at most weekly. */
export const RECHECK_MS = 7 * 24 * 60 * 60 * 1000;
export function needsRecheck(row: { checked_at: string; confirmed_by_user: boolean } | null, now: Date): boolean {
  if (!row) return true;
  if (row.confirmed_by_user) return false;
  const t = Date.parse(row.checked_at);
  return !Number.isFinite(t) || now.getTime() - t >= RECHECK_MS;
}

/**
 * Outcome-loop ORACLE (read-only): test the resolver backwards from KNOWN WINS (Eric, 2026-11-29).
 *
 * For a firm's own contract awards (warehouse, CONT_ only, each txn once), every award that carries a solicitation
 * identifier is run through the REAL resolver (resolver.ts) as if the firm were the pursuit's owner: identity = that
 * solicitation identifier, customer UEI = the firm's UEI, NO pursuit row, NO write to pursuit_outcomes. The expected
 * answer is "won"; anything else is a miss with a reason. Awards with NO solicitation identifier are counted by extent
 * competed: that sizes the negotiated work this identity path cannot see.
 */
import { resolvePursuitOutcome, type PursuitRow, type ResolvedOutcome, type ResolverDeps } from './resolver';
import { isSolicitationNumber } from './solicitation-key';

export interface OracleAward {
  award_id: string;
  piid: string | null;
  parent_piid: string | null;
  agency: string | null;
  solicitation_identifier: string | null;
  extent_competed: string | null;
  set_aside: string | null;
  first_action: string | null;
  last_action: string | null;
  obligated: number | null;
}

/** Contract awards for one UEI: one row per award, each txn once, latest non-null solicitation id / extent competed. */
export function oracleAwardsSql(table: string, withFy: boolean): string {
  return `
    SELECT
      award_id,
      ANY_VALUE(piid) AS piid,
      ANY_VALUE(parent_piid) AS parent_piid,
      ANY_VALUE(COALESCE(awarding_sub_agency, awarding_agency)) AS agency,
      ARRAY_AGG(solicitation_identifier IGNORE NULLS ORDER BY action_date DESC LIMIT 1)[SAFE_OFFSET(0)] AS solicitation_identifier,
      ARRAY_AGG(extent_competed IGNORE NULLS ORDER BY action_date ASC LIMIT 1)[SAFE_OFFSET(0)] AS extent_competed,
      ARRAY_AGG(type_of_set_aside IGNORE NULLS ORDER BY action_date ASC LIMIT 1)[SAFE_OFFSET(0)] AS set_aside,
      CAST(MIN(action_date) AS STRING) AS first_action,
      CAST(MAX(action_date) AS STRING) AS last_action,
      SUM(obligation_amount) AS obligated
    FROM (
      SELECT * FROM ${table}
      WHERE recipient_uei = @uei
        ${withFy ? 'AND fiscal_year IN UNNEST(@fys)' : ''}
        AND STARTS_WITH(award_id, 'CONT_')
      QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id) = 1
    )
    GROUP BY award_id
    ORDER BY first_action DESC
    LIMIT 2000
  `;
}

/** The resolver's reads, with identity and owner replaced: no pursuit row, no family, no profile lookup, no writes. */
export function oracleDeps(base: Pick<ResolverDeps, 'samNoticesFor' | 'now'>, solicitationId: string, uei: string): ResolverDeps {
  return {
    solicitationForNotice: async () => solicitationId,
    familyAliases: async () => [],
    samNoticesFor: base.samNoticesFor,
    customerUei: async () => uei,
    now: base.now,
    // warehouseAwardsFor omitted: corroboration off (the award under test IS the warehouse row).
  };
}

export const ORACLE_PURSUIT: PursuitRow = { id: 'oracle', user_email: 'oracle@invalid', workspace_id: null, notice_id: 'oracle', family_id: null, stage: 'submitted' };

export type MissReason =
  | 'hit'
  | 'not_a_solicitation_number'
  | 'no_sam_award_notice'
  | 'no_sam_award_notice_possible_dod_lag'
  | 'near_match_only'
  | 'awardee_uei_mismatch'
  | 'false_lost'
  | 'false_awarded_other'
  | 'cancelled'
  | 'source_unavailable'
  | 'other';

export interface OracleRow {
  award: OracleAward;
  outcome: ResolvedOutcome['outcome'] | 'skipped';
  evidence_class: ResolvedOutcome['evidence_class'] | null;
  reason: MissReason;
  loud: boolean;
  detail: string | null;
}

const DOD = /\b(defense|army|navy|air force|marine|dla|disa|dha|socom|usace|space force)\b/i;
/** DoD may publish award data with a delay; a recent DoD award with no notice yet is flagged as possible lag. */
export const DOD_LAG_DAYS = 90;

export function classifyOracle(award: OracleAward, r: ResolvedOutcome, now: Date): OracleRow {
  const base = { award, outcome: r.outcome, evidence_class: r.evidence_class };
  if (r.outcome === 'won') return { ...base, reason: 'hit', loud: false, detail: null };
  if (r.outcome === 'lost') return { ...base, reason: 'false_lost', loud: true, detail: awardees(r) };
  if (r.outcome === 'awarded_other') {
    // A CONFIRMED award to another UEI on the firm's own won solicitation: a wrong answer, called out loudly.
    const confirmedOther = r.awards.some((a) => a.evidence_class === 'CONFIRMED');
    return { ...base, reason: confirmedOther ? 'false_awarded_other' : 'awardee_uei_mismatch', loud: confirmedOther, detail: awardees(r) };
  }
  if (r.outcome === 'cancelled') return { ...base, reason: 'cancelled', loud: true, detail: r.cancellation?.notice_id ?? null };
  if (r.outcome === 'not_established') {
    if (r.reason === 'not_a_solicitation_number' || r.reason === 'no_solicitation_identity') return { ...base, reason: 'not_a_solicitation_number', loud: false, detail: award.solicitation_identifier };
    if (r.reason === 'source_unavailable') return { ...base, reason: 'source_unavailable', loud: false, detail: null };
    return { ...base, reason: 'other', loud: false, detail: r.reason };
  }
  // no_award_yet: no exact SAM award notice for the firm's own number.
  if (r.awards.some((a) => a.evidence_class === 'CANDIDATE')) return { ...base, reason: 'near_match_only', loud: false, detail: r.awards.map((a) => a.matched_on).join(', ') };
  const ageDays = award.first_action ? (now.getTime() - Date.parse(award.first_action)) / 86_400_000 : Infinity;
  const lag = DOD.test(award.agency ?? '') && ageDays <= DOD_LAG_DAYS;
  return { ...base, reason: lag ? 'no_sam_award_notice_possible_dod_lag' : 'no_sam_award_notice', loud: false, detail: null };
}

function awardees(r: ResolvedOutcome): string {
  return r.awards.map((a) => `${a.recipient_uei ?? a.recipient_name ?? '?'} (${a.evidence_class}, ${a.matched_on})`).join('; ');
}

export async function runOracleAward(award: OracleAward, uei: string, base: Pick<ResolverDeps, 'samNoticesFor' | 'now'>): Promise<OracleRow> {
  const r = await resolvePursuitOutcome(ORACLE_PURSUIT, oracleDeps(base, String(award.solicitation_identifier), uei));
  return classifyOracle(award, r, base.now());
}

export interface OracleSummary {
  awards: number;
  with_solicitation_id: number;
  with_valid_solicitation_number: number;
  coverage_ceiling_pct: number | null;
  won: number;
  won_hit_rate_pct: number | null;
  misses: Record<string, number>;
  loud: number;
  without_solicitation_id: number;
  without_id_by_extent_competed: Record<string, number>;
  negotiated_majority: boolean;
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

export function summarizeOracle(awards: OracleAward[], rows: OracleRow[]): OracleSummary {
  const withId = awards.filter((a) => (a.solicitation_identifier ?? '').trim());
  const valid = withId.filter((a) => isSolicitationNumber(a.solicitation_identifier));
  const without = awards.filter((a) => !(a.solicitation_identifier ?? '').trim());
  const won = rows.filter((r) => r.reason === 'hit').length;
  const misses: Record<string, number> = {};
  for (const r of rows) if (r.reason !== 'hit') misses[r.reason] = (misses[r.reason] ?? 0) + 1;
  const byExtent: Record<string, number> = {};
  for (const a of without) { const k = (a.extent_competed ?? '').trim() || 'not reported'; byExtent[k] = (byExtent[k] ?? 0) + 1; }
  return {
    awards: awards.length,
    with_solicitation_id: withId.length,
    with_valid_solicitation_number: valid.length,
    coverage_ceiling_pct: pct(withId.length, awards.length),
    won,
    won_hit_rate_pct: pct(won, rows.length),
    misses,
    loud: rows.filter((r) => r.loud).length,
    without_solicitation_id: without.length,
    without_id_by_extent_competed: byExtent,
    negotiated_majority: awards.length > 0 && without.length / awards.length > 0.5,
  };
}

/**
 * Capability Statement Rebuild v1: the firm's OWN award history from the awards warehouse, by UEI.
 *
 * One row per AWARD (award_id), each transaction counted ONCE (the warehouse holds duplicated txn_id rows,
 * tasks/awards-warehouse-duplicate-txn-2026-11-28.md; same guard as #2618 and src/lib/mrr/office-awards.ts).
 * `obligated` is the award's NET total across its transactions (SUM, de-obligations included), never one
 * transaction's amount. Current value and ceiling are DIFFERENT facts, returned separately (latest reported), so a
 * ceiling can never stand in for the obligated total.
 *
 * Unknown is never zero: a query failure returns { state: 'unknown' }, never an empty known history.
 */
import { BQ_TABLES, bqJobOptions, bqQuery } from '@/lib/bigquery/client';
import type { AwardHistory, AwardInput } from './facts';

/** Awards fetched for selection; the statement shows at most 4. Largest net obligations first. */
export const FIRM_AWARDS_LIMIT = 60;

export interface FirmAwardRow {
  award_id: string | null;
  piid: string | null;
  parent_piid: string | null;
  awarding_agency: string | null;
  awarding_sub_agency: string | null;
  description: string | null;
  naics_code: string | null;
  psc_code: string | null;
  obligated_net: number | string | null;
  current_value: number | string | null;
  ceiling: number | string | null;
  start_date: string | null;
  end_date: string | null;
  last_action: string | null;
  award_count: number | string | null;
}

export function firmAwardsSql(table: string = BQ_TABLES.awards): string {
  return `
    SELECT
      award_id,
      ANY_VALUE(piid) AS piid,
      ANY_VALUE(parent_piid) AS parent_piid,
      ANY_VALUE(awarding_agency) AS awarding_agency,
      ANY_VALUE(awarding_sub_agency) AS awarding_sub_agency,
      ANY_VALUE(description) AS description,
      ANY_VALUE(naics_code) AS naics_code,
      ANY_VALUE(psc_code) AS psc_code,
      SUM(obligation_amount) AS obligated_net,
      ARRAY_AGG(current_award_value IGNORE NULLS ORDER BY action_date DESC, mod_number DESC LIMIT 1)[SAFE_OFFSET(0)] AS current_value,
      ARRAY_AGG(potential_award_value IGNORE NULLS ORDER BY action_date DESC, mod_number DESC LIMIT 1)[SAFE_OFFSET(0)] AS ceiling,
      CAST(MIN(pop_start_date) AS STRING) AS start_date,
      CAST(MAX(pop_end_date) AS STRING) AS end_date,
      CAST(MAX(action_date) AS STRING) AS last_action,
      COUNT(*) OVER () AS award_count
    FROM (
      SELECT * FROM ${table}
      WHERE recipient_uei = @uei
        -- Contracts only (CONT_AWD_ / CONT_IDV_): an assistance award (grant, loan) is never contract past performance.
        AND STARTS_WITH(award_id, 'CONT_')
        AND award_id IS NOT NULL AND piid IS NOT NULL AND TRIM(piid) != ''
      QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id) = 1
    )
    GROUP BY award_id
    ORDER BY obligated_net DESC NULLS LAST
    LIMIT @limit
  `;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  return s ? s : null;
};

export function mapFirmAwardRow(r: FirmAwardRow): AwardInput | null {
  const awardId = str(r.award_id);
  // Contracts only, also guarded here so a row from any other source can never become past performance.
  if (!awardId || !/^CONT_/i.test(awardId)) return null;
  return {
    awardId,
    piid: str(r.piid),
    parentPiid: str(r.parent_piid),
    agency: str(r.awarding_agency),
    subAgency: str(r.awarding_sub_agency),
    description: str(r.description),
    naics: str(r.naics_code),
    psc: str(r.psc_code),
    // null stays null (not reported); a reported 0 stays 0.
    obligated: num(r.obligated_net),
    currentValue: num(r.current_value),
    ceiling: num(r.ceiling),
    start: str(r.start_date),
    end: str(r.end_date),
  };
}

export type FirmAwardsQuery = (sql: string, params: { uei: string; limit: number }) => Promise<FirmAwardRow[]>;

const defaultQuery: FirmAwardsQuery = (sql, params) => bqQuery<FirmAwardRow>({
  query: sql,
  params,
  // Clustered on (recipient_uei, recipient_name): a UEI-scoped scan measures well under 1 GiB.
  ...bqJobOptions({ feature: 'capstat_rebuild', tool: 'firm-awards', queryFamily: 'recipient-award-history', maximumBytesBilled: 2 * 1024 * 1024 * 1024 }),
});

export interface FirmAwardHistory {
  history: AwardHistory;
  /** Distinct awards the warehouse holds for this UEI (null when unknown). May exceed the rows fetched. */
  totalAwards: number | null;
}

export async function fetchFirmAwardHistory(uei: string, query: FirmAwardsQuery = defaultQuery): Promise<FirmAwardHistory> {
  const u = String(uei || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{12}$/.test(u)) return { history: { state: 'unknown', reason: 'invalid_uei' }, totalAwards: null };
  try {
    const rows = await query(firmAwardsSql(), { uei: u, limit: FIRM_AWARDS_LIMIT });
    const awards = (rows ?? []).map(mapFirmAwardRow).filter((a): a is AwardInput => a !== null);
    const total = rows?.length ? num(rows[0]!.award_count) : 0;
    return { history: { state: 'known', awards }, totalAwards: total ?? awards.length };
  } catch {
    return { history: { state: 'unknown', reason: 'award_history_unavailable' }, totalAwards: null };
  }
}

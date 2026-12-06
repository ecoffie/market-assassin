/**
 * MRR-05: the CODED market for a requirement, the primary measured-market figure in §15.
 *
 * Obligations in the award record for the requirement's NAICS (and PSC when given), scoped to the contracting office
 * when one was given (else the agency, else national), over the last three complete fiscal years. One aggregate query:
 * total obligated, distinct awards, distinct recipients, and the four largest recipients' obligations (concentration).
 *
 * The exact-phrase keyword coverage stays beside it as the earlier exact-phrase figure (a lower bound on spending for that exact phrase). This query never loosens that figure.
 * The award record carries no business-size or set-aside field, so the coded market cannot measure a small-business
 * share; §15 says so instead of estimating one.
 */
import { BQ_TABLES, bqJobOptions, bqQuery } from '@/lib/bigquery/client';
import { naicsCodesForMarket } from './naics-2022-crosswalk';

export interface CodedMarketQuery {
  naics: string;
  psc?: string;
  officeCode?: string;
  agency?: string;
  fyFrom: number;
  fyTo: number;
}

export interface CodedMarketResult {
  ok: boolean;
  error?: string;
  /** null when the query failed (unknown). 0 with recipients 0 = measured empty. */
  obligated: number | null;
  awardCount: number | null;
  recipients: number | null;
  /** Largest recipients by obligations, at most four. */
  top: Array<{ uei: string; name: string; obligated: number }>;
  query: CodedMarketQuery;
  retrievedAt: string;
  /** The named agency matched no awarding agency or sub-agency. Not a measured zero. */
  agencyUnresolved?: boolean;
}

export type CodedMarketLookup = (q: CodedMarketQuery) => Promise<CodedMarketResult>;

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

export async function queryCodedMarket(q: CodedMarketQuery): Promise<CodedMarketResult> {
  const retrievedAt = new Date().toISOString();
  const naicsCodes = naicsCodesForMarket(q.naics);
  const params = {
    naicsCodes,
    psc: q.psc?.trim().toUpperCase() || '',
    office: q.officeCode?.trim().toUpperCase() || '',
    agency: q.officeCode ? '' : (q.agency?.trim() || ''),
    fyFrom: q.fyFrom,
    fyTo: q.fyTo,
  };
  try {
    const rows = await bqQuery<{
      obligated: number | string | null;
      award_count: number | string | null;
      recipients: number | string | null;
      top: Array<{ uei: string | null; name: string | null; obligated: number | string | null }> | null;
    }>({
      query: `
        WITH by_recipient AS (
          SELECT
            recipient_uei,
            ANY_VALUE(recipient_name) AS name,
            SUM(obligation_amount) AS obligated,
            COUNT(DISTINCT award_id) AS awards
          FROM (
            SELECT * FROM ${BQ_TABLES.awards}
            WHERE fiscal_year BETWEEN @fyFrom AND @fyTo
              AND naics_code IN UNNEST(@naicsCodes)
              AND (@psc = '' OR psc_code = @psc)
              AND (@office = '' OR awarding_office_code = @office)
              AND (@agency = '' OR awarding_agency = @agency OR awarding_sub_agency = @agency)
            QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id) = 1
          )
          GROUP BY recipient_uei
        )
        SELECT
          SUM(obligated) AS obligated,
          SUM(awards) AS award_count,
          COUNT(*) AS recipients,
          ARRAY_AGG(STRUCT(recipient_uei AS uei, name, obligated) ORDER BY obligated DESC LIMIT 4) AS top
        FROM by_recipient
      `,
      params,
      ...bqJobOptions({
        feature: 'mrr',
        tool: 'coded-market',
        queryFamily: 'coded-market-aggregate',
        maximumBytesBilled: String(20 * 1024 * 1024 * 1024),
      }),
    });
    const r = rows[0];
    const recipients = num(r?.recipients);
    // No aggregate row, or no recipient count: the result is unknown, never an empty market.
    if (!r || recipients === null) {
      return { ok: false, error: 'coded-market aggregate returned no count', obligated: null, awardCount: null, recipients: null, top: [], query: q, retrievedAt };
    }
    // A free-text agency that matches no awarding agency or sub-agency is unresolved.
    // Dropping the filter would silently broaden the search; reporting 0 would invent a measured empty market.
    if (recipients === 0 && params.agency) {
      const known = await bqQuery<{ known: number }>({
        query: `
          -- agency name resolution: does this exact name exist as an awarding agency or sub-agency?
          SELECT 1 AS known
          FROM ${BQ_TABLES.awards}
          WHERE awarding_agency = @agency OR awarding_sub_agency = @agency
          LIMIT 1
        `,
        params: { agency: params.agency },
        ...bqJobOptions({
          feature: 'mrr',
          tool: 'coded-market',
          queryFamily: 'coded-market-agency-name',
          maximumBytesBilled: String(20 * 1024 * 1024 * 1024),
        }),
      });
      if (known.length === 0) {
        return {
          ok: false,
          agencyUnresolved: true,
          error: `agency name did not match an awarding agency or sub-agency: ${params.agency}`,
          obligated: null,
          awardCount: null,
          recipients: null,
          top: [],
          query: q,
          retrievedAt,
        };
      }
    }
    return {
      ok: true,
      // An aggregate over zero rows returns one row of NULLs: that is a measured empty market, reported as 0.
      obligated: recipients === 0 ? 0 : num(r?.obligated),
      awardCount: recipients === 0 ? 0 : num(r?.award_count),
      recipients,
      top: (r?.top ?? [])
        .map((t) => ({ uei: String(t.uei ?? ''), name: String(t.name ?? '') || 'Name not reported', obligated: num(t.obligated) }))
        // A recipient with no reported amount is left out of the top list, never shown as $0.
        .filter((t): t is { uei: string; name: string; obligated: number } => t.obligated !== null && t.obligated > 0),
      query: q,
      retrievedAt,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      obligated: null,
      awardCount: null,
      recipients: null,
      top: [],
      query: q,
      retrievedAt,
    };
  }
}

/**
 * Stored competition fields for recompete rows (2026-11-29) — pure mapping + the warehouse query.
 * Runner: scripts/enrich-recompete-competition.ts (dry-run by default). Migration: 20261129_recompete_competition_fields.sql.
 *
 * Meaning is IDENTICAL to the live competition object: the warehouse row is mapped onto the same
 * AwardCompetitionFields and classified by the same classifyCompetition (src/lib/opportunities/competition-facts.ts).
 *
 * Join: recompete_opportunities.contract_id IS USASpending's generated award id (CONT_AWD_* / CONT_IDV_*), which is
 * exactly the warehouse's award_id. Exact match — no PIID guessing, no cross-agency collision.
 *
 * Which transaction: competition fields are recorded on the BASE action and are often blank on later
 * modifications, so each field takes its EARLIEST non-null value by action_date (then mod_number). A field no
 * transaction carries stays NULL — never 0, never "Full & Open" by default.
 *
 * Warehouse columns (#2643 COMPETITION_COLUMNS, plus the legacy `set_aside` description). The runner refuses unless
 * every one exists in `awards` — a missing column is "not ingested yet", never "not competed".
 */
import { classifyCompetition, type AwardCompetitionFields, type CompetitionClass } from '@/lib/opportunities/competition-facts';

export const REQUIRED_WAREHOUSE_COLUMNS = ['award_id', 'action_date', 'mod_number', 'set_aside', 'extent_competed_code', 'extent_competed', 'number_of_offers_received', 'fair_opportunity_limited_sources'] as const;

export const COMPETITION_FIELDS_SOURCE = 'bq_awards_competition';

/** One warehouse row per award_id (the earliest non-null value of each field). */
export interface WarehouseCompetitionRow {
  award_id: string;
  extent_competed_code: string | null;
  extent_competed: string | null;
  set_aside: string | null;
  number_of_offers_received: number | string | null;
  fair_opportunity_limited_sources: string | null;
}

export interface RecompeteCompetitionUpdate {
  contract_id: string;
  competition_class: CompetitionClass;
  number_of_offers: number | null;
  competition_type: string | null;
  order_fair_opportunity: string | null;
  order_competed_among_holders: boolean | null;
  competition_fields_source: string | null;
  competition_checked_at: string;
}

export function warehouseToAwardFields(r: WarehouseCompetitionRow): AwardCompetitionFields {
  return {
    extent_competed: r.extent_competed_code,
    extent_competed_description: r.extent_competed,
    type_set_aside_description: r.set_aside,
    // The warehouse holds only the other-than-full-and-open CODE, not its text: the stated reason stays unknown.
    other_than_full_and_open_description: null,
    number_of_offers_received: r.number_of_offers_received,
    fair_opportunity_limited_sources_description: r.fair_opportunity_limited_sources,
  };
}

/**
 * The update for one recompete row. `row` undefined = the award_id is not in the warehouse: the row is stamped
 * checked with class 'unknown' and NO source, and its existing number_of_offers / competition_type are kept
 * (the RPC only overwrites those on a match).
 */
export function competitionUpdateFor(contractId: string, row: WarehouseCompetitionRow | undefined, nowIso: string): RecompeteCompetitionUpdate {
  if (!row) {
    return {
      contract_id: contractId, competition_class: 'unknown', number_of_offers: null, competition_type: null,
      order_fair_opportunity: null, order_competed_among_holders: null, competition_fields_source: null, competition_checked_at: nowIso,
    };
  }
  const f = classifyCompetition(warehouseToAwardFields(row));
  return {
    contract_id: contractId,
    competition_class: f.class,
    number_of_offers: f.offers_received,
    competition_type: f.class === 'unknown' ? null : f.label,
    order_fair_opportunity: f.order_fair_opportunity ?? null,
    order_competed_among_holders: f.order_competed_among_holders ?? null,
    competition_fields_source: COMPETITION_FIELDS_SOURCE,
    competition_checked_at: nowIso,
  };
}

/** One row per award_id; each field = its earliest non-null value. Bind param @ids (ARRAY<STRING>). */
export function buildWarehouseCompetitionSql(awardsTable: string): string {
  const first = (col: string) =>
    `ARRAY_AGG(${col} IGNORE NULLS ORDER BY action_date, mod_number LIMIT 1)[SAFE_OFFSET(0)] AS ${col}`;
  return `
    SELECT award_id,
      ${first('extent_competed_code')},
      ${first('extent_competed')},
      ${first('set_aside')},
      ${first('number_of_offers_received')},
      ${first('fair_opportunity_limited_sources')}
    FROM ${awardsTable}
    WHERE award_id IN UNNEST(@ids)
    GROUP BY award_id`;
}

/** Columns from REQUIRED_WAREHOUSE_COLUMNS missing in the live table (empty = OK to run). */
export function missingWarehouseColumns(liveColumns: readonly string[]): string[] {
  const live = new Set(liveColumns.map((c) => c.toLowerCase()));
  return REQUIRED_WAREHOUSE_COLUMNS.filter((c) => !live.has(c));
}

export function tallyUpdates(updates: readonly RecompeteCompetitionUpdate[]) {
  const t = { checked: 0, matched: 0, competed: 0, not_competed: 0, unknown_matched: 0, unmatched: 0, with_offers: 0, one_or_two_offers: 0, orders_with_fair_opportunity_code: 0 };
  for (const u of updates) {
    t.checked += 1;
    if (!u.competition_fields_source) { t.unmatched += 1; continue; }
    t.matched += 1;
    if (u.competition_class === 'competed') t.competed += 1;
    else if (u.competition_class === 'not_competed') t.not_competed += 1;
    else t.unknown_matched += 1;
    if (u.number_of_offers != null) { t.with_offers += 1; if (u.number_of_offers <= 2) t.one_or_two_offers += 1; }
    if (u.order_competed_among_holders != null) t.orders_with_fair_opportunity_code += 1;
  }
  return t;
}

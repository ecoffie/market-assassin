/**
 * Annual federal OBLIGATIONS for a company — the per-fiscal-year FLOW, rolled up
 * to the PARENT so it survives a segment-reporting reader.
 *
 * ── Why this exists (measured 2026-07-17) ────────────────────────────────────
 * `spending_by_award` (what search_past_contracts uses) returns each award's
 * LIFETIME amount — a STOCK. `time_period` there only selects WHICH awards come
 * back; it does not scope the amount. Proof: award SAQMMA11F0233 returns an
 * identical $2,087,211,598 in an FY2023 window AND an FY2024 window, and its
 * period of performance ENDED 2021-08-08. Summing those books the same $2.09B
 * into every year, from an award that wasn't performing in either.
 *
 * ── Why it is built THIS way (three wrong versions came first) ───────────────
 * The obvious fix — summing `spending_by_category/recipient` over a name search
 * — is also wrong, and worse because it looks approximately right.
 * `recipient_search_text` is FUZZY, so the total becomes an artifact of your own
 * entity cap:
 *     L3HARRIS FY2023:  limit 1 → $1.48B · limit 5 → $4.05B · limit 25 → $7.29B
 * and by 25 it had swept in CAE USA INC., a different company. A figure that
 * moves when you change a LIMIT is not a measurement.
 *
 * So: resolve the name/UEI to USASpending's own PARENT record (`recipient_level`
 * 'P') and ask `spending_over_time` for one aggregate per FY. No per-entity rows
 * → nothing to cap → no artifact. Verified stable: FY2023 $7.42B, FY2024 $7.24B,
 * FY2025 $7.30B. The parent mapping is USASpending's own (it correctly includes
 * Aerojet Rocketdyne, which L3Harris acquired in 2023) — not our guess.
 *
 * The recipient_id filter is genuinely applied, not silently ignored — verified
 * against a control: with the parent id the top row is L3Harris ($1.48B);
 * without it, Lockheed ($32.45B).
 *
 * ── Why the parent-level (-P) id is no longer summed (measured 2026-11-29) ──────
 * USASpending's PARENT-level recipient id only covers transactions recorded WHILE the parent link existed.
 * Cole Engineering Services (UEI KPTFNV8G23L1), FY2024, award types A–D:
 *   by parent id  …-P : 31 transactions, $89,406,657.66
 *   by the UEI / child id …-C : 52 transactions, $107,598,563.25 (= the award warehouse, to the cent)
 * The 21 dropped transactions ($18,191,905.59) are the SAME company, all dated 2023-10-26 → 2024-02-23; every
 * parent-level transaction is 2024-03-06 or later. Summing -P undercounted this company by 17%.
 * So the parent record is used only to find the FAMILY (the parent's UEI + its children's UEIs); the money is summed
 * per UEI: the award warehouse first (txn-deduplicated, IDV vehicles excluded), and — when the warehouse cannot answer
 * (an agency filter, or BigQuery unavailable) — live spending_over_time by UEI (recipient_search_text), never by -P.
 * Record: tasks/usaspending-live-vs-warehouse-audit-2026-11-29.md §2a.
 */
import { CONTRACT_AWARD_TYPE_CODES } from '@/lib/market/spend-query';
import { usaSpendingAwardingAgencyFilter } from '@/lib/usaspending/awarding-agency-filter';
import { expandUsaSpendingNaics, unrecognizedCatalogNaics } from '@/lib/usaspending/naics-filter';
import { fiscalYearTimePeriod, latestCompleteFiscalYear } from '@/lib/utils/fiscal-year';
import { bqQuery, BQ_TABLES } from '@/lib/bigquery/client';
import { assessPublicationLag, warehouseDefenseLag } from '@/lib/usaspending/freshness';

const RECIPIENT_URL = 'https://api.usaspending.gov/api/v2/recipient/';
const CHILDREN_URL = 'https://api.usaspending.gov/api/v2/recipient/children/';
const UEI = /^[A-Z0-9]{12}$/;
/** UEIs per live spending_over_time call (recipient_search_text list). */
const LIVE_UEI_BATCH = 25;
/** A family larger than this is summed in the warehouse only (live would take dozens of calls). */
const MAX_LIVE_UEIS = 200;

export type ObligationsSource = 'warehouse' | 'usaspending_live';

/** Injectable I/O for tests. */
export interface AnnualObligationsDeps {
  fetch: typeof fetch;
  bq: <T>(q: { query: string; params?: Record<string, unknown>; maximumBytesBilled?: string }) => Promise<T[]>;
  now?: () => Date;
}
const defaultDeps: AnnualObligationsDeps = {
  fetch: (...a) => fetch(...a),
  bq: (q) => bqQuery(q as Parameters<typeof bqQuery>[0]),
};
const OVER_TIME_URL = 'https://api.usaspending.gov/api/v2/search/spending_over_time/';

/** Default series length, inclusive of toFy. */
const DEFAULT_SERIES_YEARS = 3;
/** A long series is a wide window; USASpending 400s on absurd ranges. */
const MAX_SERIES_YEARS = 10;

export interface AnnualObligationsOptions {
  /** Company name or UEI. Resolved to USASpending's parent recipient record. */
  recipient: string;
  fromFy?: number;
  toFy?: number;
  naics?: string;
  agency?: string;
}

export interface ResolvedRecipient {
  name: string;
  uei: string | null;
  /** 'P' = parent (rolls up subsidiaries), 'C' = child, 'R' = standalone. */
  level: string | null;
  id: string;
  /** FALSE when no parent record existed and we fell back to a child/standalone. */
  is_parent: boolean;
}

export interface FiscalYearObligation {
  fiscal_year: number;
  label: string;
  /** Obligations recorded INSIDE this FY, for the whole parent family. */
  obligated: number;
  /** TRUE when the FY has not ended, OR its Defense dollars are not fully published yet — the figure will rise. */
  partial: boolean;
  /** Why partial: 'fy_not_ended' | 'defense_publication_lag'. Absent when complete. */
  partial_reason?: 'fy_not_ended' | 'defense_publication_lag';
  /** Department of Defense obligations inside this FY (warehouse only; null on the live path). */
  dod_obligated?: number | null;
}

export interface AnnualObligationsResult {
  query: string;
  resolved: ResolvedRecipient | null;
  years: FiscalYearObligation[];
  /** Null when spending data is unavailable — never a fabricated $0. */
  total: number | null;
  degraded: boolean;
  amount_status: ObligationAmountStatus;
  /** Where the dollars came from. Null when no money read happened. */
  source: ObligationsSource | null;
  /** The UEIs summed (the parent's own + its children). Empty when unresolved. */
  ueis_counted: string[];
  /** Why the live path was used, when it was. */
  source_note: string | null;
  /**
   * Defense publication lag (the one rule every warehouse tool states): Defense actions publish ~90 days late, so the
   * newest FYs can be short. Present only when Defense dollars are in scope; null otherwise.
   */
  lag_note: string | null;
  /** Present when the caller supplied a NAICS filter that could not be resolved; no money query ran. */
  invalid_naics?: string;
  /** Present when a queried 2-/4-/6-digit NAICS code is not in the NAICS catalog and returned $0. */
  unrecognized_naics?: string[];
  /** Applied vs dropped NAICS codes when a NAICS filter was supplied. */
  naicsFilter?: {
    requested: string;
    applied: string[];
    unresolved: string[];
    notQueried?: boolean;
    unrecognizedCatalog?: string[];
  };
}

export type ObligationAmountStatus = 'unavailable' | 'zero' | 'positive' | 'unresolved';

export function classifyObligationAmount(input: {
  degraded: boolean;
  resolved: boolean;
  total: number;
}): { total: number | null; amount_status: ObligationAmountStatus } {
  if (input.degraded) return { total: null, amount_status: 'unavailable' };
  if (!input.resolved) return { total: null, amount_status: 'unresolved' };
  if (input.total > 0) return { total: input.total, amount_status: 'positive' };
  return { total: 0, amount_status: 'zero' };
}

/**
 * Resolve a name/UEI to USASpending's recipient record, PREFERRING the parent.
 * Sorted by amount desc, so the first 'P' is the real parent, not a same-named
 * shell.
 */
async function resolveParent(query: string, deps: AnnualObligationsDeps = defaultDeps): Promise<{ rec: ResolvedRecipient | null; degraded: boolean }> {
  let res: Response;
  try {
    res = await deps.fetch(RECIPIENT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword: query, limit: 25, order: 'desc', sort: 'amount', award_type: 'contracts' }),
    });
  } catch (e) {
    console.error('[annual-obligations] recipient lookup threw:', e instanceof Error ? e.message : e);
    return { rec: null, degraded: true };
  }
  if (!res.ok) {
    console.error(`[annual-obligations] recipient lookup ${res.status}`);
    return { rec: null, degraded: true };
  }

  let rows: Array<Record<string, unknown>>;
  try {
    rows = ((await res.json()) as { results?: Array<Record<string, unknown>> }).results ?? [];
  } catch {
    return { rec: null, degraded: true };
  }
  // Empty = a genuine miss (name doesn't match USASpending), NOT an error. The
  // caller must be able to tell those apart, so degraded stays false.
  if (!rows.length) return { rec: null, degraded: false };

  // A small firm may have only a child/standalone record — a legitimate answer,
  // but flagged so nobody reads it as a consolidated rollup.
  const parent = rows.find((r) => r.recipient_level === 'P');
  const pick = parent ?? rows[0];
  return {
    rec: {
      name: String(pick.name ?? query),
      uei: (pick.uei as string) ?? null,
      level: (pick.recipient_level as string) ?? null,
      id: String(pick.id ?? ''),
      is_parent: pick.recipient_level === 'P',
    },
    degraded: false,
  };
}

/** The family's UEIs: the resolved UEI, plus — for a parent — every UEI the warehouse or USASpending lists under it. */
export async function familyUeis(rec: ResolvedRecipient, deps: AnnualObligationsDeps): Promise<{ ueis: string[]; from: string }> {
  const own = (rec.uei ?? '').toUpperCase();
  if (!UEI.test(own)) return { ueis: [], from: 'none' };
  if (!rec.is_parent) return { ueis: [own], from: 'self' };
  const set = new Set<string>([own]);
  try {
    const rows = await deps.bq<{ uei: string }>({
      query: `SELECT DISTINCT recipient_uei AS uei FROM ${BQ_TABLES.recipients} WHERE recipient_uei = @p OR parent_uei = @p`,
      params: { p: own },
    });
    for (const r of rows) if (UEI.test(String(r.uei ?? '').toUpperCase())) set.add(String(r.uei).toUpperCase());
    return { ueis: [...set].sort(), from: 'warehouse_recipients' };
  } catch {
    try {
      const res = await deps.fetch(`${CHILDREN_URL}${own}/`);
      if (!res.ok) throw new Error(String(res.status));
      const kids = (await res.json()) as Array<{ uei?: string | null }>;
      for (const k of kids) if (UEI.test(String(k.uei ?? '').toUpperCase())) set.add(String(k.uei).toUpperCase());
      return { ueis: [...set].sort(), from: 'usaspending_children' };
    } catch {
      return { ueis: [...set], from: 'self_only' };
    }
  }
}

/** Warehouse: net obligations per FY over the family's UEIs, prime contracts only (no IDV vehicles), txn-deduplicated. */
export function warehouseAnnualSql(hasNaicsFilter = false): string {
  const naicsClause = hasNaicsFilter
    ? '\n        AND EXISTS (SELECT 1 FROM UNNEST(@naics_prefixes) AS p WHERE STARTS_WITH(naics_code, p))'
    : '';
  return `
    SELECT fiscal_year,
           ROUND(SUM(obligation_amount), 2) AS obligated,
           ROUND(SUM(IF(awarding_agency_code = '097', obligation_amount, 0)), 2) AS dod_obligated
    FROM (
      SELECT fiscal_year, obligation_amount, awarding_agency_code
      FROM ${BQ_TABLES.awards}
      WHERE recipient_uei IN UNNEST(@ueis)
        AND fiscal_year BETWEEN @from_fy AND @to_fy
        AND (award_or_idv_flag IS NULL OR award_or_idv_flag != 'IDV')
        AND NOT STARTS_WITH(award_id, 'CONT_IDV_')${naicsClause}
      QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id) = 1
    )
    GROUP BY fiscal_year
    ORDER BY fiscal_year`;
}

export async function getRecipientAnnualObligations(
  opts: AnnualObligationsOptions,
  deps: AnnualObligationsDeps = defaultDeps,
): Promise<AnnualObligationsResult> {
  const query = opts.recipient.trim();
  const none = { source: null, ueis_counted: [] as string[], source_note: null, lag_note: null };
  const now = deps.now ? deps.now() : new Date();
  if (!query) {
    const classified = classifyObligationAmount({ degraded: false, resolved: false, total: 0 });
    return { query: '', resolved: null, years: [], ...classified, degraded: false, ...none };
  }

  const currentFy = latestCompleteFiscalYear();
  const toFy = opts.toFy ?? currentFy;
  const requestedFrom = opts.fromFy ?? toFy - (DEFAULT_SERIES_YEARS - 1);
  if (toFy < requestedFrom) {
    const classified = classifyObligationAmount({ degraded: false, resolved: false, total: 0 });
    return { query, resolved: null, years: [], ...classified, degraded: false, ...none };
  }
  const fromFy = toFy - requestedFrom + 1 > MAX_SERIES_YEARS ? toFy - (MAX_SERIES_YEARS - 1) : requestedFrom;

  const rawNaics = (opts.naics ?? '').trim();
  const naicsExp = rawNaics ? expandUsaSpendingNaics(rawNaics) : null;
  const naicsCodes = naicsExp?.codes ?? [];
  const droppedNaics = naicsExp
    ? (naicsCodes.length === 0 && naicsExp.unresolved.length === 0 ? [rawNaics] : naicsExp.unresolved)
    : [];
  const invalidNaicsFilter = rawNaics.length > 0 && naicsCodes.length === 0;
  // If every supplied NAICS code is malformed or unresolvable (e.g. "R425", "31-33", "999", ","),
  // refuse before touching USASpending or the warehouse — never silently drop it into unfiltered
  // all-NAICS obligations AND never report a fabricated $0.
  if (invalidNaicsFilter) {
    return {
      query,
      resolved: null,
      years: [],
      amount_status: 'unresolved',
      total: null,
      degraded: false,
      source: null,
      ueis_counted: [],
      source_note: `NAICS filter "${rawNaics}" could not be resolved to valid USASpending codes — obligations were not queried.`,
      lag_note: null,
      invalid_naics: rawNaics,
      naicsFilter: {
        requested: rawNaics,
        applied: [],
        unresolved: droppedNaics,
        notQueried: true,
      },
    };
  }
  const baseNaicsFilter = naicsExp
    ? { requested: rawNaics, applied: naicsCodes, unresolved: droppedNaics }
    : undefined;

  const { rec, degraded: resolveDegraded } = await resolveParent(query, deps);
  if (!rec?.id) {
    const classified = classifyObligationAmount({ degraded: resolveDegraded, resolved: false, total: 0 });
    return { query, resolved: rec, years: [], ...classified, degraded: resolveDegraded, ...none };
  }

  const { ueis } = await familyUeis(rec, deps);
  if (!ueis.length) {
    const classified = classifyObligationAmount({ degraded: true, resolved: true, total: 0 });
    return { query, resolved: rec, years: [], ...classified, degraded: true, source: null, ueis_counted: [], source_note: 'the resolved recipient has no UEI to sum by', lag_note: null };
  }
  const toYears = (rows: Array<{ fiscal_year: number | string; obligated: number | string; dod_obligated?: number | string | null }>): FiscalYearObligation[] =>
    rows.map((r) => {
      const fy = Number(r.fiscal_year);
      const y: FiscalYearObligation = { fiscal_year: fy, label: `FY${fy}`, obligated: Number(r.obligated) || 0, partial: fy > currentFy };
      if (y.partial) y.partial_reason = 'fy_not_ended';
      if (r.dod_obligated !== undefined) y.dod_obligated = r.dod_obligated == null ? null : Number(r.dod_obligated) || 0;
      return y;
    }).filter((y) => Number.isFinite(y.fiscal_year)).sort((a, b) => a.fiscal_year - b.fiscal_year);
  /** Mark every FY that ends after the Defense cutoff partial (its Defense dollars are not all published yet). */
  const applyDefenseLag = (years: FiscalYearObligation[], cutoff: string) => {
    for (const y of years) {
      if (!y.partial && `${y.fiscal_year}-09-30` > cutoff) { y.partial = true; y.partial_reason = 'defense_publication_lag'; }
    }
  };

  // 1. Warehouse first — unless an agency filter is asked (its name mapping is USASpending's).
  let note: string | null = opts.agency ? 'an agency filter was requested (USASpending agency names), so the live path was used' : null;
  if (!opts.agency) {
    try {
      const hasNaics = naicsCodes.length > 0;
      const rows = await deps.bq<{ fiscal_year: number; obligated: number }>({
        query: warehouseAnnualSql(hasNaics),
        params: hasNaics
          ? { ueis, from_fy: fromFy, to_fy: toFy, naics_prefixes: naicsCodes }
          : { ueis, from_fy: fromFy, to_fy: toFy },
        maximumBytesBilled: String(20 * 1024 ** 3),
      });
      const years = toYears(rows);
      const dod = years.reduce((s2, y) => s2 + Math.abs(y.dod_obligated ?? 0), 0);
      const lag = warehouseDefenseLag({
        fyFrom: fromFy, fyTo: toFy, now,
        defenseEvidence: dod > 0 ? `the family has Department of Defense obligations in FY${fromFy}–FY${toFy} (warehouse)` : null,
      });
      if (lag) applyDefenseLag(years, lag.dod_complete_through);
      const summed = years.reduce((s2, y) => s2 + y.obligated, 0);
      const unrecognized = hasNaics && summed === 0 ? unrecognizedCatalogNaics(naicsCodes) : [];
      if (unrecognized.length > 0) {
        return {
          query,
          resolved: rec,
          years: [],
          amount_status: 'unresolved',
          total: null,
          degraded: false,
          source: 'warehouse',
          ueis_counted: ueis,
          source_note: `NAICS code ${unrecognized.join(', ')} is not recognized in the NAICS catalog and returned no obligations — do not report $0.`,
          lag_note: null,
          unrecognized_naics: unrecognized,
          naicsFilter: { ...baseNaicsFilter!, unrecognizedCatalog: unrecognized },
        };
      }
      const classified = classifyObligationAmount({ degraded: false, resolved: true, total: summed });
      return {
        query,
        resolved: rec,
        years,
        ...classified,
        degraded: false,
        source: 'warehouse',
        ueis_counted: ueis,
        source_note: null,
        lag_note: lag?.note ?? null,
        ...(baseNaicsFilter ? { naicsFilter: baseNaicsFilter } : {}),
      };
    } catch (e) {
      note = `the award warehouse was unavailable (${e instanceof Error ? e.message.slice(0, 120) : 'error'}), so the live path was used`;
    }
  }

  // 2. Live fallback — by UEI (recipient_search_text), NEVER by the parent-level recipient id.
  if (ueis.length > MAX_LIVE_UEIS) {
    const classified = classifyObligationAmount({ degraded: true, resolved: true, total: 0 });
    return { query, resolved: rec, years: [], ...classified, degraded: true, source: null, ueis_counted: ueis, source_note: `${note ?? 'live path'}; but the family has ${ueis.length} UEIs, too many to sum live`, lag_note: null, ...(baseNaicsFilter ? { naicsFilter: baseNaicsFilter } : {}) };
  }
  const byFy = new Map<number, number>();
  let degraded = resolveDegraded;
  // USASpending rejects 3- and 5-digit NAICS with HTTP 400; expand to official 4-/6-digit children.
  const liveNaicsCodes = naicsCodes;
  for (let i = 0; i < ueis.length; i += LIVE_UEI_BATCH) {
    const filters: Record<string, unknown> = {
      award_type_codes: CONTRACT_AWARD_TYPE_CODES,
      recipient_search_text: ueis.slice(i, i + LIVE_UEI_BATCH),
      time_period: [{ start_date: fiscalYearTimePeriod(fromFy).start_date, end_date: fiscalYearTimePeriod(toFy).end_date }],
    };
    if (liveNaicsCodes.length) filters.naics_codes = { require: liveNaicsCodes };
    // Sub-tier for military departments (Navy/Army/Air Force are not USASpending toptiers).
    if (opts.agency) filters.agencies = [usaSpendingAwardingAgencyFilter(opts.agency)];
    try {
      const res = await deps.fetch(OVER_TIME_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ group: 'fiscal_year', filters }),
      });
      if (!res.ok) throw new Error(`spending_over_time ${res.status}`);
      const body = (await res.json()) as { results?: Array<{ time_period?: { fiscal_year?: string | number }; aggregated_amount?: number }> };
      for (const r of body.results ?? []) {
        const fy = Number(r.time_period?.fiscal_year);
        if (Number.isFinite(fy)) byFy.set(fy, (byFy.get(fy) ?? 0) + (r.aggregated_amount ?? 0));
      }
    } catch (e) {
      console.error('[annual-obligations] spending_over_time failed:', e instanceof Error ? e.message : e);
      degraded = true; // a missing batch makes the whole series partial — never report it as complete
      break;
    }
  }
  const years = degraded ? [] : toYears([...byFy.entries()].map(([fiscal_year, obligated]) => ({ fiscal_year, obligated })));
  // Live has no per-agency split here: the Defense lag applies unless a civilian-only agency was asked (same rule as
  // search_past_contracts). Publication lag is the source's, so it binds live answers too.
  const liveLag = assessPublicationLag({ dateFrom: fiscalYearTimePeriod(fromFy).start_date, dateTo: fiscalYearTimePeriod(toFy).end_date, agency: opts.agency, now });
  if (!degraded && liveLag.applies) applyDefenseLag(years, liveLag.dod_complete_through);
  const summed = years.reduce((s2, y) => s2 + y.obligated, 0);
  const unrecognized = !degraded && liveNaicsCodes.length > 0 && summed === 0 ? unrecognizedCatalogNaics(liveNaicsCodes) : [];
  if (unrecognized.length > 0) {
    return {
      query,
      resolved: rec,
      years: [],
      amount_status: 'unresolved',
      total: null,
      degraded: false,
      source: 'usaspending_live',
      ueis_counted: ueis,
      source_note: `NAICS code ${unrecognized.join(', ')} is not recognized in the NAICS catalog and returned no obligations — do not report $0.`,
      lag_note: null,
      unrecognized_naics: unrecognized,
      naicsFilter: { ...baseNaicsFilter!, unrecognizedCatalog: unrecognized },
    };
  }
  const classified = classifyObligationAmount({ degraded, resolved: true, total: summed });
  return {
    query,
    resolved: rec,
    years,
    ...classified,
    degraded,
    source: degraded ? null : 'usaspending_live',
    ueis_counted: ueis,
    source_note: note,
    lag_note: !degraded && liveLag.applies ? liveLag.note ?? null : null,
    ...(baseNaicsFilter ? { naicsFilter: baseNaicsFilter } : {}),
  };
}

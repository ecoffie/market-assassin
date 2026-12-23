/**
 * Expiring-contract (recompete) query — a focused query for the MCP tool
 * (`get_expiring_contracts`). Reads the indexed Supabase `recompete_opportunities`
 * table directly (cheap — NOT BigQuery), soonest-expiring first.
 *
 * Deliberately LEAN vs src/app/api/recompete/route.ts: no parallel page-reads,
 * no multiple-award-IDIQ vehicle rollup, no snapshot resilience. Just "the top-N
 * contracts expiring within a window that match NAICS/agency/state/value".
 */
import { federalToday, addMonthsIso } from '@/lib/dates/federal-day';
import { createClient } from '@supabase/supabase-js';
import { getNaics } from '@/lib/codes/lookup';
import { annotateRecompeteRow, type RecompeteRowAnnotations } from '@/lib/recompete/annotate';
import { dedupeRecompeteRows, recompeteNaturalKey } from '@/lib/recompete/dedupe-orders';
import { NOT_ONE_TIME_CONSTRUCTION_OR } from '@/lib/recompete/one-time-project';

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

const COLUMNS =
  'contract_id,piid,incumbent_name,incumbent_uei,awarding_agency,awarding_sub_agency,naics_code,naics_description,psc_code,description,total_obligation,potential_total_value,period_of_performance_start,period_of_performance_current_end,place_of_performance_state,place_of_performance_city,set_aside_type,set_aside_enriched,competition_type,number_of_offers,estimated_recompete_date,lead_time_months,recompete_likelihood,contract_type,last_synced_at,source_url,data_source';

/**
 * Extra rows fetched beyond `limit` so collapsing a duplicate award (dedupe-orders.ts) never
 * leaves a short page. Measured 2026-10-02: 21 visible duplicate pairs in the whole table, and a
 * pair always sorts adjacent (same end date + value), so 25 spare rows is ample.
 */
const DEDUPE_HEADROOM = 25;

/**
 * Digits-only NAICS codes, deduped, order preserved. Accepts a comma/space-separated
 * string ("236220, 541512") or an array. Anything non-numeric is dropped — these
 * values are interpolated into a PostgREST `.or()` expression, so they MUST be
 * sanitized here.
 */
export function parseNaicsCodes(input?: string | string[] | null): string[] {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(/[,\s]+/);
  const out: string[] = [];
  for (const r of raw) {
    const code = String(r ?? '').trim();
    if (/^\d{2,6}$/.test(code) && !out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * PostgREST `.or()` expression OR-ing several NAICS codes, preserving the single-code
 * rule: <6 chars = PREFIX match (`236` → `236%`), 6 digits = exact.
 * Callers must pass codes through `parseNaicsCodes` first.
 */
export function naicsOrExpression(codes: string[]): string {
  return codes
    .map((c) => (c.length < 6 ? `naics_code.like.${c}%` : `naics_code.eq.${c}`))
    .join(',');
}

export interface ExpiringContractsInput {
  /** NAICS code; ≤5 chars = prefix, 6 = exact. */
  naics?: string;
  /**
   * Multiple NAICS codes, OR'd together — same prefix/exact rule per code. A user
   * profile carries 3-5 codes; `naics` alone could only ever express the first one.
   * When present this takes precedence over `naics`; when absent `naics` behaves
   * exactly as before (backward compatible).
   */
  naicsCodes?: string[];
  /** Agency name, case-insensitive partial. */
  agency?: string;
  /** 2-letter place-of-performance state. */
  state?: string;
  /** Clock override for deterministic tests; defaults to now. */
  now?: Date;
  /**
   * Several 2-letter place-of-performance states, OR'd (`IN (...)`). When present this takes
   * precedence over `state`; callers must pass validated 2-letter codes (the MCP tool normalizes
   * names like "Tennessee" first). Absent → `state` behaves exactly as before.
   */
  states?: string[];
  /** Expiration window in months (default 18). */
  monthsWindow?: number;
  /**
   * Inclusive lower bound in months from today. Used so a 6–18 "lead" fetch
   * does not spend its 200-row cap on contracts that expire this week.
   * Omit to keep the historical "today → monthsWindow" window.
   */
  minMonthsWindow?: number;
  /**
   * End the window BEFORE today+monthsWindow (exclusive upper bound). The near-term count uses it so the
   * split with a list starting at minMonthsWindow is exact: list end >= today+3mo, count end < today+3mo.
   * The exact-3-month day is listed (alerts list lead >= 3 months), never counted near-term (#3045 item 4).
   */
  upperExclusive?: boolean;
  /** Obligation floor (dollars). */
  minValue?: number;
  /** Obligation ceiling (dollars). */
  maxValue?: number;
  likelihood?: 'high' | 'medium' | 'low';
  /**
   * Set-aside codes the caller is eligible for (from the Vault, via
   * eligibleSetAsides()). When present, results are narrowed to contracts
   * competed under one of these — plus every contract whose set-aside is
   * UNKNOWN.
   *
   * ⚠️ THE NULLs MUST BE KEPT. set_aside_type is only known for the 35% of rows
   * matched in the BQ awards backfill; NULL means "we don't know", never
   * "unrestricted". Excluding unknowns would drop ~65% of the board and quietly
   * shrink a user's pipeline while looking like a precise filter — the exact
   * failure this feature exists to prevent.
   */
  eligibleSetAsides?: string[];
  limit?: number;
  /**
   * 0-based index of the first matched record to return (paging). Pages are stable: rows are
   * ordered with `contract_id` as the tie-break, so a page never repeats or skips a row that
   * shares an end date with its neighbour. Anchored rows (anchorPiidPrefixes) join page 1 only.
   */
  offset?: number;
  /**
   * Sort order. Default 'expiry' (soonest-first) — the panel + MCP rely on this. Pass
   * 'value' to get the BIGGEST across the whole window instead (so a caller showing a
   * teaser can span the window rather than only see the imminent ones).
   */
  orderBy?: 'expiry' | 'value';
  /**
   * Search depth (Agent 4 / Eric, 2026-11-29 "fix the hard stuff"): rank the WHOLE filtered set, not the first `limit`
   * rows by end date. When set, every matching row's stored signals (id, set-aside, value, end date, stored offers)
   * are read in pages, `rank` orders them, and the top `top` rows are fetched in full and merged into `contracts`
   * (deduped). The result's `pool` says how many were ranked and which ids lead.
   */
  competitionPool?: { rank: (rows: PoolRow[]) => string[]; top: number; maxRows?: number };
  /**
   * ── NS-2: ANCHOR the result set to a company's own contract vehicles ──────────────────
   * PIID prefixes (typically 6-char DoDAACs) whose contracts must be REACHABLE regardless
   * of where they rank in the broader market.
   *
   * WHY (measured 2026-08-25): the chain asked for NAICS 236220 recompetes over 18 months
   * for NORTH STAR GOVERNMENT SERVICES. **6,864 contracts qualified; the tool returns 50,
   * ordered by soonest expiry.** North Star's OWN SABER task order `FA461025F0190` ranks
   * ~568 of 6,864 and was cut. So was the vehicle it sits on. The 50th row expired the
   * NEXT DAY — the window is so crowded the cut lands one day out.
   *
   * Nothing about the COMPANY entered retrieval, so its own vehicle could not surface, and
   * the decision layer never had the chance to reason about it. Same class as DEFECT-9B:
   * rank globally, then hope the relevant row survives the limit.
   *
   * Anchoring runs a SECOND scoped query and merges — it never widens the market filters,
   * so an anchored row still had to satisfy NAICS, window and eligibility on its own.
   */
  anchorPiidPrefixes?: string[];
}

export interface ExpiringContract {
  contract_id: string;
  piid: string | null;
  incumbent_name: string | null;
  incumbent_uei: string | null;
  awarding_agency: string | null;
  awarding_sub_agency: string | null;
  naics_code: string | null;
  naics_description: string | null;
  psc_code: string | null;
  description: string | null;
  total_obligation: number | null;
  potential_total_value: number | null;
  period_of_performance_start: string | null;
  period_of_performance_current_end: string | null;
  place_of_performance_state: string | null;
  place_of_performance_city: string | null;
  set_aside_type: string | null;
  set_aside_enriched?: string | null; // backfilled from BQ awards.set_aside via PIID (2026-07-29); coalesced into set_aside_type below
  competition_type: string | null;
  number_of_offers: number | null;
  estimated_recompete_date: string | null;
  lead_time_months: number | null;
  recompete_likelihood: string | null;
  /** When the sync last refreshed this row — picks the canonical row among duplicate ids. */
  last_synced_at?: string | null;
  /** FPDS award type as stored ("DELIVERY ORDER", "DEFINITIVE CONTRACT", …). */
  contract_type?: string | null;
  // ── IMI corrections (annotate.ts) — present on every row this query returns ──
  capture_start_date?: string | null;
  capture_start_basis?: RecompeteRowAnnotations['capture_start_basis'];
  capture_start_passed?: boolean | null;
  award_kind?: RecompeteRowAnnotations['award_kind'];
  parent_vehicle_piid?: string | null;
  parent_vehicle_id?: string | null;
  place_of_performance_source_note?: RecompeteRowAnnotations['place_of_performance_source_note'];
  ceiling_basis?: RecompeteRowAnnotations['ceiling_basis'];
}

export interface ExpiringContractsResult {
  contracts: ExpiringContract[];
  /**
   * Matched awards: the exact DB row `count` MINUS the duplicate-id rows collapsed inside the
   * fetched window. Exact when the window held the whole matched set; otherwise an UPPER bound
   * that can over-state by at most the few duplicate pairs outside the window (21 table-wide,
   * measured 2026-10-02) — never below the true distinct count.
   */
  total: number;
  /** Exact DB ROW count from `{ count: 'exact' }` (duplicate ids included). Null = unknown, never 0. */
  count: number | null;
  /** Rows folded into a canonical sibling because they were the same award under another id. */
  duplicates_collapsed: number;
  degraded: boolean;
  /**
   * The period-of-performance-end window the query actually applied: `after` is exclusive,
   * `through` inclusive, both YYYY-MM-DD; `as_of` is the date "today" was evaluated.
   */
  window?: { after: string; through: string; as_of: string; months: number };
  /** Search depth: rows ranked on stored signals (the whole filtered set unless truncated) and the ids that lead. */
  pool?: { ranked: number; top_ids: string[]; truncated: boolean; degraded: boolean };
  /**
   * Rows this call took from the requested page (offset..offset+limit) before the competition pool and anchored rows
   * joined. Paging advances by this, never by `contracts.length`, so pooled rows never shift the next offset.
   */
  page_returned?: number;
  /**
   * RAW rows this page consumed from `offset` (>= page_returned when twins were collapsed). The next
   * page starts at offset + page_consumed; `total` is a raw count, so has_more compares in raw units.
   */
  page_consumed?: number;
}

/** The stored signals a full-set ranking reads per row (cheap columns only). */
export interface PoolRow {
  contract_id: string;
  set_aside_type: string | null;
  period_of_performance_current_end: string | null;
  total_obligation: number | null;
  potential_total_value: number | null;
  number_of_offers: number | null;
  competition_type: string | null;
}
const POOL_COLUMNS = 'contract_id,set_aside_type,set_aside_enriched,period_of_performance_current_end,total_obligation,potential_total_value,number_of_offers,competition_type';
/** PostgREST returns at most 1,000 rows per response; a full page is read again from its end. */
export const POOL_PAGE = 1000;
/** Upper bound on rows ranked in one call (pages × 1,000); past it the pool says it was truncated. */
export const POOL_MAX_ROWS_DEFAULT = 10000;

export async function queryExpiringContracts(input: ExpiringContractsInput): Promise<ExpiringContractsResult> {
  // Local recompete_opportunities table (not an external API), so a larger
  // default costs nothing. Every real caller passes an explicit limit; this
  // default only applies when omitted (the MCP get_expiring_contracts tool).
  const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 200);
  const offset = Math.max(Math.floor(Number(input.offset) || 0), 0);
  const fetchFrom = Math.max(0, offset - DEDUPE_HEADROOM);
  const months = Math.min(Math.max(Number(input.monthsWindow) || 18, 1), 60);
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  // One date basis (federal business day, US Eastern) for the window, the status overlay and
  // award status; see src/lib/dates/federal-day.ts.
  const today = input.now ?? new Date();
  const todayStr = federalToday(today);
  const maxStr = addMonthsIso(todayStr, months);
  const minMonthsIn = Number(input.minMonthsWindow);
  let afterStr = todayStr;
  if (Number.isFinite(minMonthsIn) && minMonthsIn > 0) {
    afterStr = addMonthsIso(todayStr, Math.min(minMonthsIn, months));
  }
  const appliedWindow = { after: afterStr, through: maxStr, as_of: todayStr, months };

  type Shape = { columns: string; count: boolean; ids?: string[]; page?: number };
  const build = (withQuality: boolean, shape: Shape = { columns: COLUMNS, count: true }) => {
    let q = supabase
      .from('recompete_opportunities')
      .select(shape.columns, shape.count ? { count: 'exact' } : undefined);
    q = input.upperExclusive ? q.lt('period_of_performance_current_end', maxStr) : q.lte('period_of_performance_current_end', maxStr);
    if (shape.ids) q = q.in('contract_id', shape.ids);
    // The lower bound uses the SAME date math as the reported window (afterStr, addMonthsIso) and as the upper bound.
    // JS setMonth overflowed (Jan 31 + 3 months = May 1) while addMonthsIso clamps (Apr 30), so a list starting
    // "3 months out" and a count "within 3 months" left a day that was neither listed nor counted.
    // With a positive minimum the lower bound is INCLUSIVE: a contract ending exactly minMonthsWindow out is listed
    // (alerts' comingBackWindow lists lead >= 3 months), and the near-term count (upperExclusive) leaves it out (#3045).
    // Without one, contracts ending today stay out, as always.
    q = afterStr !== todayStr ? q.gte('period_of_performance_current_end', afterStr) : q.gt('period_of_performance_current_end', afterStr);
    if (withQuality) q = q.is('quality_flag', null);

    // NAICS: a sanitized `naicsCodes` list wins (OR across codes); otherwise the
    // legacy single `naics` string is applied byte-for-byte as it always was.
    const codes = parseNaicsCodes(input.naicsCodes);
    const naics = (input.naics || '').trim();
    if (codes.length > 1) {
      q = q.or(naicsOrExpression(codes));
    } else if (codes.length === 1) {
      const c = codes[0];
      q = c.length < 6 ? q.like('naics_code', `${c}%`) : q.eq('naics_code', c);
    } else if (naics) {
      q = naics.length < 6 ? q.like('naics_code', `${naics}%`) : q.eq('naics_code', naics);
    }
    // MINDY-008 (Eric/QA 2026-07-30): the filter matched ONLY the top-tier department, so
    // agency="FEMA" returned 0 even though 9 FEMA rows sit under awarding_sub_agency while
    // awarding_agency="Homeland Security". Match EITHER column, and expand a small set of
    // common acronyms to their full sub-agency name so "FEMA"/"CBP"/"TSA" resolve. PostgREST
    // .or() needs the value inline — `agency` is user text, so escape commas/parens that would
    // break the .or() grammar (NAICS elsewhere is digit-sanitized; agency is free text).
    const agency = (input.agency || '').trim();
    if (agency) {
      const AGENCY_ACRONYMS: Record<string, string> = {
        FEMA: 'Federal Emergency Management', CBP: 'Customs and Border Protection',
        TSA: 'Transportation Security Administration', ICE: 'Immigration and Customs Enforcement',
        USCIS: 'Citizenship and Immigration Services', CISA: 'Cybersecurity and Infrastructure Security',
        USACE: 'Army Corps of Engineers', NAVSUP: 'Naval Supply', DLA: 'Defense Logistics Agency',
      };
      const expanded = AGENCY_ACRONYMS[agency.toUpperCase()];
      const terms = expanded ? [agency, expanded] : [agency];
      // Build an OR across both columns for each term. Escape PostgREST .or() metachars.
      const esc = (s: string) => s.replace(/([,()])/g, '');
      const clauses = terms.flatMap((t) => {
        const v = esc(t);
        return [`awarding_agency.ilike.%${v}%`, `awarding_sub_agency.ilike.%${v}%`];
      });
      q = q.or(clauses.join(','));
    }
    const stateCodes = (input.states || [])
      .map((x) => String(x || '').trim().toUpperCase())
      .filter((x) => /^[A-Z]{2}$/.test(x));
    if (stateCodes.length > 1) {
      q = q.in('place_of_performance_state', stateCodes);
    } else if (stateCodes.length === 1) {
      q = q.eq('place_of_performance_state', stateCodes[0]);
    } else {
      const state = (input.state || '').trim().toUpperCase();
      if (state) q = q.eq('place_of_performance_state', state);
    }
    if (Number.isFinite(input.minValue)) q = q.gte('total_obligation', Number(input.minValue));
    if (Number.isFinite(input.maxValue)) q = q.lte('total_obligation', Number(input.maxValue));
    if (input.likelihood && ['high', 'medium', 'low'].includes(input.likelihood)) {
      q = q.eq('recompete_likelihood', input.likelihood);
      // The stored likelihood ignores contract type; one-time construction displays as not_recurring
      // (annotate.ts), so it must not be paged in under a likelihood filter either.
      q = q.or(NOT_ONE_TIME_CONSTRUCTION_OR);
    }
    // Eligibility narrowing. Matches on set_aside_enriched (the column the
    // backfill actually populated — set_aside_type is a coalesced VIEW of it in
    // toRow() below, so filtering on set_aside_type here would match nothing).
    // `.is.null` is deliberately part of the OR: unknown ≠ ineligible.
    const elig = (input.eligibleSetAsides || []).map((s) => s.trim()).filter(Boolean);
    if (elig.length) {
      const inList = elig.map((s) => `"${s.replace(/"/g, '')}"`).join(',');
      q = q.or(`set_aside_enriched.in.(${inList}),set_aside_enriched.is.null`);
    }
    // Pool pages: a stable order (contract_id) so consecutive ranges never skip or repeat a row.
    if (shape.page !== undefined) return q.order('contract_id', { ascending: true }).range(shape.page * POOL_PAGE, shape.page * POOL_PAGE + POOL_PAGE - 1);
    if (shape.ids) return q.limit(shape.ids.length + DEDUPE_HEADROOM);
    const ordered = (input.orderBy === 'value'
      ? q.order('total_obligation', { ascending: false, nullsFirst: false })
      : q.order('period_of_performance_current_end', { ascending: true }))
      // Tie-break only: rows sharing an end date (or value) otherwise come back in any order, so
      // page 2 could repeat or skip page 1's boundary rows.
      .order('contract_id', { ascending: true });
    // Look back DEDUPE_HEADROOM raw rows: a twin whose sibling sat on an earlier page is dropped here
    // (see the page cut below), so a pair split across a page boundary is shown once.
    return ordered.range(fetchFrom, offset + limit + DEDUPE_HEADROOM - 1);
  };

  let withQuality = true;
  let res = await build(true);
  // Self-heal: pre-20260619 environments have no quality_flag column → retry without it.
  if (res.error && /quality_flag/.test(res.error.message)) {
    withQuality = false;
    res = await build(false);
  }
  if (res.error) {
    console.error('[recompete:query] supabase error:', res.error.message);
    return { contracts: [], total: 0, count: null, duplicates_collapsed: 0, degraded: true, window: appliedWindow };
  }

  // Same award under two contract_ids (a re-parented order / a legacy April id) → ONE row, chosen
  // by freshest sync. Collapse BEFORE the limit cut so a duplicate never spends a slot, then trim
  // the headroom back off. See dedupe-orders.ts for the measured root cause.
  // PAGING IN RAW UNITS (Reviewer B, #2245): .range() indexes RAW rows, so a page is the award groups
  // whose FIRST raw occurrence lies in [offset, offset + consumed). A group first seen in the look-back
  // (before offset) was shown on an earlier page and is dropped; the next page starts after the raw
  // row of the last group kept, so collapsed twins never shift the next offset onto shown rows.
  const fetched = (res.data || []) as unknown as ExpiringContract[];
  const primary = dedupeRecompeteRows(fetched);
  const firstIdx: number[] = [];
  {
    const seenKeys = new Set<string>();
    fetched.forEach((r, i) => {
      const k = recompeteNaturalKey(r);
      if (k === null) { firstIdx.push(i); return; }
      if (!seenKeys.has(k)) { seenKeys.add(k); firstIdx.push(i); }
    });
  }
  const lookback = offset - fetchFrom;
  const pageRows: ExpiringContract[] = [];
  let lastIdx = -1;
  for (let j = 0; j < primary.rows.length && pageRows.length < limit; j++) {
    if (firstIdx[j] < lookback) continue;
    pageRows.push(primary.rows[j]);
    lastIdx = firstIdx[j];
  }
  // Raw rows consumed from `offset`: through the last kept group, or the whole fetch when the page ran short.
  const pageConsumed = pageRows.length < limit
    ? Math.max(0, fetched.length - lookback)
    : lastIdx - lookback + 1;
  let rawContracts = pageRows;

  // ── Search depth: rank the whole filtered set on stored signals, then fetch the top rows in full ──
  let pool: ExpiringContractsResult['pool'];
  const pageReturned = rawContracts.length;
  // Pooled rows join page 1 only (like anchored rows): on every later page they would repeat.
  if (input.competitionPool && offset === 0) {
    const maxRows = Math.max(POOL_PAGE, input.competitionPool.maxRows ?? POOL_MAX_ROWS_DEFAULT);
    const rows: PoolRow[] = [];
    let failed = false, truncated = false;
    for (let page = 0; ; page++) {
      if (rows.length >= maxRows) break;
      const pr = await build(withQuality, { columns: POOL_COLUMNS, count: false, page });
      if (pr.error) { console.error('[recompete:query] pool page failed:', pr.error.message); failed = true; break; }
      const data = (pr.data || []) as unknown as Array<PoolRow & { set_aside_enriched?: string | null }>;
      for (const r of data) rows.push({ ...r, set_aside_type: r.set_aside_enriched ?? r.set_aside_type ?? null });
      if (data.length < POOL_PAGE) break;
    }
    if (failed) {
      pool = { ranked: 0, top_ids: [], truncated: false, degraded: true };
    } else {
      const ranked = input.competitionPool.rank(rows);
      const topIds = ranked.slice(0, Math.max(0, input.competitionPool.top));
      const have = new Set(rawContracts.map((c) => c.contract_id));
      const missing = topIds.filter((id) => !have.has(id));
      let fetchFailed = false;
      for (let i = 0; i < missing.length; i += 100) {
        const fr = await build(withQuality, { columns: COLUMNS, count: false, ids: missing.slice(i, i + 100) });
        if (fr.error) { console.error('[recompete:query] pool row fetch failed:', fr.error.message); fetchFailed = true; break; }
        rawContracts.push(...((fr.data || []) as unknown as ExpiringContract[]));
      }
      // Truncated only when the exact count of matching rows (the list query's) exceeds what was read.
      truncated = res.count != null ? rows.length < res.count : rows.length >= maxRows;
      pool = { ranked: new Set(rows.map((r) => r.contract_id)).size, top_ids: topIds, truncated, degraded: fetchFailed };
    }
  }

  // ── NS-2: pull the company's OWN vehicles into reach ──────────────────────────────────
  // A second query under the SAME market filters, scoped to the anchor prefixes, merged
  // ahead of the general results. This changes what is RETRIEVABLE, never what is
  // ELIGIBLE — an anchored row satisfied NAICS, window and set-aside on its own.
  const anchors = (input.anchorPiidPrefixes || [])
    .map((p) => String(p || '').trim().toUpperCase())
    .filter((p) => /^[A-Z0-9]{4,10}$/.test(p));
  if (anchors.length && offset === 0) {
    const seen = new Set(rawContracts.map((c) => c.contract_id));
    for (const prefix of anchors.slice(0, 5)) {
      const scoped = await (async () => {
        let aq = supabase
          .from('recompete_opportunities')
          .select(COLUMNS)
          .gt('period_of_performance_current_end', todayStr)
          .lte('period_of_performance_current_end', maxStr)
          .like('piid', `${prefix}%`);
        const codes = parseNaicsCodes(input.naicsCodes);
        // Mirror the primary query's NAICS narrowing exactly — anchoring must not widen
        // eligibility, only reachability.
        const single = codes.length === 1 ? codes[0] : (input.naics || '').trim();
        if (single) {
          aq = single.length < 6 ? aq.like('naics_code', `${single}%`) : aq.eq('naics_code', single);
        }
        return aq.order('period_of_performance_current_end', { ascending: true }).limit(25);
      })();
      if (scoped.error) {
        // An anchor lookup that FAILS must not silently drop the company's own vehicle —
        // report degradation rather than returning a quietly thinner board.
        console.error('[recompete:query] anchor lookup failed:', scoped.error.message);
        continue;
      }
      for (const row of (scoped.data || []) as unknown as ExpiringContract[]) {
        if (!seen.has(row.contract_id)) { seen.add(row.contract_id); rawContracts.unshift(row); }
      }
    }
  }

  // Timing, lineage and place of performance all come from annotateRecompeteRow (annotate.ts)
  // so every surface reading this table shows the same corrected row:
  //   - PoP end − 12mo is a SUGGESTED capture start (`capture_start_date` + basis), never a
  //     recompete date; estimated_recompete_date is NULL (the trigger column is overridden).
  //   - an order under a vehicle is labelled one and carries no standalone recompete date.
  //   - place_of_performance_state is exposed exactly as USASpending reports it.
  // Anchored rows can be the stale twin of a general row — collapse again over the merged set.
  const merged = dedupeRecompeteRows(rawContracts);
  rawContracts = merged.rows;
  const collapsed = primary.collapsed + merged.collapsed;

  const now = input.now ?? new Date();
  const contracts = rawContracts.map((c) => {
    // set_aside_type is NULL on every recompete row (the sync omits it); the backfill (2026-07-29)
    // recovered it into set_aside_enriched from BQ awards.set_aside. Coalesce so every downstream
    // consumer (map, drawer, MCP) sees the real value. Enriched wins; both null → stays null ("unknown",
    // never a guessed value). 'Full & Open' is a real recorded outcome, kept as-is.
    const set_aside_type = c.set_aside_enriched ?? c.set_aside_type;
    // MINDY-007 (Eric/QA 2026-07-30) — naics_description is NULL on every row because
    // USASpending's spending_by_award endpoint returns "NAICS Description" NULL even
    // when requested (like set-aside; verified live). It's DERIVABLE for free from the
    // naics_code we DO store, via the authoritative NAICS name map — so coalesce it
    // here (query time reaches the MCP tool + every consumer, no backfill). psc_code /
    // description are NOT derivable from what we store (they live on the per-award
    // detail endpoint) and stay null — an honest miss, never a guess.
    const naics_description = c.naics_description ?? (c.naics_code ? getNaics(c.naics_code)?.title ?? null : null);
    return annotateRecompeteRow({ ...c, set_aside_type, naics_description }, now);
  });
  const total = res.count != null ? Math.max(res.count - primary.collapsed, contracts.length) : contracts.length;
  return { contracts, total, count: res.count ?? null, duplicates_collapsed: collapsed, degraded: false, window: appliedWindow, ...(pool ? { pool } : {}), page_returned: pageReturned, page_consumed: pageConsumed };
}

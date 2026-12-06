/**
 * Competition Health — the buyer-side mirror of the Market Intelligence dashboard.
 *
 * A procurement director's scorecard: is my market competitive and healthy? Grounded ENTIRELY in
 * data we already have (sam_opportunities + recompete_opportunities), scoped to
 * one agency/department. Every metric is real or honestly flagged — NEVER a fabricated number.
 * (PRD: docs/strategy/PRD-buyer-competition-health.md.)
 *
 * ⚠️ HONESTY (Bug Prevention Rule #11): every count binds { count/data, error } and surfaces it. A
 * metric we cannot ground today is returned as `null` + listed in `notYetMeasurable`, never a fake 0.
 *
 * ⚠️ CLIENT: pass the PRIMARY client (getWriteClient()). Several metrics use `{count:'exact',head:true}`,
 * and the read replica returns a NULL count for head:true (memory read_replica_live) — which would
 * blank real metrics. The counts are cheap + must be accurate → primary.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { computeCompetitionDepth, resolveAgencyIdentity, type CompetitionDepth } from './competition-depth';

// Set-aside code → readable label + whether it counts as a small-business set-aside.
// SAM `set_aside_code` values seen live: SDVOSBC, SDVOSBS, SBA, WOSB, VSA, NONE, HZC, 8A, EDWOSB, ...
// "NONE"/"" = full & open (NOT a set-aside). Anything else = a small-biz-favoring set-aside.
const SETASIDE_LABEL: Record<string, string> = {
  SDVOSBC: 'SDVOSB', SDVOSBS: 'SDVOSB', VSA: 'VOSB', VSS: 'VOSB',
  SBA: 'Small Business', SBP: 'Small Business (partial)',
  '8A': '8(a)', '8AN': '8(a)', WOSB: 'WOSB', EDWOSB: 'EDWOSB',
  HZC: 'HUBZone', HZS: 'HUBZone',
};
const isSetAside = (code: string | null | undefined) => {
  const c = (code || '').trim().toUpperCase();
  return c !== '' && c !== 'NONE';
};
const saLabel = (code: string) => SETASIDE_LABEL[code.trim().toUpperCase()] || code.trim();

export interface CompetitionHealth {
  agency: string;
  windowDays: number;
  grounded: boolean;
  // ✅ groundable now
  /**
   * Which kind of agency key this is. Participation and winner counts are computed from SAM records
   * keyed by `sam_opportunities.department`, so they are only MEASURABLE for a department key.
   *   department   — a department name present in Mindy's SAM record
   *   subagency    — a known sub-agency (e.g. Navy) stored under sub_tier, not department → unavailable
   *   unsupported  — not a department in the record and not a known sub-agency → unsupported
   * An unavailable/unsupported measure is null + reason, never a measured zero.
   */
  scope: { status: 'department' | 'subagency' | 'unsupported'; reason: string | null };
  smallBizParticipation: {
    /** null = the set-aside count failed (unknown). It used to read 0, so the page printed "0 of N … carry a set-aside". */
    activeOpps: number; withSetAside: number | null; pct: number | null;
    status: 'measured' | 'unavailable' | 'unsupported'; reason: string | null;
  };
  /**
   * The three agency identities this page uses, side by side, so a mismatch is visible instead of hidden:
   *   samDepartment  the key the open-notice and winner cards count on (sam_opportunities.department); null out of scope
   *   awardRecord    the USASpending agency the award-record card counts on (exact match); null when unresolved
   *   depthAgency    the USASpending toptier the depth card actually sampled; null when unresolved
   */
  identities: { samDepartment: string | null; awardRecord: { name: string; tier: 'toptier' | 'subtier' } | null; depthAgency: string | null };
  setAsideMix: { label: string; count: number }[];          // from ACTIVE open notices — SAMPLED (see openNoticeSample)
  /** The open-notice mix + NAICS coverage come from a bounded row pull (PostgREST caps at 1,000).
   *  Disclosed so the card never presents a sample as the population. Population fix = follow-up. */
  openNoticeSample: { rows: number; of: number; complete: boolean };
  awardedSetAsideMix: { label: string; count: number }[];    // from the recompete/award record (set_aside_enriched) — exact head-counts
  awardedSetAside: {
    identity: { name: string; tier: 'toptier' | 'subtier' } | null; // canonical USASpending agency matched EXACTLY
    total: number | null;                                           // enriched rows for that agency (null = unknown)
    note: string | null;                                            // why the mix is empty/unknown, when it is
    /**
     * What this card counts, so it is never read as the same scope as the SAM cards beside it: SERVED recompete rows
     * only (quality_flag IS NULL, the rows Mindy shows), every record on file (NOT the windowDays window), keyed by the
     * USASpending awarding agency (not the SAM department key the open-notice and winner cards use).
     */
    basis: { corpus: 'recompete_opportunities'; servedOnly: true; window: 'all_records_on_file'; keyedBy: 'usaspending_awarding_agency' };
  };
  marketCoverage: {
    /** Distinct NAICS in the open-notice SAMPLE: a lower bound unless openNoticeSample.complete. */
    distinctNaics: number;
    distinctNaicsComplete: boolean;
    topNaics: { naics: string; opps: number }[];   // ranked from the sample (shape only)
    /**
     * Share of ALL active notices in the sample's top-3 NAICS, from EXACT head-counts over the population
     * (numerator and denominator are both population counts). The codes are ranked from the sample, so the share is a
     * lower bound on the true top-3 share. null = fewer than 3 codes, or a count failed (unknown, never 0).
     */
    top3: { codes: string[]; count: number; of: number; pct: number } | null;
  };
  /**
   * SUPPLIER-BASE BREADTH (the OBS-008 input; "supplier churn" was the earlier internal name for the
   * same input). An implemented signal, NOT a published Observatory standard. Population-level via
   * the competition_health_winners RPC — never a capped row pull (the defect that displayed 712
   * distinct DoD winners against an actual 4,763). Every field is null when the aggregate is
   * unavailable: unknown, never zero.
   */
  winners: {
    /**
     * measured     — a valid department with award notices in the window, ≥1 winner identity
     * zero         — a valid department WITH award notices in the window but zero qualifying winner
     *                identities (no notice carried an awardee name). The only state that shows "0".
     * unavailable  — sub-agency scope, no award notices in the window, or the aggregate failed
     * unsupported  — the agency key is not a department in Mindy's SAM record
     */
    status: 'measured' | 'zero' | 'unavailable' | 'unsupported';
    reason: string | null;
    /** Award notices posted in-window for this department, with or without an awardee (exact). */
    awardNoticesInWindow: number | null;
    window: { since: string; until: string; days: number; basis: string };
    awardsWithAwardee: number | null;       // award notices posted in-window carrying an awardee
    distinctWinners: number | null;         // distinct exact awardee names in-window
    awardsWithAmount: number | null;        // notices carrying a positive amount (the $ denominator)
    topWinners: { name: string; total: number; awards: number }[]; // by $ won
    firstTimeVendors: number | null;        // winners with no award notice at this agency before the window
    firstTime: {
      lookbackStart: string | null;         // earliest award notice in the record for this agency
      lookbackDays: number | null;          // history available BEFORE the window
      historySufficient: boolean;           // lookbackDays >= MIN_FIRST_TIME_LOOKBACK_DAYS
      definition: string;
    };
    concentrationPct: number | null;        // % of $ captured by the top 3 winners
    /** Why concentrationPct is null when the inputs exist (e.g. a placeholder awardee sits inside the RPC's totals). */
    concentrationNote: string | null;
    /**
     * The dollars behind concentrationPct and topWinners: the amount REPORTED ON THE SAM AWARD NOTICE, unaudited. For an
     * IDV or multiple-award vehicle that is often the ceiling, not obligations, so the share can overstate a firm's
     * real take. An obligations-based measure (USASpending) is a separate, unbuilt follow-up.
     */
    amountBasis: 'award_notice_reported_amount';
    complete: boolean;                      // true only when computed over the whole window population
    error: string | null;
  };
  // ✅ NEW (competition depth via the per-award detail endpoint) — avg bidders + single-bid rate.
  competitionDepth: CompetitionDepth;
  // 🟡 needs new data — returned null + disclosed, never faked
  supplierReach: null;      // needs the map emitters to tag agency on card events
  notYetMeasurable: { metric: string; needs: string }[];
  error: string | null;
}

/**
 * "First-time winner" needs history BEFORE the window to mean anything. The sam_opportunities
 * corpus begins 2026-03-15, so a 90-day window in Oct 2026 has ~4 months of prior record: most
 * "first-time" winners are simply firms the record had not yet seen. Below a year of lookback the
 * count is still computed and shown, but labeled insufficient and never used to claim "broadening".
 */
export const MIN_FIRST_TIME_LOOKBACK_DAYS = 365;

/** The OBS-002 enriched set-aside categories (measured 2026-10-06: these 10 cover every row). */
export const AWARDED_SETASIDE_LABELS = ['Full & Open', 'SB-Total', '8(a)', 'SDVOSB', 'WOSB', 'Indian-SB', 'HUBZone', 'SB-Partial', 'VOSB', 'EDWOSB'];

const AWARDED_BASIS: CompetitionHealth['awardedSetAside']['basis'] = {
  corpus: 'recompete_opportunities', servedOnly: true, window: 'all_records_on_file', keyedBy: 'usaspending_awarding_agency',
};

const FIRST_TIME_DEFINITION =
  'A winner in the window with no award notice at this agency posted before the window starts, within the history Mindy holds.';

function emptyWinners(
  windowDays: number,
  nowMs: number,
  error: string | null = null,
  status: CompetitionHealth['winners']['status'] = 'unavailable',
  reason: string | null = null,
): CompetitionHealth['winners'] {
  return {
    status, reason: reason ?? error, awardNoticesInWindow: null,
    window: {
      since: new Date(nowMs - windowDays * 86400_000).toISOString(),
      until: new Date(nowMs).toISOString(),
      days: windowDays,
      basis: 'award-notice posting date',
    },
    awardsWithAwardee: null, distinctWinners: null, awardsWithAmount: null, topWinners: [],
    firstTimeVendors: null,
    firstTime: { lookbackStart: null, lookbackDays: null, historySufficient: false, definition: FIRST_TIME_DEFINITION },
    concentrationPct: null, concentrationNote: null, amountBasis: 'award_notice_reported_amount', complete: false, error,
  };
}

/**
 * Awardee names that are not a firm ("See List", "Various", "Multiple Awardees", "TBD", …). JOB 48 measured "See List"
 * counted as a $9B WINNER. The SQL twin lives in 20261130_competition_health_winners_placeholders.sql (a test pins the
 * two lists equal). Until that migration is applied, they are dropped from topWinners here; the RPC's distinct and
 * dollar totals still include them.
 */
export const PLACEHOLDER_AWARDEE_RE = /^(see (list|attached|attachment|below|award list|awards list)|various( awardees| vendors)?|multiple( awardees| vendors| awards)?|tbd|n\/?a|none|unknown|to be determined)$/;
export function isPlaceholderAwardee(name: string): boolean {
  return PLACEHOLDER_AWARDEE_RE.test(name.trim().replace(/[.:]+$/, '').toLowerCase());
}

/** A numeric aggregate field: null/undefined/non-numeric stays null (unknown), never 0. */
export function numOrNull(v: number | string | null | undefined): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

interface WinnersRow {
  awards: number | string; distinct_winners: number | string; awards_with_amount: number | string;
  total_dollars: number | string; top3_dollars: number | string; first_time_winners: number | string;
  lookback_start: string | null; top_winners: { name: string; total: number | string; awards: number | string }[] | null;
}

export async function computeCompetitionHealth(
  supabase: SupabaseClient,
  agency: string,
  windowDays = 90,
  nowMs: number = Date.now(),
): Promise<CompetitionHealth> {
  const AG = agency.trim();

  const base: CompetitionHealth = {
    agency: AG, windowDays, grounded: false,
    scope: { status: 'department', reason: null },
    smallBizParticipation: { activeOpps: 0, withSetAside: null, pct: null, status: 'measured', reason: null },
    identities: { samDepartment: null, awardRecord: null, depthAgency: null },
    setAsideMix: [], awardedSetAsideMix: [],
    openNoticeSample: { rows: 0, of: 0, complete: false },
    awardedSetAside: { identity: null, total: null, note: 'not computed', basis: AWARDED_BASIS },
    marketCoverage: { distinctNaics: 0, distinctNaicsComplete: false, topNaics: [], top3: null },
    winners: emptyWinners(windowDays, nowMs),
    competitionDepth: { agency: AG, scope: { naics: null, state: null }, resolvedAgency: null, grounded: false, sampled: 0, sampledWithData: 0, avgBidders: null, medianBidders: null, singleBidCount: 0, singleBidPct: null, singleBidSampleInterval: null, intervalScope: '', sampleOrder: '', strength: 'insufficient' as const, singleBidMoe: null, singleBidPlain: null, detailFailed: 0, ordersContext: null, note: 'not computed' },
    supplierReach: null,
    notYetMeasurable: [
      { metric: 'Supplier reach / opportunity visibility', needs: 'the map card-view events (user_engagement) do not yet carry the listing\'s agency — the emitters must tag agency on impression/click so we can count distinct contractors who viewed THIS buyer\'s listings' },
    ],
    error: null,
  };

  // ── 0) SCOPE — is this a department key the SAM-based measures can actually be computed for? ──
  //    A sub-agency (Navy) lives in sub_tier, and an unknown name matches no department; for both,
  //    the department-keyed counts below would return 0 — a FALSE zero. Decide the scope first.
  const ident = resolveAgencyIdentity(AG);
  // Existence check (one row), not a count: we only need to know whether the key exists at all.
  const { data: deptRows, error: deptErr } = await supabase
    .from('sam_opportunities').select('department').eq('department', AG).limit(1);
  if (deptErr || !deptRows) {
    return { ...base, error: `competition-health scope check failed: ${deptErr?.message ?? 'no data'}` };
  }
  if (deptRows.length === 0) {
    const scope: CompetitionHealth['scope'] = ident.resolved && ident.tier === 'subtier'
      ? { status: 'subagency', reason: `${ident.name} is a sub-agency. Mindy's SAM record files it under its parent department (sub_tier), and these counts are computed per department only.` }
      : { status: 'unsupported', reason: `"${AG}" is not a department in Mindy's SAM opportunity record.` };
    const st = scope.status === 'subagency' ? 'unavailable' : 'unsupported';
    base.scope = scope;
    base.smallBizParticipation = { activeOpps: 0, withSetAside: null, pct: null, status: st, reason: scope.reason };
    base.openNoticeSample = { rows: 0, of: 0, complete: false };
    base.winners = emptyWinners(windowDays, nowMs, null, st, scope.reason);
  }
  const deptScoped = base.scope.status === 'department';

  // ── 1) small-business participation — EXACT head-counts (NOT a sampled ratio) ──
  // ⚠️ PostgREST caps a `.select()` at 1000 rows regardless of `.limit()`, so counting set-aside %
  //    from a fetched page would silently sample the first 1000 of a 2,882-opp agency (the documented
  //    1000-row-cap trap). Use two EXACT head-counts instead so the ratio is over the WHOLE set.
  const activeQ = () => supabase.from('sam_opportunities').select('*', { count: 'exact', head: true }).eq('department', AG).eq('active', true);
  // "with a set-aside" = set_aside_code present AND not the literal 'NONE'/'' (full & open).
  const saQ = () => supabase.from('sam_opportunities').select('*', { count: 'exact', head: true }).eq('department', AG).eq('active', true)
    .not('set_aside_code', 'is', null).neq('set_aside_code', '').neq('set_aside_code', 'NONE');
  // Out of scope → no department-keyed count is even built (it could only return a false 0).
  const [activeRes, saRes] = deptScoped
    ? await Promise.all([activeQ(), saQ()])
    : [{ count: 0, error: null }, { count: 0, error: null }];
  const { count: activeCount, error: activeErr } = activeRes;
  if (activeErr || activeCount == null) {
    // The PRIMARY count failed or came back null (unknown) — surface it; never pretend the market is empty.
    return { ...base, error: `competition-health read failed: ${activeErr?.message ?? 'null active count'}` };
  }
  const activeOpps = activeCount;
  // A failed/null set-aside count is UNKNOWN, not zero (Bug Prevention Rule #11) → pct null.
  const saKnown = !saRes.error && saRes.count != null;
  const withSetAside = saKnown ? (saRes.count as number) : null;
  if (deptScoped) {
    base.smallBizParticipation = {
      activeOpps,
      withSetAside,
      pct: withSetAside != null && activeOpps > 0 ? Math.round((withSetAside / activeOpps) * 1000) / 10 : null,
      status: 'measured',
      reason: saKnown ? null : 'set-aside count unavailable',
    };
  }

  // ── 1b) set-aside MIX + NAICS breadth — a bounded SAMPLE (up to 1000) is fine for shape/ranking. ──
  //    (The exact % comes from the head-counts above; this pull only ranks the categories.)
  const { data: sample, error: sampleErr } = deptScoped
    ? await supabase
      .from('sam_opportunities')
      .select('set_aside_code, naics_code')
      .eq('department', AG)
      .eq('active', true)
      .limit(1000)
    : { data: [] as { set_aside_code: string | null; naics_code: string | null }[], error: null };
  if (sampleErr) {
    // Non-fatal: the exact % above still ships. The mix/coverage stay empty and are labeled a
    // 0-row sample (complete:false) — never presented as "this agency buys across 0 NAICS".
    console.error('[competition-health] open-notice sample failed:', sampleErr.message);
  }
  const rows = sampleErr ? [] : (sample || []);
  if (deptScoped) base.openNoticeSample = { rows: rows.length, of: activeOpps, complete: !sampleErr && rows.length >= activeOpps };
  const saTally: Record<string, number> = {};
  const naicsTally: Record<string, number> = {};
  for (const r of rows) {
    if (isSetAside(r.set_aside_code)) {
      const lbl = saLabel(r.set_aside_code as string);
      saTally[lbl] = (saTally[lbl] || 0) + 1;
    }
    const n = (r.naics_code || '').trim();
    if (n) naicsTally[n] = (naicsTally[n] || 0) + 1;
  }
  base.setAsideMix = Object.entries(saTally).sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
  const topNaics = Object.entries(naicsTally).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([naics, opps]) => ({ naics, opps }));
  base.marketCoverage = {
    distinctNaics: Object.keys(naicsTally).length,
    distinctNaicsComplete: deptScoped && base.openNoticeSample.complete,
    topNaics,
    top3: null,
  };
  // The top-3 share must be population over population. It used to divide the SAMPLE's top-3 count (at most 1,000
  // rows) by the FULL active count, so a 22,906-notice agency could never reach the threshold. Exact head-counts for
  // the three codes fix the numerator; a failed count leaves top3 null (unknown).
  if (deptScoped && activeOpps > 0 && topNaics.length >= 3) {
    const codes = topNaics.slice(0, 3).map((n) => n.naics);
    const res = await Promise.all(codes.map((c) => supabase.from('sam_opportunities').select('*', { count: 'exact', head: true })
      .eq('department', AG).eq('active', true).eq('naics_code', c)));
    if (res.every((r) => !r.error && r.count != null)) {
      const count = res.reduce((a, r) => a + (r.count as number), 0);
      // The four counts are separate reads; a row moving between them could push count past `of`. That is not a share,
      // so it stays unknown rather than printing more than 100% (Reviewer B on #2812).
      if (count <= activeOpps) base.marketCoverage.top3 = { codes, count, of: activeOpps, pct: Math.round((count / activeOpps) * 100) };
    }
  }

  // ── 2) awarded set-aside mix (the AWARD record — stronger than open notices) ──
  // Canonical agency identity, EXACT match — never a keyword ILIKE. `awarding_agency` stores the
  // USASpending toptier name ("Department of Defense"); service branches live in
  // `awarding_sub_agency`. An unresolvable agency is refused (null + note), not guessed.
  // Exact per-category head-counts (the OBS-002 method), not a row pull capped at 1,000.
  if (!ident.resolved) {
    base.awardedSetAside = { identity: null, total: null, note: `Can't confidently map "${AG}" to a USASpending agency, so the awarded mix is withheld rather than risk counting another buyer's awards.`, basis: AWARDED_BASIS };
  } else {
    const col = ident.tier === 'subtier' ? 'awarding_sub_agency' : 'awarding_agency';
    const headAw = (label?: string) => {
      // Served rows only (quality_flag IS NULL): the card must not count records Mindy itself withholds as bad data.
      let q = supabase.from('recompete_opportunities').select('*', { count: 'exact', head: true }).eq(col, ident.name).is('quality_flag', null);
      q = label ? q.eq('set_aside_enriched', label) : q.not('set_aside_enriched', 'is', null);
      return q;
    };
    const [totRes, ...catRes] = await Promise.all([headAw(), ...AWARDED_SETASIDE_LABELS.map((l) => headAw(l))]);
    const failed = [totRes, ...catRes].find((r) => r.error || r.count == null);
    if (failed) {
      base.awardedSetAside = { identity: { name: ident.name, tier: ident.tier }, total: null, note: `awarded set-aside counts unavailable: ${failed.error?.message ?? 'null count'}`, basis: AWARDED_BASIS };
    } else {
      const total = totRes.count as number;
      const mix = AWARDED_SETASIDE_LABELS.map((label, i) => ({ label, count: catRes[i].count as number })).filter((m) => m.count > 0);
      const other = total - mix.reduce((acc, m) => acc + m.count, 0);
      if (other > 0) mix.push({ label: 'Other', count: other });
      base.awardedSetAsideMix = mix.sort((a, b) => b.count - a.count);
      base.awardedSetAside = {
        identity: { name: ident.name, tier: ident.tier },
        total,
        note: total === 0 ? `No enriched award set-aside records for ${ident.name}.` : null,
        basis: AWARDED_BASIS,
      };
    }
  }

  // ── 3) SUPPLIER-BASE BREADTH — who won, over the WHOLE window population (DB-side aggregate) ──
  //    competition_health_winners (migration 20261006) returns ONE row: no page to truncate. The old
  //    `.limit(4000)` pull was silently capped at 1,000 rows. On failure (incl. the function not yet
  //    applied) every figure is null + the error is surfaced — there is no capped-fetch fallback.
  if (deptScoped) {
    const winners = emptyWinners(windowDays, nowMs);
    // Exact count of ALL award notices in the window (awardee or not) — separates a genuine zero
    // (notices exist, none name a winner) from "nothing to measure" (no notices in the window).
    const [rpcRes, noticesRes] = await Promise.all([
      supabase.rpc('competition_health_winners', {
        p_department: AG, p_since: winners.window.since, p_until: winners.window.until, p_top: 6,
      }),
      supabase.from('sam_opportunities').select('*', { count: 'exact', head: true })
        .eq('department', AG).eq('notice_type', 'Award Notice')
        .gte('posted_date', winners.window.since).lt('posted_date', winners.window.until),
    ]);
    const { data: wData, error: wErr } = rpcRes;
    const wRow = (Array.isArray(wData) ? wData[0] : wData) as WinnersRow | null | undefined;
    const notices = noticesRes.error || noticesRes.count == null ? null : noticesRes.count;
    if (wErr || !wRow) {
      const msg = `supplier-breadth aggregate unavailable: ${wErr?.message ?? 'no row returned'}`;
      base.winners = { ...winners, status: 'unavailable', reason: msg, error: msg };
    } else if (notices == null) {
      const msg = `award-notice count unavailable: ${noticesRes.error?.message ?? 'null count'}`;
      base.winners = { ...winners, status: 'unavailable', reason: msg, error: msg };
    } else if (notices === 0) {
      base.winners = {
        ...winners, status: 'unavailable', awardNoticesInWindow: 0,
        reason: `No award notices were posted for this department in the ${windowDays}-day window, so there is nothing to measure.`,
      };
    } else {
      // Unknown is never zero: a null aggregate field stays null instead of reading as a measured 0.
      const num = numOrNull;
      const total = num(wRow.total_dollars);
      const distinct = num(wRow.distinct_winners);
      const top3 = num(wRow.top3_dollars);
      // Until 20261130_competition_health_winners_placeholders.sql is applied, the RPC's totals still count placeholder
      // awardees ("See List"). If one ranks in its top 3, or carries any dollars, the share would contradict the list
      // that hides it: withhold the share instead (Reviewer B on #2831).
      // An unknown placeholder total may carry dollars, so it withholds the share too (unknown is never zero).
      const placeholderInTotals = (wRow.top_winners || []).some((w, i) => {
        if (!isPlaceholderAwardee(String(w.name ?? ''))) return false;
        const t = num(w.total);
        return i < 3 || t == null || t > 0;
      });
      const lookbackStart = wRow.lookback_start;
      const lookbackDays = lookbackStart
        ? Math.max(0, Math.floor((Date.parse(winners.window.since) - Date.parse(lookbackStart)) / 86400_000))
        : null;
      base.winners = distinct == null ? {
        ...winners, status: 'unavailable', awardNoticesInWindow: notices,
        reason: 'The supplier-breadth aggregate returned no winner count, so the winner figures are unknown.',
        error: 'distinct_winners was null',
      } : {
        ...winners,
        status: distinct > 0 ? 'measured' : 'zero',
        reason: distinct > 0 ? null : `${notices.toLocaleString()} award notice${notices === 1 ? '' : 's'} posted in the window, none naming an awardee.`,
        awardNoticesInWindow: notices,
        awardsWithAwardee: num(wRow.awards),
        distinctWinners: distinct,
        awardsWithAmount: num(wRow.awards_with_amount),
        // A top-winner entry with an unknown total or award count is dropped rather than shown as $0 / 0 awards.
        topWinners: (wRow.top_winners || []).flatMap((w) => {
          const t = num(w.total), a = num(w.awards);
          if (isPlaceholderAwardee(String(w.name ?? ''))) return []; // "See List" is not a winner
          return t == null || a == null ? [] : [{ name: w.name, total: t, awards: a }];
        }),
        firstTimeVendors: num(wRow.first_time_winners),
        firstTime: {
          lookbackStart,
          lookbackDays,
          historySufficient: lookbackDays != null && lookbackDays >= MIN_FIRST_TIME_LOOKBACK_DAYS,
          definition: FIRST_TIME_DEFINITION,
        },
        concentrationPct: !placeholderInTotals && total != null && top3 != null && total > 0 ? Math.round((top3 / total) * 1000) / 10 : null,
        concentrationNote: placeholderInTotals
          ? 'Withheld: the award record counts a placeholder awardee (e.g. "See List") among the top winners, so the top-3 share is not reliable until that is excluded at the source.'
          : null,
        complete: true,
        error: null,
      };
    }
  }

  // ── 4) COMPETITION DEPTH — avg bidders + single-bid rate (per-award detail endpoint, cached 24h). ──
  //    Best-effort + self-contained: a failure yields grounded:false (the dashboard shows "not enough
  //    data"), never a fabricated average. Does NOT touch any Supabase table.
  base.competitionDepth = await computeCompetitionDepth(AG);
  base.identities = {
    samDepartment: deptScoped ? AG : null,
    awardRecord: base.awardedSetAside.identity,
    depthAgency: base.competitionDepth.resolvedAgency,
  };

  base.grounded = activeOpps > 0;
  return base;
}

/**
 * The buyer-side "Today's Priorities" — grounded, rule-based (same discipline as the contractor
 * dashboard). Each priority fires only when its data condition is met and the numbers ARE the
 * computed values. Returns [] when there's nothing grounded to say.
 */
export function buildCompetitionPriorities(h: CompetitionHealth): { level: 'go' | 'watch' | 'stop'; title: string; body: string; rec: string }[] {
  const out: { level: 'go' | 'watch' | 'stop'; title: string; body: string; rec: string }[] = [];
  const sb = h.smallBizParticipation;

  // Small-business participation — the OSDBU's headline.
  // Guard on a KNOWN set-aside count (rule 5), never coalesce an unknown to 0.
  if (sb.pct != null && sb.withSetAside != null) {
    if (sb.pct >= 30) {
      out.push({
        level: 'go',
        title: 'Set-aside share is 30% or higher',
        body: `${sb.pct}% of your ${sb.activeOpps.toLocaleString()} active solicitations carry a set-aside (${sb.withSetAside.toLocaleString()} of ${sb.activeOpps.toLocaleString()}).`,
        rec: '30% is a working reference point, not an official target. This view is a snapshot with no saved history, so record today\'s figure if you want to compare later.',
      });
    } else {
      out.push({
        level: 'watch',
        title: 'Set-aside share is under 30%',
        body: `Only ${sb.pct}% of your ${sb.activeOpps.toLocaleString()} active solicitations carry a set-aside.`,
        rec: 'Rule-of-two check: markets with 2+ capable small firms should be set aside. Mindy can show you which.',
      });
    }
  }

  // Supplier-reach concentration — is attention/market spread, or piled into a few codes?
  // Population over population (marketCoverage.top3): never the sample's count over the full active count.
  const t3 = h.marketCoverage.top3;
  if (t3 && t3.of > 20) {
    const top3Pct = t3.pct;
    if (top3Pct >= 60) {
      // The distinct-NAICS figure comes from the sample: quote it only when the sample IS the population.
      const across = h.marketCoverage.distinctNaicsComplete ? ` (of ${h.marketCoverage.distinctNaics} you buy across)` : '';
      out.push({
        level: 'watch',
        title: 'Your market is concentrated in a few codes',
        body: `${top3Pct}% of your active solicitations sit in just 3 NAICS${across}. The rest may be getting little supplier attention.`,
        rec: 'Broaden outreach on the long-tail codes, or expect thin competition there.',
      });
    }
  }

  // Competition depth — single-bid rate is the marquee "under-competed" signal.
  const cd = h.competitionDepth;
  if (cd.grounded && cd.singleBidPct != null) {
    if (cd.singleBidPct >= 40) {
      out.push({
        level: 'watch',
        title: 'Many awards are drawing a single bidder',
        body: `${cd.singleBidPct}% of your recent awards received exactly one reported offer (avg ${cd.avgBidders} bidders across ${cd.sampledWithData} sampled). One-offer awards are a sign of thin competition.`,
        rec: 'These are the markets to broaden outreach on — a Rule-of-Two set-aside or an industry day can pull in more bidders.',
      });
    } else if (cd.avgBidders != null && cd.avgBidders >= 3) {
      out.push({
        level: 'go',
        title: 'Competition on your awards is healthy',
        body: `Your recent awards averaged ${cd.avgBidders} bidders (single-bid ${cd.singleBidPct}% across ${cd.sampledWithData} sampled).`,
        rec: 'Healthy competition keeps prices down — sustain it.',
      });
    }
  }

  // Winner concentration — is the supplier base broad, or are a few firms winning everything?
  const w = h.winners;
  // Only over a COMPLETE population — a sampled or unavailable winner count never drives a call.
  if (w.complete && w.distinctWinners != null && w.distinctWinners >= 10 && w.concentrationPct != null) {
    if (w.concentrationPct >= 60) {
      out.push({
        level: 'watch',
        title: 'Awards are concentrated in a few suppliers',
        body: `The top 3 winners captured ${w.concentrationPct}% of award dollars across ${w.distinctWinners.toLocaleString()} distinct winners this period.`,
        rec: 'A broad supplier base is healthier — check whether the concentrated markets are genuinely sole-capable or just under-marketed.',
      });
    } else if (w.firstTime.historySufficient && w.firstTimeVendors != null && w.firstTimeVendors >= 2) {
      // Gated on history: with < a year of record before the window, "first-time" mostly means
      // "first time Mindy saw them", which cannot support a "broadening" claim.
      out.push({
        level: 'go',
        title: 'Your supplier base is broadening',
        body: `${w.distinctWinners.toLocaleString()} distinct firms won this period, including ${w.firstTimeVendors} first-time winner${w.firstTimeVendors === 1 ? '' : 's'} at your agency — new competition entering the market.`,
        rec: 'Keep it up — new entrants are a sign of a healthy, competitive market.',
      });
    }
  }

  return out.slice(0, 3);
}

/**
 * Competition Depth — average bidders + single-bid rate for a buyer, from USASpending.gov.
 *
 * ⚠️ SOURCE = USASpending, NOT FPDS. FPDS.gov retired Feb 24, 2026; `number_of_offers_received`
 * now comes from USASpending's per-award detail endpoint. (Older comments called this "the FPDS
 * competition extract" — that labeling is retired; the data is USASpending. This is the metric
 * published as Observatory OBS-009, so the source name has to be exactly right.)
 *
 * The marquee Competition-Health metric a procurement director is graded on, and the number that
 * grounds the Institute's "under-served markets" thesis. Deferred until now because
 * `number_of_offers_received` is NULL on the `spending_by_award` SEARCH endpoint (documented in
 * usaspending-sync.ts). But the PER-AWARD DETAIL endpoint (`/api/v2/awards/<id>/`) DOES carry it.
 *
 * SO — no bulk download, no BigQuery, no schema migration, no touching the awards/pipeline tables:
 * sample a buyer's recent awards, fetch offers-received per award, compute avg + single-bid rate.
 * A ~60-award sample gives a statistically sound average; the result is CACHED (24h) so the
 * dashboard never re-hammers USASpending.
 *
 * HONESTY: awards with no offers field (IDVs, some SAP) are EXCLUDED from the denominator and
 * counted (`sampledWithData` vs `sampled`), never coerced to 0. If the sample is too small to be
 * meaningful, `grounded=false` — the dashboard shows the honest "not enough data", never a fake avg.
 */

import { withCache } from '@/lib/mcp/external-cache';
import { expandUsaSpendingNaics, unrecognizedCatalogNaics } from '@/lib/usaspending/naics-filter';

const SEARCH_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';
const AWARD_URL = (id: string) => `https://api.usaspending.gov/api/v2/awards/${encodeURIComponent(id)}/`;

// A buyer's dashboard uses the SAM long-form department name; USASpending's agency filter wants the
// toptier name. Map the common ones; fall back to a cleaned form for the rest.
const TOPTIER: Record<string, string> = {
  'VETERANS AFFAIRS, DEPARTMENT OF': 'Department of Veterans Affairs',
  'DEPT OF DEFENSE': 'Department of Defense',
  'HOMELAND SECURITY, DEPARTMENT OF': 'Department of Homeland Security',
  'HEALTH AND HUMAN SERVICES, DEPARTMENT OF': 'Department of Health and Human Services',
  'GENERAL SERVICES ADMINISTRATION': 'General Services Administration',
  'AGRICULTURE, DEPARTMENT OF': 'Department of Agriculture',
  'ENERGY, DEPARTMENT OF': 'Department of Energy',
  'JUSTICE, DEPARTMENT OF': 'Department of Justice',
  'INTERIOR, DEPARTMENT OF THE': 'Department of the Interior',
  'STATE, DEPARTMENT OF': 'Department of State',
  'TRANSPORTATION, DEPARTMENT OF': 'Department of Transportation',
  'TREASURY, DEPARTMENT OF THE': 'Department of the Treasury',
  'ENVIRONMENTAL PROTECTION AGENCY': 'Environmental Protection Agency',
  'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION': 'National Aeronautics and Space Administration',
};
/**
 * Military service branches are SUBTIER agencies under Department of Defense in
 * USASpending, not toptier. Verified 2026-08-17: a toptier filter named
 * "Department of the Navy" returns 0 awards; the same name as a subtier filter
 * returns results. Without this the Navy — the buyer this surface was built for —
 * silently resolved to "unmapped" and competition was withheld.
 */
const SUBTIER_BRANCHES: Record<string, string> = {
  'DEPARTMENT OF THE NAVY': 'Department of the Navy',
  'DEPT OF THE NAVY': 'Department of the Navy',
  'DEPARTMENT OF THE ARMY': 'Department of the Army',
  'DEPT OF THE ARMY': 'Department of the Army',
  'DEPARTMENT OF THE AIR FORCE': 'Department of the Air Force',
  'DEPT OF THE AIR FORCE': 'Department of the Air Force',
  'UNITED STATES MARINE CORPS': 'Department of the Navy',
  'US MARINE CORPS': 'Department of the Navy',
  'MARINE CORPS': 'Department of the Navy',
};

/** A branch resolves to a subtier filter; everything else to a toptier filter. */
function resolveSubtier(agency: string): string | null {
  return SUBTIER_BRANCHES[agency.trim().toUpperCase()] ?? null;
}

/**
 * CANONICAL AGENCY IDENTITY — the one resolver every Competition Health card uses to name a buyer
 * in USASpending-shaped data (the per-award API AND `recompete_opportunities.awarding_agency` /
 * `awarding_sub_agency`, which store the same USASpending names).
 *
 * Exported so the awarded set-aside mix stops keyword-matching. That keyword path took the SAM
 * long-name prefix ("DEPT OF DEFENSE") and ran `awarding_agency ILIKE '%DEPT OF DEFENSE%'`, which
 * matched 0 of the 24,617 enriched DoD rows stored as "Department of Defense" (measured 2026-10-06).
 * `resolved:false` means: refuse, do not guess.
 */
export function resolveAgencyIdentity(agency: string): { name: string; tier: 'toptier' | 'subtier'; resolved: boolean } {
  const subtier = resolveSubtier(agency);
  if (subtier) return { name: subtier, tier: 'subtier', resolved: true };
  const t = resolveToptier(agency);
  return { name: t.name, tier: 'toptier', resolved: t.resolved };
}

// Resolve a SAM long-form name to the USASpending toptier name.
// `resolved` is TRUE only when we KNOW the mapping (a dictionary hit or the "X, DEPARTMENT OF"
// pattern). An unmapped agency yields resolved:FALSE — the caller must NOT sample it, because a
// wrong toptier name would silently pull a DIFFERENT agency's awards (the "how do we know who it
// is" trust hole). We never guess a name and present its competition data as this buyer's.
function resolveToptier(agency: string): { name: string; resolved: boolean } {
  const key = agency.trim().toUpperCase();
  if (TOPTIER[key]) return { name: TOPTIER[key], resolved: true };
  // Known-safe pattern: "X, DEPARTMENT OF" / "X, DEPARTMENT OF THE" -> "Department of [the] X".
  const m = key.match(/^(.*),\s*DEPARTMENT OF( THE)?$/);
  if (m) return { name: `Department of${m[2] ? ' the' : ''} ${m[1].split(' ').map((w) => w.charAt(0) + w.slice(1).toLowerCase()).join(' ')}`, resolved: true };
  // Unmapped — return the raw name but mark it UNRESOLVED so the caller refuses to sample.
  return { name: agency.trim(), resolved: false };
}

export interface CompetitionScope {
  /** Narrow the sample to one NAICS — the requirement's market, not the whole agency. */
  naics?: string;
  /** Narrow to a place of performance (2-letter state). */
  state?: string;
}

export interface CompetitionDepth {
  agency: string;
  /** Echoes the scope actually sampled, so a reader never mistakes a NAICS-level
   *  figure for an agency-wide one (or the reverse). */
  scope: { naics: string | null; state: string | null };
  resolvedAgency: string | null; // the USASpending toptier name we ACTUALLY sampled (proves the buyer); null when unresolved
  grounded: boolean;         // enough real offers data to report a meaningful number
  sampled: number;           // awards pulled
  sampledWithData: number;   // of those, how many carried a real offers count (denominator)
  avgBidders: number | null; // mean offers received (null when not grounded)
  medianBidders: number | null;
  singleBidCount: number;    // awards with EXACTLY one reported offer (OBS-009 v1.1)
  singleBidPct: number | null; // % single-bid — the "under-competed" signal
  /**
   * Sampling interval on singleBidPct for THIS sample, in percent, clamped to [0,100]. Null when not
   * grounded. ⚠️ SCOPE: the sample is the most recent awards (recency-selected, NOT random), so this
   * interval describes only the observed recent sample. It is NOT confidence in the buyer's full
   * award population and must never be presented as an agency-wide estimate (see INTERVAL_SCOPE).
   */
  singleBidSampleInterval: { low: number; high: number } | null;
  /** The plain-language scope statement that must accompany singleBidSampleInterval wherever shown. */
  intervalScope: string;
  /** How the sample was drawn — stated so nobody mistakes it for a random or full-history sample. */
  sampleOrder: string;
  /** How much weight this number should carry. NOT the same as MIN_SAMPLE (see above). */
  strength: EvidenceStrength;
  /** Half-width of the sampling interval on singleBidPct, in points (same scope caveat as above). */
  singleBidMoe: number | null;
  /** Executive read: "About half" rather than "47.9%". */
  singleBidPlain: string | null;
  /** Awards whose detail fetch FAILED (not read). Excluded from the with-data count, never read as "no offers". */
  detailFailed: number;
  /**
   * CONTEXT, not part of the depth metric (OBS-009 v1.2): how many of the agency's most recent awards are ORDERS under
   * vehicles (delivery orders, BPA calls). FPDS records their offers on the vehicle, not the order, so they are not in
   * the depth sample. Null when the context read failed.
   */
  ordersContext: { recentAwards: number; ordersUnderVehicles: number; note: string } | null;
  note: string;
}

const MIN_SAMPLE = 12; // below this, the average isn't meaningful — say so, don't fake it.

/**
 * SAMPLE ORDER — explicit, recent-first. Before 2026-10-06 the search used `sort: 'Award ID'` with
 * no `order`, so the "recent awards" were really the highest Award-ID strings in the window: neither
 * random nor recent. Base Obligation Date desc is the newest awards first (verified sortable live).
 */
const SAMPLE_SORT_FIELD = 'Base Obligation Date';
const SAMPLE_ORDER_LABEL = 'most recent base obligation date first (last 365 days)';

/**
 * Cache-key version. The OBS-009 semantics changed in v2 (exactly one offer; zero/missing
 * excluded; recency ordering), so v1 entries — computed as "≤1 offer" over an Award-ID-ordered
 * sample — must NOT be served for their remaining 24h. Bumping orphans them; the cost is at most
 * one USASpending sample per agency, fetched on that agency's next view.
 */
// v3 (OBS-009 v1.2, 2026-11-30): stand-alone awards only (B purchase orders + D definitive contracts) and failed detail
// fetches counted apart. v2 entries mixed in delivery orders that never carry an offers count, so they are not served.
const DEPTH_SEMANTICS_VERSION = 3;

/**
 * OBS-009 v1.2 samples STAND-ALONE awards only. Measured 2026-11-30 (DoD, newest first): 36 of 40 A/B/C/D awards were
 * delivery orders and 2 of 25 orders carried number_of_offers_received (their 25 parent IDVs all did), while purchase
 * orders (B) and definitive contracts (D) carried it 30 of 30 each. Sampling A/C left ~90% of the sample unusable. The
 * parent IDV's count is NOT borrowed: it is the vehicle's competition, not the order's.
 */
export const DEPTH_AWARD_TYPES = ['B', 'D'] as const;
/**
 * Above this share of UNREAD award details (failed fetches, usually throttling) the run is not reported or cached: a
 * throttled sample is skewed toward whichever awards happened to load, and a 24 h cache would pin it (Reviewer B on #2850).
 */
export const MAX_UNREAD_SHARE = 0.2;

/** Orders under vehicles, for the context figure only. */
const ORDER_TYPE_LABELS = new Set(['DELIVERY ORDER', 'BPA CALL']);

/**
 * Plain-language scope for the interval. The sample is recency-selected (newest awards first), not a
 * random draw from the buyer's awards, so no interval computed from it supports inference about the
 * buyer's full award population. Reviewed 2026-10-06: keep the interval only with this statement.
 */
export const INTERVAL_SCOPE =
  'Describes only this recency-selected, non-random sample of the most recent awards. It is not an estimate for the agency’s full award population.';

/** Interval bounds on a proportion (normal approximation, matching marginOfErrorPct), clamped. */
export function proportionCi(pct: number | null, n: number): { low: number; high: number } | null {
  const moe = marginOfErrorPct(pct, n);
  if (pct == null || moe == null) return null;
  const clamp = (x: number) => Math.round(Math.min(100, Math.max(0, x)) * 10) / 10;
  return { low: clamp(pct - moe), high: clamp(pct + moe) };
}

/**
 * EVIDENCE STRENGTH — separate from MIN_SAMPLE, on purpose.
 *
 * Eric, 2026-08-22: "accuracy and precision aren't the same thing. 47.9% can be
 * mathematically accurate for those 48 observations while still communicating more
 * certainty than the evidence warrants."
 *
 * MIN_SAMPLE stays an EPISTEMIC GUARD: below it we do not report at all. This is a
 * different question — given that we CAN report, how much weight should the number carry?
 * A sample can be valid enough to observe and still too thin for a headline.
 *
 * At n=48, a 47.9% rate carries a 95% CI of roughly ±14 points (34%–62%). Printing one
 * decimal place implies a precision the sample cannot support, which is what made the
 * card read as not credible.
 */
export type EvidenceStrength = 'insufficient' | 'limited' | 'sampled' | 'strong';

export function evidenceStrength(n: number): EvidenceStrength {
  if (n < MIN_SAMPLE) return 'insufficient';
  if (n < 30) return 'limited';
  if (n < 100) return 'sampled';
  return 'strong';
}

/** Half-width of the 95% CI on a proportion, in percentage points. */
export function marginOfErrorPct(pct: number | null, n: number): number | null {
  if (pct == null || n <= 0) return null;
  const p = pct / 100;
  return Math.round(1.96 * Math.sqrt((p * (1 - p)) / n) * 100 * 10) / 10;
}

/**
 * The EXECUTIVE read: a plain-language band, not a decimal.
 * A procurement director should learn how much confidence to place in the number without
 * reading methodology. The exact value stays available underneath for analysts.
 */
export function plainRate(pct: number | null): string | null {
  if (pct == null) return null;
  if (pct < 12) return 'Rare';
  if (pct < 30) return 'About a quarter';
  if (pct < 45) return 'About a third';
  if (pct < 56) return 'About half';
  if (pct < 72) return 'Nearly two thirds';
  if (pct < 88) return 'Most';
  return 'Nearly all';
}

// NOTE ON SAMPLE SIZE FOR SCOPED CALLS: agency-wide, 60 awards yields plenty of
// offer-carrying records. A NAICS+state slice does not — measured 2026-08-17,
// Navy/236220/WA returned only 7 of 60 with an offers count (below MIN_SAMPLE,
// so correctly withheld), while the same scope at 100 returned 27 and grounded
// cleanly. Callers narrowing by NAICS should request ~100.

/**
 * Compute competition depth for one agency. `sampleSize` awards are pulled (default 100 → ~80 with
 * offers data; raised from 60 on 2026-08-22 — at 60 only ~48 carried an offers count, and the code
 * comment below already noted 100 grounds more cleanly. The fetch clamps to 100 either way). CACHED 24h via the shared external cache. Best-effort: any fetch failure yields a
 * grounded=false result (never a fabricated average).
 */
/** The depth cache key: the resolved buyer identity (never the caller's spelling) + scope + semantics version. */
export function depthCacheParams(p: { identity: string; sampleSize: number; naics?: string; state?: string }): Record<string, string | number> {
  return { agency: p.identity, sampleSize: p.sampleSize, naics: p.naics ?? '', state: p.state ?? '', v: DEPTH_SEMANTICS_VERSION };
}

/**
 * CONTEXT for the depth card (not part of OBS-009): of the agency's most recent awards of every contract type, how many
 * are orders under vehicles. Best-effort: any failure returns null (shown as unavailable), never 0.
 */
async function ordersUnderVehiclesContext(
  tier: 'toptier' | 'subtier', name: string, start: string, naicsCodes?: string[], state?: string,
): Promise<CompetitionDepth['ordersContext']> {
  try {
    const r = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filters: {
          award_type_codes: ['A', 'B', 'C', 'D'],
          agencies: [{ type: 'awarding', tier, name }],
          time_period: [{ start_date: start, end_date: new Date().toISOString().slice(0, 10) }],
          ...(naicsCodes?.length ? { naics_codes: { require: naicsCodes } } : {}),
          ...(state ? { place_of_performance_locations: [{ country: 'USA', state }] } : {}),
        },
        fields: ['Award ID', 'Contract Award Type', SAMPLE_SORT_FIELD],
        limit: 100, sort: SAMPLE_SORT_FIELD, order: 'desc',
      }),
    });
    if (!r.ok) return null;
    const rows = ((await r.json()).results || []) as Array<Record<string, unknown>>;
    if (!rows.length) return null;
    const orders = rows.filter((x) => ORDER_TYPE_LABELS.has(String(x['Contract Award Type'] ?? '').toUpperCase())).length;
    return {
      recentAwards: rows.length,
      ordersUnderVehicles: orders,
      note: `${orders} of the agency's ${rows.length} most recent awards are orders under vehicles; their competition is recorded on the vehicle, so they are not in this sample.`,
    };
  } catch {
    return null;
  }
}

export async function computeCompetitionDepth(
  agency: string,
  sampleSize = 100,
  scope: CompetitionScope = {},
): Promise<CompetitionDepth> {
  const AG = agency.trim();
  const naics = scope.naics?.trim() || undefined;
  const naicsExp = naics ? expandUsaSpendingNaics(naics) : null;
  const naicsCodes = naicsExp?.codes;
  const unresolvedNaics = naicsExp?.unresolved ?? [];
  const unresolvedNaicsNote = unresolvedNaics.length > 0
    ? ` Unresolved NAICS (${unresolvedNaics.join(', ')}) was not applied.`
    : '';
  const state = scope.state?.trim().toUpperCase() || undefined;
  const empty = (note: string, resolvedAgency: string | null = null): CompetitionDepth => ({
    agency: AG, scope: { naics: naics ?? null, state: state ?? null },
    resolvedAgency, grounded: false, sampled: 0, sampledWithData: 0,
    avgBidders: null, medianBidders: null, singleBidCount: 0, singleBidPct: null, singleBidSampleInterval: null, intervalScope: INTERVAL_SCOPE, sampleOrder: SAMPLE_ORDER_LABEL, strength: 'insufficient' as EvidenceStrength, singleBidMoe: null, singleBidPlain: null, detailFailed: 0, ordersContext: null, note,
  });
  if (naics && (!naicsCodes || naicsCodes.length === 0)) {
    const bad = unresolvedNaics.length > 0 ? unresolvedNaics.join(', ') : naics;
    return empty(`Search was not run: NAICS filter "${bad}" could not be resolved to valid USASpending codes.`);
  }

  // ⚠️ PROVE THE BUYER before sampling. If we can't confidently map the SAM long-name to a
  // USASpending toptier name, refuse — a guessed name would silently pull a DIFFERENT agency's
  // awards and present them as this buyer's competition. Honest "can't resolve" beats wrong data.
  // A service branch is filtered at SUBTIER; everything else at TOPTIER.
  const subtier = resolveSubtier(AG);
  const { name: toptier, resolved } = subtier
    ? { name: subtier, resolved: true }
    : resolveToptier(AG);
  if (!resolved) {
    return empty(`Can't confidently map "${AG}" to a USASpending agency, so competition depth is withheld rather than risk sampling the wrong buyer's awards.`);
  }

  try {
    const { value } = await withCache<CompetitionDepth>(
      // NOTE: cache key kept as-is deliberately — renaming it orphans every live 24h entry and
      // re-triggers a USASpending fetch storm. It's an internal string, never user-visible. The
      // DATA is USASpending (see file header); this legacy key name does NOT imply an FPDS source.
      'fpds_competition_depth',
      // Keyed by the RESOLVED identity, not the caller's spelling: "DEPT OF THE NAVY", "Department of the Navy" and
      // "DEPARTMENT OF THE NAVY" are one buyer, and were cached as three entries with different samples (7.4% vs 60%
      // single-bid, JOB 48). The caller's own spelling is restored on the returned value below.
      depthCacheParams({ identity: `${subtier ? 'subtier' : 'toptier'}:${toptier}`, sampleSize, naics, state }),
      24 * 3600,
      async () => {
        // 1) recent awards for this agency (ids only) — filtered to the RESOLVED toptier name.
        const sinceDays = 365;
        const start = new Date(Date.now() - sinceDays * 86400_000).toISOString().slice(0, 10);
        const searchRes = await fetch(SEARCH_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filters: {
              award_type_codes: [...DEPTH_AWARD_TYPES],
              agencies: [{ type: 'awarding', tier: subtier ? 'subtier' : 'toptier', name: toptier }],
              time_period: [{ start_date: start, end_date: new Date().toISOString().slice(0, 10) }],
              // Optional narrowing. USASpending accepts naics_codes and
              // place_of_performance_locations alongside the agency filter —
              // verified 2026-08-17: a DoD + 236220 sample returned 40 of 40
              // awards carrying an offers count, BETTER coverage than the
              // agency-wide sample, because construction records offers more
              // reliably than the IDV-heavy agency mix.
              ...(naicsCodes?.length ? { naics_codes: { require: naicsCodes } } : {}),
              ...(state ? { place_of_performance_locations: [{ country: 'USA', state }] } : {}),
            },
            fields: ['Award ID', SAMPLE_SORT_FIELD],
            limit: Math.min(Math.max(sampleSize, 20), 100),
            sort: SAMPLE_SORT_FIELD,
            order: 'desc',
          }),
        });
        if (!searchRes.ok) return empty(`USASpending search returned ${searchRes.status}`, toptier);
        const searchJson = await searchRes.json();
        const ids: string[] = (searchJson.results || []).map((r: { generated_internal_id?: string }) => r.generated_internal_id).filter(Boolean);
        if (ids.length === 0) {
          const unrecognized = naicsCodes?.length ? unrecognizedCatalogNaics(naicsCodes) : [];
          if (unrecognized.length > 0) {
            return empty(
              `NAICS code ${unrecognized.join(', ')} is not recognized in the NAICS catalog and returned no recent awards for ${toptier} — do not conclude no awards exist.${unresolvedNaicsNote}`,
              toptier,
            );
          }
          return empty(`No recent awards found for ${toptier}.${unresolvedNaicsNote}`, toptier);
        }

        // 2) offers-received per award, concurrency-limited (8 at a time)
        const offers: number[] = [];
        let detailFailed = 0;
        for (let i = 0; i < ids.length; i += 8) {
          const batch = ids.slice(i, i + 8);
          const res = await Promise.all(batch.map((id) =>
            fetch(AWARD_URL(id))
              .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`detail ${r.status}`))))
              .then((d) => {
                const n = d?.latest_transaction_contract_data?.number_of_offers_received;
                const v = n == null || n === '' ? null : Number(n);
                // OBS-009 v1.1: a REPORTED offer count is >= 1. Zero is not a competed award with
                // no bidders — it is a non-report (an award cannot be made on zero offers), so it
                // is excluded from numerator AND denominator, exactly like a missing field.
                return v != null && isFinite(v) && v >= 1 ? v : null;
              })
              // A failed fetch is UNREAD, not "no offers": count it apart (it used to shrink sampledWithData silently;
              // a throttled run once read 7 of 40 stand-alone awards and reported the rest as carrying no count).
              .catch(() => { detailFailed++; return null; }),
          ));
          for (const v of res) if (v != null) offers.push(v);
        }

        const sampled = ids.length;
        const withData = offers.length;
        // Throwing here skips the cache write (withCache only stores what the fetcher returns); the catch below turns it
        // into an ungrounded result naming the reason, so the next request re-samples instead of serving a skewed one.
        if (sampled > 0 && detailFailed / sampled > MAX_UNREAD_SHARE) {
          throw new Error(`${detailFailed} of ${sampled} award details could not be read (likely throttling); not reported or cached, will re-sample`);
        }
        const ordersContext = await ordersUnderVehiclesContext(subtier ? 'subtier' : 'toptier', toptier, start, naicsCodes, state);
        const failedNote = detailFailed ? ` ${detailFailed} award detail${detailFailed === 1 ? '' : 's'} could not be read and ${detailFailed === 1 ? 'is' : 'are'} excluded (unknown, not "no offers").` : '';
        if (withData < MIN_SAMPLE) {
          // Not enough real offers data to report a meaningful average — say so, and PRESERVE the
          // real counts (`sampled`/`sampledWithData`) so the card can disclose "only N of M carried
          // offers", never a fabricated average.
          return {
            ...empty(`Only ${withData} of ${sampled} sampled stand-alone awards carried a reported offer count${naics ? ` for NAICS ${naics}` : ''}${state ? ` in ${state}` : ''} — too few to report a meaningful average.${failedNote}${unresolvedNaicsNote}`, toptier),
            sampled,
            sampledWithData: withData,
            detailFailed,
            ordersContext,
          };
        }
        offers.sort((a, b) => a - b);
        const avg = Math.round((offers.reduce((s, x) => s + x, 0) / withData) * 10) / 10;
        const median = offers[Math.floor(withData / 2)];
        const single = offers.filter((x) => x === 1).length;
        const singlePct = Math.round((single / withData) * 1000) / 10;
        const scopeLabel = [naics ? `NAICS ${naics}` : null, state || null]
          .filter(Boolean).join(', ');
        return {
          agency: AG,
          scope: { naics: naics ?? null, state: state ?? null },
          resolvedAgency: toptier,
          grounded: true,
          sampled,
          sampledWithData: withData,
          avgBidders: avg,
          medianBidders: median,
          singleBidCount: single,
          singleBidPct: singlePct,
          singleBidSampleInterval: proportionCi(singlePct, withData),
          intervalScope: INTERVAL_SCOPE,
          sampleOrder: SAMPLE_ORDER_LABEL,
          strength: evidenceStrength(withData),
          singleBidMoe: marginOfErrorPct(singlePct, withData),
          singleBidPlain: plainRate(singlePct),
          detailFailed,
          ordersContext,
          note: `Sampled ${withData} of ${sampled} ${toptier}${scopeLabel ? ` (${scopeLabel})` : ''} stand-alone awards (purchase orders and definitive contracts, ${SAMPLE_ORDER_LABEL}) that reported at least one offer. Single-bid = exactly one reported offer. Orders under vehicles are not sampled: their offers are recorded on the vehicle. A reported 0 or a missing count is excluded from both numerator and denominator, never counted as zero.${failedNote}${unresolvedNaicsNote}`,
        };
      },
    );
    return { ...value, agency: AG };
  } catch (e) {
    // Pass the RESOLVED toptier through even on failure. Without it a transient blip reported
    // `resolvedAgency: null`, which reads as "we couldn't map this buyer" — a different and much
    // more alarming failure than "the fetch hiccuped". That mis-signal cost a real debugging
    // detour on DEPT OF DEFENSE (2026-08-15): the agency had resolved fine and the sampler was
    // healthy (43/60 awards, 2.3 avg bidders), but the null made it look unresolvable.
    // NOTE the catch wraps the CACHE call too, so `fetch failed` here can originate in the cache
    // layer, not USASpending — don't read this message as proof the upstream API is down.
    return empty(`competition depth failed: ${e instanceof Error ? e.message : String(e)}`, toptier);
  }
}

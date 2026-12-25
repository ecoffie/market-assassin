/**
 * GET /api/app/opportunity-map — pins for the Opportunity Map explorer.
 *
 * TWO modes:
 *  • VIEWPORT (Airbnb/Google-style): pass `bbox=west,south,east,north` → returns pins whose
 *    precomputed coordinate (map_lat/map_lng) falls in the current map view, plus:
 *      - totalForFilters : count of the WHOLE filtered set, ignoring bbox (the headline —
 *                          reconciles with the Market Dashboard's "Active Opportunities")
 *      - totalInView     : count inside the bbox (may exceed returned pins when capped)
 *      - capped          : true when the view holds more than MAX_PINS
 *  • LEGACY: no bbox → the old getMapOpportunities(limit) list (kept for existing callers).
 *
 * Filters mirror mi-dashboard so the two surfaces never disagree: status (active|all|inactive),
 * search, noticeType, agency, setAside, naics, state (pop OR office), scope (all|profile),
 * hideCommodity (default FALSE — nothing is self-filtered; the user opts to hide FSC micro-buys).
 */
import { NextRequest, NextResponse } from 'next/server';
import { boundaryPredicate, compileBoundary, loadProfileBoundary, readProfileScopeRow, type LoadedBoundary, type ProfileScopeRow } from '@/lib/opportunities/profile-agency-boundary';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { createClient } from '@supabase/supabase-js';
import { DIBBS_MAP_ENABLED } from '@/lib/dibbs/availability';
import { openViewCapped } from '@/lib/opportunities/open-map-capped';
import { getMapOpportunities, getDibbsMapPins, getDibbsViewportPins, SET_GROUPS, mapSetAside, SET_LABEL, naicsCategory } from '@/lib/opportunities/map-data';
import { getSbirMapPins } from '@/lib/sbir/sbir-map-pins';
import { sbirExcludingFilters } from '@/lib/sbir/sbir-open-filters';
import { sapBuyerTier } from '@/lib/opportunities/sap-friendly-agencies';
import { computeGenome } from '@/lib/opportunities/genome';
import { multiVal } from '@/lib/opportunities/map-filters';
import { mapsOpenRequest, applyMapsOpenFilters, profileAgencyBoundaryUse, mapsProfileAgencyBoundaryUse, mapsOpenDiscoveryMeta } from '@/lib/opportunities/maps-open-discovery';
import { dedupeByListing } from '@/lib/opportunities/canonical-listing';
import { countOpenMarket } from '@/lib/opportunities/open-market-count';
import { decorateWithEarlySignal, filterByEarlySignal, dodaacFromSolicitation } from '@/lib/opportunities/early-signal-pins';
import { isRepeatBuyer } from '@/lib/opportunities/repeat-buyer';
import { loadDodaacEarlySignal } from '@/lib/gov-contacts/dodaac-directory';
import { normalizeStateCode, US_STATE_NAMES } from '@/lib/utils/us-states';
import { wantsMarketCounts } from '@/lib/opportunities/map-counts-mode';

export const dynamic = 'force-dynamic';

const MAX_PINS = 1000; // PostgREST hard-caps a response at 1000; clustering handles density.
const PIN_COLS = 'notice_id, title, department, sub_tier, office, naics_code, set_aside_code, set_aside_description, notice_type, response_deadline, posted_date, ui_link, solicitation_number, pop_state, pop_city, office_address, map_lat, map_lng, map_loc_source, has_sow_doc, attachments, points_of_contact, intel_value_range';
// FSC commodity micro-buy title: 1–4 leading digits then "--" ("48--VALVE,GLOBE").
const FSC_REGEX = '^[0-9]{1,4}--';

function sb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

/** Should this request include DIBBS (src:'DLA') pins? Opt-in via ?sources=sam,dla —
 *  omitting it keeps the exact SAM-only payload existing callers depend on. Shared by
 *  BOTH response modes so legacy and viewport can never disagree about what was asked for. */
function wantDlaSources(raw: string | null): boolean {
  if (!DIBBS_MAP_ENABLED) return false; // parked: never query or return DIBBS pins
  const s = (raw || 'sam').toLowerCase();
  return s.includes('dla') || s.includes('dibbs') || s === 'all';
}
/** Include SAM opportunities? True by default (SAM is the base feed), but EXCLUDED when the
 *  caller asks for a specific NON-SAM source only — e.g. ?sources=dla (the "DLA only" top-bar
 *  filter). Without this the SAM base query always ran and "DLA only" still returned SAM pins
 *  (Eric 2026-07-30). 'all' and any list containing 'sam' keep SAM. */
function wantSamSources(raw: string | null): boolean {
  const s = (raw || 'sam').toLowerCase();
  if (!s || s === 'all') return true;
  return s.split(',').map((x) => x.trim()).includes('sam');
}
/** Include SBIR/STTR topics under Open Opps? Opt-in via ?sources=...,sbir (Eric 2026-07-28). Same
 *  opt-in shape as DIBBS so existing SAM-only callers are unchanged. */
function wantSbirSources(raw: string | null): boolean {
  const s = (raw || 'sam').toLowerCase();
  return s.includes('sbir') || s === 'all';
}

// Query MEANING (text, agency, query-named codes/set-asides/states, exclusions) comes from the
// canonical discovery plan; every other filter is Maps surface policy applied by the shared
// applyMapFilters with the plan-owned keys blanked. One adapter, used by all three Open paths.
// (Phase C, 2026-09-22 — src/lib/opportunities/maps-open-discovery.ts.)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toPin(r: Record<string, any>) {
  const office = r.office_address as { city?: string; state?: string } | null;
  const state = normalizeStateCode((r.pop_state as string) || office?.state || '');
  // SAM sometimes stores a junk placeholder city — "0", "-", "N/A", "None", "TBD" — where a real city
  // should be. Those are truthy, so `${city}, ${state}` would render "0, NJ". Treat them as no-city so
  // the location falls back to just the state (Eric 2026-08-04, screenshot showed "0, NJ").
  const rawCity = ((r.pop_city as string) || office?.city || '').trim();
  const city = /^(0|-+|n\/?a|none|null|tbd|unknown)$/i.test(rawCity) ? '' : rawCity;
  // Location label: "City, ST" when we have a real city; just the FULL STATE NAME otherwise (Eric
  // 2026-08-04 target shows "New Jersey", not "NJ" — a lone 2-letter code reads like a data field).
  const stateName = (state && US_STATE_NAMES[state]) || state || '';
  const locLabel = city ? `${city}, ${state}` : stateName;
  return {
    id: String(r.notice_id ?? ''),
    title: String(r.title ?? 'Untitled opportunity'),
    agency: String(r.department ?? ''),
    // mapSetAside: filter bucket + an explicit-open flag. Only setOpen may render "Open /
    // unrestricted"; a NULL set-aside is "Not stated" (repair board P1-A).
    ...(() => {
      const sa = mapSetAside((r.set_aside_code as string) || (r.set_aside_description as string));
      return {
        set: sa.key,
        ...(sa.open ? { setOpen: true } : {}),
        setLabel: (r.set_aside_description as string) || (sa.key === 'NONE' && !sa.open ? 'Not stated' : SET_LABEL[sa.key]),
      };
    })(),
    naics: String(r.naics_code ?? ''),
    cat: naicsCategory(r.naics_code as string),
    loc: locLabel,
    close: (r.response_deadline as string) || null,
    posted: (r.posted_date as string) || null,
    sol: String(r.solicitation_number ?? ''),
    uiLink: (r.ui_link as string) || null,
    lat: Number(r.map_lat), lng: Number(r.map_lng), src: 'SAM' as const,
    locSrc: (r.map_loc_source as string) === 'office' ? 'office' : 'pop',
    // Extra real fields for the richer Zillow-style card (all real columns, no fabrication).
    subAgency: (r.sub_tier as string) || null,
    office: (r.office as string) || office?.city || null,
    noticeType: (r.notice_type as string) || null,
    docs: !!(r.has_sow_doc || (Array.isArray(r.attachments) && r.attachments.length)),
    pocs: Array.isArray(r.points_of_contact) ? r.points_of_contact.length : 0,
    // M-Estimate median (the value tag on the pin). Precomputed in sam_opportunities.
    // intel_value_range ({low, median, high}); null when we have no comparable-award estimate,
    // in which case the pin renders a neutral dot (never a fabricated price).
    est: (r.intel_value_range && typeof r.intel_value_range.median === 'number') ? r.intel_value_range.median : 0,
    // The comparable-award COUNT behind the estimate — for the card's grounded confidence line
    // ("Estimated from N similar awards", Eric 2026-08-04: "not AI, not a score"). It's stored in the
    // value-range's `label` ("62 comparable 336340 · PSC 25 contracts"); parse the leading integer.
    // 0 when absent → the card shows no confidence line (never a fabricated count).
    estN: estComparableCount(r.intel_value_range),
    // The real LOW/HIGH band behind the M-Estimate (25th–75th pct of comparable awards) — for the
    // "Likely $Low–$High" confidence line under the estimate (Eric 2026-08-05). Grounded from
    // intel_value_range.{low,high}; 0 when absent → the range line is omitted (never fabricated).
    estLow: (r.intel_value_range && typeof r.intel_value_range.low === 'number') ? r.intel_value_range.low : 0,
    estHigh: (r.intel_value_range && typeof r.intel_value_range.high === 'number') ? r.intel_value_range.high : 0,
  };
}

// Parse the real comparable-award count from a stored intel_value_range label
// ("62 comparable 336340 · PSC 25 contracts" -> 62). Returns 0 when unparseable/absent — the card
// then omits the confidence line rather than inventing a number (ground-in-real-data).
function estComparableCount(vr: unknown): number {
  const label = (vr && typeof vr === 'object' && typeof (vr as { label?: unknown }).label === 'string')
    ? (vr as { label: string }).label : '';
  const m = /^\s*(\d{1,6})\s+comparable\b/i.exec(label);
  return m ? parseInt(m[1], 10) : 0;
}

// Profile NAICS/states for scope=profile — same table/columns as mi-dashboard — plus the customer's CONFIRMED-agency
// boundary (issue #3564): the alert boundary's own decision, sent as exact values (profile-agency-boundary.ts).
async function loadProfile(email: string): Promise<{ naics: string[]; states: string[]; row: ProfileScopeRow | null; failed?: boolean }> {
  try {
    const { data, error } = await readProfileScopeRow(sb(), email);
    // A failed read is not an empty profile: the caller answers "unavailable", never the unscoped market.
    if (error) { console.error('[opportunity-map] profile load error:', error.message); return { naics: [], states: [], row: null, failed: true }; }
    return { naics: data?.naics_codes || [], states: data?.location_states || [], row: data };
  } catch (e) { console.error('[opportunity-map] profile load threw:', (e as Error)?.message); return { naics: [], states: [], row: null, failed: true }; }
}

/**
 * The confirmed-agency boundary for this request. The pairs view is read ONLY when a confirmed boundary would apply:
 * an agency pick or a market-naming query replaces it, so such a request never depends on the view and is reported
 * as `bypassed`, never as `unavailable` (Reviewer B on #3642; the alerts cron already does the same).
 */
async function resolveProfileBoundary(row: ProfileScopeRow | null, wouldApply: ReturnType<typeof profileAgencyBoundaryUse>):
  Promise<{ boundary: LoadedBoundary | null; bypassedBy: 'agency' | 'query' | null }> {
  const compiled = compileBoundary(row?.agencies, row?.agencies_source ?? null);
  if (!compiled.applied) {
    const b = boundaryPredicate(compiled, []);
    if (b.state === 'all_unresolvable') {
      console.warn(`[agency-filter] [opportunity-map] All ${b.unresolved.length} profile agency entries matched no known agency — no agency boundary applied`);
    }
    return { boundary: b, bypassedBy: null };
  }
  if (!wouldApply.applied) return { boundary: null, bypassedBy: wouldApply.bypassedBy };  // never null here: a predicate was passed
  let boundary: LoadedBoundary;
  try { boundary = await loadProfileBoundary(sb(), row); } catch (e) { boundary = { state: 'unavailable', predicate: null, reason: (e as Error)?.message || 'threw' }; }
  if (boundary.state === 'unavailable') console.error('[opportunity-map] confirmed-agency boundary unavailable:', boundary.reason);
  return { boundary, bypassedBy: null };
}

export async function GET(request: NextRequest) {
  const p = new URL(request.url).searchParams;
  const setGroups = SET_GROUPS.map((g) => ({ key: g.pin ?? g.key, label: g.label, color: g.color })); // pin display buckets (pin.set)

  // LEGACY list mode — no bbox (existing callers / simple pin dumps).
  const bbox = p.get('bbox');
  if (!bbox) {
    const limit = Math.min(1000, Math.max(50, Number(p.get('limit')) || 600));
    try {
      // DIBBS (src:'DLA') pins ride alongside SAM. Opt-in via ?sources=sam,dla so existing
      // callers keep the exact SAM-only payload they have today; the map explorer asks for
      // both. A DIBBS failure must never take down SAM pins, so it's caught independently.
      const wantDla = wantDlaSources(p.get('sources'));
      // SAM excluded when a specific non-SAM source is requested (?sources=dla → DLA only).
      const opps = wantSamSources(p.get('sources')) ? await getMapOpportunities(limit) : [];
      let dibbs: Awaited<ReturnType<typeof getDibbsMapPins>> = [];
      if (wantDla) {
        try {
          dibbs = await getDibbsMapPins(Math.min(400, limit));
        } catch (e) {
          console.error('[opportunity-map] DIBBS pins failed (SAM pins unaffected):', (e as Error).message);
        }
      }
      const merged = [...opps, ...dibbs];
      return NextResponse.json({
        success: true, mode: 'legacy', count: merged.length, setGroups,
        countsBySource: { SAM: opps.length, DLA: dibbs.length },
        opps: merged,
      });
    } catch (e) {
      return NextResponse.json({ success: false, error: (e as Error).message }, { status: 500 });
    }
  }

  // VIEWPORT mode.
  const parts = bbox.split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return NextResponse.json({ success: false, error: 'bbox must be west,south,east,north' }, { status: 400 });
  }
  const [west, south, east, north] = parts;

  // Resolve profile only when scope=profile (default is All SAM — the full 11k).
  // Profile scope requires the signed-in owner: a profile is the caller's own, never one named in the URL. A
  // missing or mismatched session gets a clear "sign in" refusal BEFORE any profile is read, never another
  // person's market and never the unscoped market. Requests without scope=profile are unchanged.
  let profileNaics: string[] = [], profileStates: string[] = [];
  let profileBoundary: LoadedBoundary | null = null;
  let profileBoundaryBypassedBy: 'agency' | 'query' | null = null;
  if (p.get('scope') === 'profile') {
    const email = (p.get('email') || '').trim().toLowerCase();
    const auth = await verifyUserOwnsEmail(request, email);
    if (!auth.authenticated) {
      return NextResponse.json(
        { success: false, signInRequired: true, error: 'Sign in to see your profile market.' },
        { status: 401 },
      );
    }
    const prof = await loadProfile(email);
    // "My profile" whose profile could not be read is unavailable: answering with no NAICS, states or agencies would
    // show the whole market as the customer's (Max on #3642). The page reads it as "couldn't load", never 0.
    if (prof.failed) {
      return NextResponse.json(
        { success: false, profileUnavailable: true, error: 'Your profile could not be loaded right now. Try again shortly.' },
        { status: 503 },
      );
    }
    profileNaics = prof.naics; profileStates = prof.states;
    // Would a confirmed-agency boundary be applied here? Asked with a placeholder predicate, BEFORE the view is read.
    const wouldApply = mapsProfileAgencyBoundaryUse((k) => p.get(k), { profileNaics, profileStates });
    ({ boundary: profileBoundary, bypassedBy: profileBoundaryBypassedBy } = await resolveProfileBoundary(prof.row, wouldApply));
  }

  // ONE canonical plan for this request; the headline count, unmapped count and viewport pins
  // below all apply it through applyMapsOpenFilters, so they can never interpret the query apart.
  const openReq = mapsOpenRequest((k) => p.get(k), { profileNaics, profileStates, profileAgencyPredicate: profileBoundary?.predicate ?? null });
  const applyFilters = (q: any) => applyMapsOpenFilters(q, openReq); // eslint-disable-line @typescript-eslint/no-explicit-any
  // Whether the confirmed-agency boundary is really applied here (an explicit agency or a market-naming query drops it).
  const boundaryUse = profileAgencyBoundaryUse(openReq);
  // A confirmed-agency boundary that SHOULD apply here could not be built (it is only built when it would apply):
  // answer "unavailable" rather than show other agencies' work as "matched to my profile". The Map reads a non-success
  // answer as "couldn't load" (never 0) and never caches it. Same rule as the alerts cron, which skips such a search.
  if (profileBoundary?.state === 'unavailable') {
    return NextResponse.json(
      { success: false, profileBoundaryUnavailable: true, error: 'Your confirmed agencies could not be loaded right now. Try again shortly.' },
      { status: 503 },
    );
  }

  try {
    const db = sb();
    // SAM is the base feed, but EXCLUDED when the caller asks for a specific non-SAM source
    // only (?sources=dla → "DLA only"). When SAM isn't wanted, skip its queries entirely so the
    // map shows purely the requested pipeline (Eric 2026-07-30, the top-bar Source filter).
    const includeSam = wantSamSources(p.get('sources'));
    // MARKET TRUTH vs VIEWPORT (map-counts-mode.ts): `counts=0` = the client already holds this exact
    // intent's market-wide counts, so skip every bbox-independent count (the paged distinct-listing
    // walk, the unmapped head count, the DLA total). The viewport pins + totalInView still run.
    const withCounts = wantsMarketCounts(p);
    // totalForFilters — the headline count, NO bbox (reconciles with the dashboard), in UNIQUE
    // LISTINGS, not raw rows (Eric 2026-08-04: the pins are deduped by solicitation, so a raw row count
    // would read "4,712 results" over fewer unique pins). PostgREST can't count(distinct), so the walk
    // fetches only the canonical-key columns (+ map_lat), paged in PARALLEL after the first page sizes
    // it (sequential paging cost ~3.4s on every pan, measured 2026-08-17). Deliberately PostgREST +
    // applyFilters, NOT a SQL RPC — re-expressing the predicates in SQL would fork "what matches".
    // ONE walk of the complete filtered set (with and without coordinates), tallied by canonical
    // listing: mapped = listings with a drawable row, unmapped = listings with none, same unit, so
    // they add up to the market total. Replaced a distinct(mapped) + RAW-row(unmapped) sum that mixed
    // units (an amended locationless listing counted once per amendment) and disagreed with the
    // Today's Lens CTA, which prints this same count (open-market-count.ts, 2026-10-25).
    //
    // THE MAP-TRUTH CONTRACT (map-truth-disclosure.ts) still holds: `totalForFilters` is what the map
    // can draw, `unmappedForFilters` is how many more genuinely match, never folded together silently.
    const samQueries = includeSam
      ? (() => {
          // A failed walk is UNKNOWN, never zero and never a partial number (Rule #11): both counts go
          // null and the pins still ship, so the client keeps the map and shows the total as unknown
          // (horizon state 'unknown') instead of losing the whole round to a 500.
          const marketP: Promise<Awaited<ReturnType<typeof countOpenMarket>> | 'failed' | null> = withCounts
            ? countOpenMarket(db, applyFilters).catch((e: unknown) => {
                console.error('[opportunity-map] open-market count failed:', (e as { message?: string })?.message ?? e);
                return 'failed' as const;
              })
            : Promise.resolve(null);
          const totalP = marketP.then((c) => (c === 'failed' ? null : c ? c.mapped : 0));
          const unmappedP = marketP.then((c) => (c === 'failed' || !c ? null : c.unmapped));
          let viewQ = db.from('sam_opportunities').select(PIN_COLS, { count: 'exact' })
            .not('map_lat', 'is', null)
            .gte('map_lat', south).lte('map_lat', north)
            .gte('map_lng', west).lte('map_lng', east)
            .order('response_deadline', { ascending: true })
            .limit(MAX_PINS);
          viewQ = applyFilters(viewQ);
          return Promise.all([totalP, viewQ, unmappedP]);
        })()
      : Promise.resolve([0, { data: [], count: 0, error: null }, 0] as const);

    const [totalForFilters, { data, count: totalInView, error }, unmappedForFilters] = await samQueries;
    if (error) throw error;

    // "Fits your NAICS" fit chip (Eric 2026-08-03, approved card artifact): flag each pin whose NAICS
    // is in the SIGNED-IN user's profile codes. Only set when scope=profile resolved a real profile
    // (profileNaics non-empty) — a signed-out / no-profile viewer gets NO fits flag, never a false ✓.
    // 6-digit profile codes match exact; a <6-digit profile code matches by prefix (the app convention).
    const fitsPin = (n: string): boolean => {
      if (!profileNaics.length || !n) return false;
      return profileNaics.some((pc) => pc.length >= 6 ? pc === n : n.startsWith(pc));
    };
    // sbf = SB-friendly DNA badge (sapBuyerTier 'most' = the buyer's real PO-share tier, GOS #11).
    // Computed HERE server-side (sapBuyerTier is a server lib) and shipped on the pin — the client
    // card reads pin.sbf. It must NOT be called from the client toRow (ReferenceError → toRow throws
    // → the open horizon .map() rejects → "Open: 0"). Open (SAM) pins only. (Eric 2026-08-03.)
    // DEDUPE BY CANONICAL LISTING (Eric 2026-08-04: "one solicitation → one listing → one pin →
    // one rail card → one drawer → one estimate → one result count"). One SAM solicitation is posted
    // as MULTIPLE notice_ids (combined synopsis + each amendment = its own row) — 5,181 active
    // solicitations have >1 row, one has 138. The map showed one row's pin while the drawer opened a
    // DIFFERENT row's notice_id, so the same listing rendered two different M-Estimates. The canonical
    // KEY + winner-selection live in ONE shared lib (canonical-listing.ts) so the pins AND the headline
    // count (below) collapse identically — never a second dedupe rule for the count. dedupeByListing
    // keeps one canonical row per listing (an M-Estimate beats none; tie → most recently posted); a
    // solicitation-less row falls back to its own notice_id so it stays a distinct listing.
    const dedupedRows = dedupeByListing((data || []) as Record<string, unknown>[]);
    const nowMs = Date.now();
    // Early-signal band per buying-office DoDAAC — loaded ONCE (in-process cached Map, TTL-gated, so
    // this is free on warm calls). Grounds the "Posts Early" genome strand: earlySignal 'high' = the
    // office reliably posts Sources-Sought/RFI ahead of the RFP. Fail-soft → empty map (strand dark).
    let earlyMap: Map<string, { band: string; pct: number }>;
    try { earlyMap = await loadDodaacEarlySignal(); }
    catch { earlyMap = new Map(); }
    const pins = dedupedRows.map((r) => {
      const pin = toPin(r);
      const sbf = sapBuyerTier(pin.agency) === 'most' ? 1 : 0;
      // Phase 1.5 grounded strands, computed server-side and passed into the pure genome fn:
      // repeatBuyer = this agency has ≥8 real awards in this NAICS (precomputed pair-set, cheap
      // membership); postsEarly = this office's early-signal band is 'high' (≥50% early — shapeable).
      const repeatBuyer = isRepeatBuyer(pin.agency, pin.naics) ? 1 : 0;
      const dodaac = dodaacFromSolicitation(pin.sol);
      const postsEarly = (dodaac && earlyMap.get(dodaac)?.band === 'high') ? 1 : 0;
      // Opportunity DNA (genome) — grounded strands computed from the pin's own real fields. ONE
      // shared lib (genome.ts) so the client renders, never computes, and the Phase-2 backfill
      // writes the same strands. src stays 'SAM' here (RECOMPETE/FORECAST pins are built elsewhere).
      const dna = computeGenome({ src: pin.src, noticeType: pin.noticeType, title: pin.title, set: pin.set, setOpen: (pin as { setOpen?: boolean }).setOpen === true, close: pin.close, sbf, repeatBuyer, postsEarly }, nowMs);
      return { ...pin, fits: fitsPin(pin.naics), sbf, dna };
    });

    // DIBBS (src:'DLA') pins, opt-in via ?sources=sam,dla. Now VIEWPORT-QUERIED IN SQL
    // (bbox before the limit) via the persisted map_lat/map_lng columns, exactly like SAM —
    // so EVERY open DLA bid in the current view renders, not a global top-400 subset (the
    // rank-then-filter bug: zooming into a DLA center used to show only whichever of the
    // national 400 fell in-view). Capped at MAX_PINS like SAM; the map clusters when dense.
    // A DIBBS failure must never take down SAM pins → caught independently.
    let dlaPins: ReturnType<typeof toPin>[] = [];
    let dlaTotal = 0; // DLA-only headline count (the whole mappable DIBBS corpus, not the pin cap)
    if (wantDlaSources(p.get('sources'))) {
      try {
        // FSC filter (DLA's supply-class taxonomy) — comma-separated codes, e.g. fsc=5330,1560.
        const fscParam = (p.get('fsc') || '').split(',').map((s) => s.trim()).filter(Boolean);
        const dibbs = await getDibbsViewportPins({ west, south, east, north }, MAX_PINS, fscParam.length ? fscParam : null);
        // The true DLA total for the "DLA only" headline (was 0 → the header showed the 1,000 pin cap,
        // Eric 2026-07-31 "DLA still says 1000"). Best-effort head count; falls back to pins on error.
        try {
          let cq = sb().from('dibbs_rfqs').select('solicitation_number', { count: 'exact', head: true }).not('map_lat', 'is', null);
          if (fscParam.length) cq = cq.in('fsc', fscParam);
          const { count: dc, error: dcErr } = await cq;
          if (!dcErr && dc != null) dlaTotal = dc;
        } catch { /* keep dlaTotal = 0, fall back to dlaPins.length below */ }
        dlaPins = dibbs.map((d) => ({
          // Shape-match the viewport pin contract so the client's toRow() reads DIBBS rows
          // identically to SAM rows — no branching in the template.
          id: d.id, title: d.title, agency: d.agency, set: d.set, setLabel: d.setLabel,
          naics: d.naics, cat: d.cat, loc: d.loc, close: d.close, posted: null,
          sol: d.sol, uiLink: d.uiLink, lat: d.lat, lng: d.lng,
          src: 'DLA' as const, locSrc: d.locSrc,
          subAgency: null, office: d.agency, noticeType: 'RFQ',
          docs: !!d.uiLink, pocs: 0, est: 0,
        })) as unknown as ReturnType<typeof toPin>[];
      } catch (e) {
        console.error('[opportunity-map] DIBBS viewport pins failed (SAM unaffected):', (e as Error).message);
      }
    }

    // SBIR/STTR topics under Open Opps (Eric 2026-07-28), opt-in via ?sources=...,sbir. Pinned at the
    // sponsoring branch HQ (APPROXIMATE — no place of performance), same fail-soft contract as DIBBS: a
    // SBIR read must never take down the SAM pins. bbox-filtered in JS (topics are a small set).
    // A topic carries no set-aside, NAICS or PSC, so it can never satisfy those filters: with one
    // active, the layer is skipped — otherwise every in-view topic was counted and pinned as a
    // "match" for e.g. SDVOSB + NAICS (customer 2026-11-23; sbir-open-filters.ts).
    let sbirPins: ReturnType<typeof toPin>[] = [];
    // SBIR/STTR topics carry NO set-aside (set 'None'). They were appended regardless of the set-aside
    // filter, so any set-aside selection (e.g. VOSB/SDVOSB) showed SBIR pins as if they matched it
    // (Claude Local, 2026-11-22: 25 SBIR pins under the veteran filters). With a set-aside filter active
    // they are left out — and the response says so — instead of being presented as matches.
    // One gate (sbir-open-filters.ts): set-aside, Full & Open, NAICS, PSC, notice type, profile. The sbirNote
    // reports the set-aside / Full & Open case from the same list, so the note and the pins never disagree.
    const sbirExcluding = sbirExcludingFilters((k) => p.get(k), { profileNaics, profileAgencyBounded: boundaryUse.applied });
    const sbirExcludedBySetAside = sbirExcluding.includes('setAside') || sbirExcluding.includes('fullOpen');
    if (wantSbirSources(p.get('sources')) && sbirExcluding.length === 0) {
      try {
        const all = await getSbirMapPins(400);
        sbirPins = all
          .filter((s) => s.lat >= south && s.lat <= north && s.lng >= west && s.lng <= east)
          .map((s) => ({
            id: s.id, title: s.title, agency: s.agency, set: s.set, setLabel: s.setLabel,
            naics: s.naics, cat: s.cat, loc: s.loc, close: s.close, posted: s.posted,
            sol: s.sol, uiLink: s.uiLink, lat: s.lat, lng: s.lng,
            src: 'SBIR' as const, locSrc: s.locSrc,
            subAgency: s.subAgency, office: s.office, noticeType: s.noticeType,
            docs: s.docs, pocs: s.pocs, est: s.est,
          })) as unknown as ReturnType<typeof toPin>[];
      } catch (e) {
        console.error('[opportunity-map] SBIR viewport pins failed (SAM unaffected):', (e as Error).message);
      }
    }

    // Early-signal badge. Decorated at the MERGE point so every source (SAM,
    // DLA, SBIR) gets it from one call — each pin already carries `sol`, whose
    // first 6 chars are the buying office's DoDAAC, so this costs one cached
    // directory load rather than a query per pin. Fails soft: no badge beats
    // no map.
    let merged = await decorateWithEarlySignal([...pins, ...dlaPins, ...sbirPins]);
    // ?early=high,medium — "show me only offices that telegraph work early".
    // Unscored offices are excluded by filterByEarlySignal: unknown is not
    // known-good, and including them would inflate the result.
    const earlyParam = multiVal(p.get('early') || '')
      .map((v) => v.trim().toLowerCase())
      .filter((v): v is 'high' | 'medium' | 'low' | 'none' =>
        v === 'high' || v === 'medium' || v === 'low' || v === 'none');
    if (earlyParam.length) merged = filterByEarlySignal(merged, earlyParam);
    // Headline count. When SAM is INCLUDED it's the SAM filter-set count of UNIQUE LISTINGS
    // (totalForFilters, from countOpenMarket's canonical-listing tally — reconciles with the deduped pins/rail).
    // When SAM is EXCLUDED (e.g. "DLA only"), it's the DLA total — NOT 0, which the old
    // `totalForFilters ?? 0` produced and the client then showed as the 1,000 pin cap (Eric 2026-07-31).
    const samTotal = includeSam ? totalForFilters : 0;
    // samTotal null = the SAM count walk failed → the headline is UNKNOWN (null), never a partial sum.
    const headlineTotal = samTotal == null
      ? null
      : includeSam
        ? samTotal + (dlaTotal || dlaPins.length) + sbirPins.length
        : (dlaTotal || dlaPins.length) + sbirPins.length;
    // Capped when the RAW viewport exceeded the pin cap (we truncated BEFORE dedupe, so more unique
    // listings exist in view than we returned) or a DLA/SBIR layer hit its cap. Compared to the RAW
    // in-view count (totalInView) since that's the pre-dedupe fetch size the cap actually bit.
    // An unknown in-view count (null) falls back to "the page came back full" — never "not capped" (#1701).
    const capped = openViewCapped({
      rawInView: totalInView, rawRowsReturned: (data || []).length, maxPins: MAX_PINS,
      dlaPinsReturned: dlaPins.length, dlaTotal,
    });
    // With ?early= active the DB-side totals describe a bigger set than we are
    // returning (the band filter runs in-process, after the queries). Reporting
    // them unchanged would show "1,247 of 12,000" over 40 pins. Fall back to
    // the real returned count so the headline can never overstate the map.
    const earlyFiltered = earlyParam.length > 0;
    const bySource = earlyFiltered
      ? merged.reduce(
          (acc, m) => { const k = (m as { src?: string }).src; if (k === 'SAM' || k === 'DLA' || k === 'SBIR') acc[k]++; return acc; },
          { SAM: 0, DLA: 0, SBIR: 0 } as Record<'SAM' | 'DLA' | 'SBIR', number>,
        )
      : { SAM: pins.length, DLA: dlaPins.length, SBIR: sbirPins.length };
    return NextResponse.json({
      success: true, mode: 'viewport', setGroups,
      ...(sbirExcludedBySetAside && wantSbirSources(p.get('sources')) ? { sbirNote: 'SBIR/STTR topics carry no set-aside, so they are not shown while a set-aside filter is active.' } : {}),
      // Canonical discovery status for the Open query. needs_positive_scope / needs_refinement mean
      // "not a searchable market yet" — the SAM counts are then 0 by construction, not market truth.
      discovery: mapsOpenDiscoveryMeta(openReq.plan),
      // scope=profile: the confirmed-agency boundary's state. 'bypassed' = a confirmed boundary exists but this request's
      // agency pick or market-naming query replaced it (the pairs view was not read). An 'unavailable' boundary never
      // reaches here: the request answered 503 above.
      ...(profileBoundaryBypassedBy ? { profileAgencyBoundary: { state: 'bypassed', bypassedBy: profileBoundaryBypassedBy } }
        : profileBoundary ? { profileAgencyBoundary: profileBoundary.state === 'applied' && !boundaryUse.applied
        ? { state: 'bypassed', bypassedBy: boundaryUse.bypassedBy }
        : { state: profileBoundary.state, ...(profileBoundary.state === 'applied' ? { acceptedPairs: profileBoundary.acceptedPairs } : {}) } } : {}),
      // counts=0 (map-counts-mode.ts): the market-wide fields below are OMITTED, never 0/null — the
      // client already holds them for this exact intent. `early` totals are derived from the returned
      // pins, not from a count query, so they always ship.
      ...(withCounts || earlyFiltered ? {} : { countsSkipped: true }),
      totalForFilters: withCounts || earlyFiltered ? (earlyFiltered ? merged.length : headlineTotal) : undefined,
      // In-view total = the UNIQUE listings we actually return (pins is already deduped) + DLA + SBIR,
      // NOT the raw pre-dedupe viewport count — so "N in view" matches the rendered rail/pins.
      totalInView: earlyFiltered
        ? merged.length
        : pins.length + dlaPins.length + sbirPins.length,
      capped: earlyFiltered ? false : capped,
      countsBySource: bySource,
      // THE MAP-TRUTH CONTRACT — market truth != mappable count. `totalForFilters` counts only
      // rows the map can DRAW; `unmappedForFilters` is how many more genuinely match. The client
      // MUST render both whenever unmapped > 0 (buildMapCountDisclosure owns the wording).
      // Permanent, not incident cleanup: 477 open rows are legitimately locationless forever
      // (APO/FPO + foreign place-of-performance the "Seoul, DC" guard refuses to pin to the US
      // buying office), so this never reaches zero even at ~95.7% coverage.
      // null = UNKNOWN (the count query failed), never 0 — see Bug Prevention Rule #11.
      unmappedForFilters: !withCounts && !earlyFiltered ? undefined : (earlyFiltered ? 0 : unmappedForFilters),
      marketTotalForFilters: !withCounts && !earlyFiltered ? undefined : (
        earlyFiltered || unmappedForFilters == null || headlineTotal == null
          ? null
          : (earlyFiltered ? merged.length : headlineTotal) + unmappedForFilters),
      pins: merged,
    });
  } catch (e) {
    return NextResponse.json({ success: false, error: (e as Error).message }, { status: 500 });
  }
}

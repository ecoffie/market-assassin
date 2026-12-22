import { NextRequest, NextResponse } from 'next/server';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import { createClient } from '@supabase/supabase-js';
import { formatDodaacOffice } from '@/lib/gov-contacts/dodaac';
import { loadDodaacNames } from '@/lib/gov-contacts/dodaac-directory';
import { saveSnapshot, readSnapshot, freshMeta, degradedMeta, isUpstreamOutage } from '@/lib/resilience/last-good';
import { getVocabulary } from '@/lib/market/vocabulary';
import { resolveForecastAgencies, forecastAgencyOrExpr } from '@/lib/forecasts/agency-identity';
import { mapsForecastRequest, mapsForecastDiscoveryMeta } from '@/lib/opportunities/maps-forecast-discovery';
import { forecastListTotal } from '@/lib/forecasts/list-total';
import { logCoverageGaps } from '@/lib/coverage/log-gap';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

// Graceful-degradation snapshot key: the default forecast-search view keyed by
// its filters, so a Supabase outage serves the last-good result (see
// src/lib/resilience/last-good.ts) instead of an empty panel. Admin/coverage
// sub-modes are excluded — they're internal, not user-facing.
function forecastsSnapshotKey(sp: URLSearchParams): string {
  const parts = ['naics', 'agency', 'state', 'setAside', 'set_aside', 'fiscalYear', 'fy', 'search', 'q', 'limit', 'offset']
    .map((k) => `${k}=${sp.get(k) || ''}`);
  return `forecasts:${parts.join('&')}`;
}

function hasAdminAccess(request: NextRequest): boolean {
  const { searchParams } = new URL(request.url);
  return (
    searchParams.get('password') === ADMIN_PASSWORD ||
    request.headers.get('x-admin-password') === ADMIN_PASSWORD
  );
}

// Check if user has BD Assist or valid subscription
function getUserEmail(request: NextRequest): string | null {
  return request.headers.get('x-user-email');
}

/**
 * ⚠️ REPLACED 2026-08-23. This function used to be:
 *
 *     if (!email) return false;
 *     // For now, allow any authenticated BD Assist user to search
 *     return true;                     // ← unconditional
 *
 * So the ONLY thing it checked was whether an `x-user-email` header was PRESENT — not who
 * sent it, and not whether they had ever signed in. Verified against production: a wholly
 * fabricated `x-user-email: nobody@example.com` returned 65 forecasts; only an entirely
 * absent header 401'd. That is presence-of-a-string as authentication, which is no
 * authentication at all, and it is a defect regardless of how Forecasts is eventually
 * packaged.
 *
 * The route now requires a real signed MI session (see the caller below).
 *
 * ⚠️ AUTHENTICATION, NOT ENTITLEMENT. This closes `fabricated identity → data`. It does NOT
 * add a Pro gate: every legitimately signed-in user, Free or Paid, keeps today's behaviour.
 * What Free vs Pro should mean here is a packaging decision to make from real usage after
 * the homepage migration, not one to infer from stale pricing copy.
 */

/**
 * Forecast Intelligence API (PROPRIETARY - REQUIRES AUTHENTICATION)
 *
 * Query federal procurement forecasts from multiple agency sources.
 * Access requires either admin password or authenticated user email header.
 *
 * Endpoints:
 *   GET /api/forecasts                     - Summary stats
 *   GET /api/forecasts?naics=541512        - By NAICS code
 *   GET /api/forecasts?agency=DOE          - By source agency
 *   GET /api/forecasts?state=FL            - By place of performance
 *   GET /api/forecasts?setAside=8(a)       - By set-aside type
 *   GET /api/forecasts?fiscalYear=FY2026   - By fiscal year
 *   GET /api/forecasts?search=cybersecurity - Full text search
 *   GET /api/forecasts?mode=coverage       - Coverage dashboard (admin only)
 *   GET /api/forecasts?mode=sources        - Source health status (admin only)
 */
/** Canonical Forecast coverage for the list's params, or null if the plan cannot be built (never a guess). */
function forecastListDiscovery(searchParams: URLSearchParams) {
  try {
    return mapsForecastDiscoveryMeta(mapsForecastRequest((k) => searchParams.get(k)).plan);
  } catch (err) {
    console.error('[forecasts] canonical coverage failed:', (err as Error).message);
    return null;
  }
}

export async function GET(request: NextRequest) {
  const startTime = Date.now();
  const { searchParams } = new URL(request.url);
  const isAdmin = hasAdminAccess(request);
  const userEmail = getUserEmail(request);

  // PROPRIETARY SYSTEM — require a REAL authenticated session for all non-admin requests.
  //
  // This check used to be `!isAdmin && !userEmail`: it passed as long as an `x-user-email`
  // header was PRESENT, whatever it said. Measured on production: `x-user-email:
  // nobody@example.com` returned 65 forecasts. The email header is caller-supplied and
  // unsigned, so it identifies nobody — `requireMIAuthSession` verifies the HMAC-signed MI
  // session token and binds it to that email, which is what the login-gated Map APIs already
  // do (pursuit-docs, pipeline, the proposal routes).
  //
  // ⚠️ AUTHENTICATION, NOT ENTITLEMENT — a signed-in Free user keeps exactly today's access.
  if (!isAdmin) {
    const authSession = requireMIAuthSession(request, userEmail);
    if (!authSession.ok) return authSession.response;
  }

  // Query parameters
  const naics = searchParams.get('naics');
  const agency = searchParams.get('agency');
  // Buying OFFICE / command (e.g. "USCG/SFLC", "SFLC", "N00014"). Comma-separated.
  const office = searchParams.get('office');
  // mode=offices → return the office ROLLUP (which commands to target) rather
  // than individual forecasts. Answers "where is the work", not "what is it".
  const wantOfficeRollup = (searchParams.get('mode') || '').toLowerCase() === 'offices';
  const state = searchParams.get('state');
  const setAside = searchParams.get('setAside') || searchParams.get('set_aside');
  const fiscalYear = searchParams.get('fiscalYear') || searchParams.get('fy');
  const search = searchParams.get('search') || searchParams.get('q');
  const mode = searchParams.get('mode');
  const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 500);
  const offset = parseInt(searchParams.get('offset') || '0');

  try {
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Mode: OFFICE ROLLUP — "which commands should I target", not "what is the
    // work". Agency level is too coarse to act on (DHS = 993 forecasts across
    // 62 offices); a contractor sells to an office. Filterable by naics/agency/
    // state so the ranking reflects THEIR market, not the whole corpus.
    if (wantOfficeRollup) {
      let q = supabase
        .from('agency_forecasts')
        // truncation-ok: RECLASSIFIED — this read is already paged past the cap by the .range() loop
        // below (33,232 matching rows measured 2026-08-23). The gate scans forward from .select( so
        // the loop is invisible to it.
        .select('contracting_office, program_office, source_agency, naics_code, estimated_value_max, fiscal_year, pop_state')
        .not('contracting_office', 'is', null)
        .neq('contracting_office', '');
      if (agency) {
        // Same shared identity resolver as the list filter below — the office rollup must not
        // answer a different question than the list it rolls up.
        const officeAgencyExpr = forecastAgencyOrExpr(resolveForecastAgencies(agency));
        if (officeAgencyExpr) q = q.or(officeAgencyExpr);
      }
      if (naics) {
        const codes = naics.split(',').map(c => c.trim()).filter(Boolean);
        if (codes.length) {
          // <=4 digits = prefix (sector), 6 = exact — same rule as the map.
          q = q.or(codes.map(c => c.length >= 6 ? `naics_code.eq.${c}` : `naics_code.like.${c}%`).join(','));
        }
      }
      if (office) {
        const terms = office.split(',').map(t => t.trim()).filter(Boolean);
        const cl = terms.flatMap(t => [`contracting_office.ilike.%${t}%`, `program_office.ilike.%${t}%`]);
        if (cl.length) q = q.or(cl.join(','));
      }
      // Page past PostgREST's silent 1,000-row cap — a partial read would
      // silently under-rank the biggest offices.
      type Row = {
        contracting_office: string | null; program_office: string | null; source_agency: string | null;
        naics_code: string | null; estimated_value_max: number | null; fiscal_year: string | null; pop_state: string | null;
      };
      const rows: Row[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await q.range(from, from + 999);
        if (error) throw new Error(`office rollup: ${error.message}`);
        if (!data?.length) break;
        rows.push(...(data as Row[]));
        if (data.length < 1000) break;
      }

      const byOffice = new Map<string, {
        office: string; agency: string; forecasts: number; value: number;
        naics: Set<string>; states: Set<string>; fys: Set<string>;
      }>();
      for (const r of rows) {
        const key = String(r.contracting_office || '').trim();
        if (!key) continue;
        const e = byOffice.get(key) || {
          office: key, agency: String(r.source_agency || ''), forecasts: 0, value: 0,
          naics: new Set<string>(), states: new Set<string>(), fys: new Set<string>(),
        };
        e.forecasts++;
        e.value += Number(r.estimated_value_max || 0);
        if (r.naics_code) e.naics.add(String(r.naics_code));
        if (r.pop_state) e.states.add(String(r.pop_state));
        if (r.fiscal_year) e.fys.add(String(r.fiscal_year));
        byOffice.set(key, e);
      }

      const offices = [...byOffice.values()]
        .map(o => ({
          office: o.office,
          agency: o.agency,
          forecasts: o.forecasts,
          totalValue: o.value,
          naicsVariety: o.naics.size,
          states: [...o.states].sort().slice(0, 6),
          fiscalYears: [...o.fys].sort(),
        }))
        // Rank by COUNT then value: a single $2B forecast is one shot, whereas a
        // command with 165 of them is a repeatable relationship — which is the
        // whole point of targeting an office rather than an agency.
        .sort((a, b) => b.forecasts - a.forecasts || b.totalValue - a.totalValue)
        .slice(0, limit);

      return NextResponse.json({
        success: true,
        mode: 'offices',
        count: offices.length,
        totalOffices: byOffice.size,
        totalForecasts: rows.length,
        filters: { agency: agency || null, naics: naics || null, office: office || null },
        offices,
      });
    }

    // Mode: Coverage dashboard
    if (mode === 'coverage') {
      if (!isAdmin) {
        return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
      }

      // `forecast_coverage_dashboard` DOES NOT EXIST (verified live 2026-08-23:
      // count=null, HTTP 204, error=null — the signature of a missing relation). This route
      // therefore reported `totalSources: 0, estimatedSpendCoverage: "0.0%", gap: "80.0%"`
      // with `success: true` — a FABRICATED admin measurement, not an empty one.
      // The real table is `forecast_sources` (3 active sources), which the byAgency branch
      // below already reads. Bug Prevention Rule #11: null is UNKNOWN, never zero.
      const { data: coverage, error: coverageErr } = await supabase
        .from('forecast_sources')
        // truncation-ok: forecast_sources is an 11-row CONFIG table (measured 2026-08-23);
        // one row per agency source, capped by the number of agencies we ingest.
        .select('agency_code, total_records, estimated_spend_coverage, is_active')
        .order('estimated_spend_coverage', { ascending: false });

      if (coverageErr || coverage === null) {
        return NextResponse.json({
          success: false,
          mode: 'coverage',
          error: 'Forecast coverage is unavailable — refusing to report 0% as if it were measured.',
          details: coverageErr?.message ?? 'coverage source returned no rows and no error',
        }, { status: 503 });
      }

      const totalCoverage = coverage.reduce((sum, s) => sum + (s.estimated_spend_coverage || 0), 0);
      const activeSources = coverage.filter(s => s.is_active);
      const totalRecords = coverage.reduce((sum, s) => sum + (s.total_records || 0), 0);

      return NextResponse.json({
        success: true,
        mode: 'coverage',
        summary: {
          totalSources: coverage.length,
          activeSources: activeSources.length,
          totalRecords,
          estimatedSpendCoverage: `${totalCoverage.toFixed(1)}%`,
          targetCoverage: '80%',
          gap: `${(80 - totalCoverage).toFixed(1)}%`,
        },
        sources: coverage,
        phases: {
          phase1: { status: 'active', sources: ['DOE', 'NASA', 'DOJ'], coverage: '9%' },
          phase2: { status: 'planned', sources: ['GSA'], coverage: '+8%' },
          phase3: { status: 'planned', sources: ['VA', 'DHS', 'HHS', 'Treasury'], coverage: '+32%' },
          phase4: { status: 'planned', sources: ['DOD'], coverage: '+40%' },
        },
        timing: `${Date.now() - startTime}ms`,
      });
    }

    // Mode: Source health
    if (mode === 'sources') {
      if (!isAdmin) {
        return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
      }

      const { data: sources } = await supabase
        .from('forecast_sources')
        .select('*')
        .order('estimated_spend_coverage', { ascending: false });

      const { data: recentSyncs } = await supabase
        .from('forecast_sync_runs')
        .select('*')
        .order('started_at', { ascending: false })
        .limit(20);

      return NextResponse.json({
        success: true,
        mode: 'sources',
        sources,
        recentSyncs,
        timing: `${Date.now() - startTime}ms`,
      });
    }

    // Build query (authentication already verified at top of handler)
    let query = supabase
      .from('agency_forecasts')
      .select('*', { count: 'exact' });

    // Apply filters
    if (naics) {
      const naicsTerms = naics.split(/[, ]+/).map(term => term.trim()).filter(Boolean);
      // Support both exact and prefix matching
      if (naicsTerms.length > 1) {
        query = query.or(naicsTerms.map(term => (
          term.length <= 4 ? `naics_code.ilike.${term}%` : `naics_code.eq.${term}`
        )).join(','));
      } else if (naicsTerms[0]) {
        const term = naicsTerms[0];
        if (term.length <= 4) {
          query = query.ilike('naics_code', `${term}%`);
        } else {
          query = query.eq('naics_code', term);
        }
      }
    }

    if (agency) {
      // Shared forecast agency identity (audit 2026-09-14) — exact `source_agency.in.(…)`, never a
      // substring. Same resolver as the map, MCP and the saved-search alerts, so "DoD"/"Army"
      // resolve here too and "EPA" can no longer match "d-EPA-rtment".
      const agencyExpr = forecastAgencyOrExpr(resolveForecastAgencies(agency));
      if (agencyExpr) query = query.or(agencyExpr);
    }

    // OFFICE filter — the grain that actually matches how buying works (Eric).
    // Agency-level is too coarse to act on: "DHS" is 993 forecasts across 62
    // offices, but USCG/SFLC alone is 165 forecasts worth $1.01B in FY26-28.
    // A contractor sells to an OFFICE, not to a department.
    //
    // Matches contracting_office OR program_office: which one carries the
    // recognisable command varies by source agency (ONR files it under a bare
    // DoDAAC "N00014", USCG under "USCG/SFLC"), and a user typing "SFLC"
    // should find it either way.
    if (office) {
      const officeTerms = office.split(',').map(t => t.trim()).filter(Boolean);
      const clauses = officeTerms.flatMap(t => [
        `contracting_office.ilike.%${t}%`,
        `program_office.ilike.%${t}%`,
      ]);
      if (clauses.length) query = query.or(clauses.join(','));
    }

    if (state) {
      // pop_state holds FULL names ("FLORIDA"), but the UI may send a 2-letter code.
      // Map 2-letter → full name so the ilike matches; pass through full names as-is.
      const STATE_NAMES: Record<string, string> = {
        AL: 'ALABAMA', AK: 'ALASKA', AZ: 'ARIZONA', AR: 'ARKANSAS', CA: 'CALIFORNIA',
        CO: 'COLORADO', CT: 'CONNECTICUT', DE: 'DELAWARE', FL: 'FLORIDA', GA: 'GEORGIA',
        HI: 'HAWAII', ID: 'IDAHO', IL: 'ILLINOIS', IN: 'INDIANA', IA: 'IOWA', KS: 'KANSAS',
        KY: 'KENTUCKY', LA: 'LOUISIANA', ME: 'MAINE', MD: 'MARYLAND', MA: 'MASSACHUSETTS',
        MI: 'MICHIGAN', MN: 'MINNESOTA', MS: 'MISSISSIPPI', MO: 'MISSOURI', MT: 'MONTANA',
        NE: 'NEBRASKA', NV: 'NEVADA', NH: 'NEW HAMPSHIRE', NJ: 'NEW JERSEY', NM: 'NEW MEXICO',
        NY: 'NEW YORK', NC: 'NORTH CAROLINA', ND: 'NORTH DAKOTA', OH: 'OHIO', OK: 'OKLAHOMA',
        OR: 'OREGON', PA: 'PENNSYLVANIA', RI: 'RHODE ISLAND', SC: 'SOUTH CAROLINA',
        SD: 'SOUTH DAKOTA', TN: 'TENNESSEE', TX: 'TEXAS', UT: 'UTAH', VT: 'VERMONT',
        VA: 'VIRGINIA', WA: 'WASHINGTON', WV: 'WEST VIRGINIA', WI: 'WISCONSIN', WY: 'WYOMING',
        DC: 'DISTRICT OF COLUMBIA',
      };
      // Accept a comma-separated list so a multi-state profile (e.g. "FL,GA,SC")
      // scopes forecasts to ALL of them, not just the first — OR'd together.
      const terms = state.split(',')
        .map((x) => x.trim().toUpperCase())
        .filter(Boolean)
        .map((s) => (s.length === 2 && STATE_NAMES[s] ? STATE_NAMES[s] : s));
      if (terms.length === 1) {
        query = query.ilike('pop_state', `%${terms[0]}%`);
      } else if (terms.length > 1) {
        query = query.or(terms.map((t) => `pop_state.ilike.%${t}%`).join(','));
      }
    }

    if (setAside) {
      query = query.ilike('set_aside_type', `%${setAside}%`);
    }

    if (fiscalYear) {
      const fy = fiscalYear.toUpperCase().startsWith('FY') ? fiscalYear : `FY${fiscalYear}`;
      query = query.ilike('fiscal_year', `%${fy}%`);
    }

    if (search) {
      query = query.or(`title.ilike.%${search}%,description.ilike.%${search}%`);
    }

    // If no filters, return summary stats
    if (!naics && !agency && !state && !setAside && !fiscalYear && !search) {
      // Get summary stats
      const { count: totalCount } = await supabase
        .from('agency_forecasts')
        .select('*', { count: 'exact', head: true });

      // Get counts by agency - paginate through all records to get accurate counts
      const agencyCounts: Record<string, number> = {};
      let agencyOffset = 0;
      const agencyPageSize = 1000;
      while (true) {
        const { data: agencyPage } = await supabase
          .from('agency_forecasts')
          .select('source_agency')
          .range(agencyOffset, agencyOffset + agencyPageSize - 1);

        if (!agencyPage || agencyPage.length === 0) break;

        agencyPage.forEach(row => {
          agencyCounts[row.source_agency] = (agencyCounts[row.source_agency] || 0) + 1;
        });

        if (agencyPage.length < agencyPageSize) break;
        agencyOffset += agencyPageSize;
      }

      const byAgency = Object.entries(agencyCounts)
        .map(([agency, count]) => ({ agency, count }))
        .sort((a, b) => b.count - a.count);

      // Get top NAICS codes
      // `forecasts_by_naics` DOES NOT EXIST (count=null / HTTP 204 / no error, verified
      // 2026-08-23), so `topNaics` was ALWAYS null and the field silently rendered empty.
      // Count the real column from `agency_forecasts` instead, paginated exactly like the
      // agency tally above — same table, same pattern, a number we actually measured.
      const naicsCounts: Record<string, number> = {};
      let naicsOffset = 0;
      while (true) {
        const { data: naicsPage } = await supabase
          .from('agency_forecasts')
          .select('naics_code')
          .range(naicsOffset, naicsOffset + agencyPageSize - 1);
        if (!naicsPage || naicsPage.length === 0) break;
        naicsPage.forEach((row: { naics_code: string | null }) => {
          if (row.naics_code) naicsCounts[row.naics_code] = (naicsCounts[row.naics_code] || 0) + 1;
        });
        if (naicsPage.length < agencyPageSize) break;
        naicsOffset += agencyPageSize;
      }
      const topNaics = Object.entries(naicsCounts)
        .map(([naics_code, count]) => ({ naics_code, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10);

      // Get coverage from forecast_sources (the actual table)
      const { data: coverage, error: coverageErr } = await supabase
        .from('forecast_sources')
        // truncation-ok: forecast_sources is an 11-row CONFIG table (measured 2026-08-23);
        // one row per agency source, capped by the number of agencies we ingest.
        .select('agency_code, total_records, estimated_spend_coverage, is_active')
        .eq('is_active', true);
      if (coverageErr) console.error('[forecasts] coverage query error:', coverageErr.message);

      // If no active sources in forecast_sources, count directly from byAgency
      const activeSources = coverage?.length || byAgency.length;
      const totalCoverage = coverage?.reduce((sum, s) => sum + (s.estimated_spend_coverage || 0), 0) || 0;

      // DoD has 0 formal forecasts, so the default "All agencies" view showed
      // nothing for the biggest buyer (Eric QA 2026-06-05). Surface recent DoD
      // early signals (SAM Sources Sought / RFIs) here too, so they appear on
      // the landing view — labeled as early signals, with decoded offices.
      const dodaacNames = await loadDodaacNames();
      const since = new Date(Date.now() - 180 * 86400000).toISOString();
      const { data: sigData, error: sigErr } = await supabase
        .from('sam_opportunities')
        .select('solicitation_number, title, description, naics_code, department, office, posted_date, response_deadline, set_aside_description, notice_type')
        .ilike('department', '%defense%')
        .in('notice_type', ['Sources Sought', 'Special Notice', 'Presolicitation'])
        .gte('posted_date', since)
        .order('posted_date', { ascending: false })
        .limit(40);
      if (sigErr) console.error('[forecasts] dod signals sam query error:', sigErr.message);
      const defaultDodSignals = (sigData || []).map((s) => ({
        id: `sam:${s.solicitation_number}`,
        title: s.title,
        description: String(s.description || '').substring(0, 200),
        agency: 'Department of Defense',
        department: s.department,
        office: formatDodaacOffice(String(s.solicitation_number || ''), dodaacNames) || s.office || null,
        naics: s.naics_code,
        setAside: s.set_aside_description,
        status: 'early_signal',
        lastSynced: s.posted_date,
        signalType: 'dod_early_signal' as const,
        noticeType: s.notice_type,
        solicitationNumber: s.solicitation_number,
        responseDeadline: s.response_deadline,
      }));

      return NextResponse.json({
        success: true,
        summary: {
          totalForecasts: totalCount || 0,
          activeSources,
          estimatedSpendCoverage: `${totalCoverage.toFixed(1)}%`,
        },
        byAgency,
        forecasts: defaultDodSignals,
        dodEarlySignalCount: defaultDodSignals.length,
        topNaics: topNaics || [],
        coverage: coverage || [],
        usage: {
          endpoints: [
            'GET /api/forecasts?naics=541512',
            'GET /api/forecasts?agency=DOE',
            'GET /api/forecasts?state=FL',
            'GET /api/forecasts?setAside=8(a)',
            'GET /api/forecasts?search=cybersecurity',
            'GET /api/forecasts?mode=coverage',
          ],
          filters: {
            naics: '4-6 digit NAICS code (prefix matching for 4 digits)',
            agency: 'Source agency code (DOE, NASA, DOJ, etc.)',
            state: 'Place of performance state code',
            setAside: 'Set-aside type (8(a), SDVOSB, WOSB, HUBZone, etc.)',
            fiscalYear: 'Fiscal year (FY2026 or 2026)',
            search: 'Full text search in title/description',
          },
          adminOnly: [
            'GET /api/forecasts?mode=coverage&password=xxx',
            'GET /api/forecasts?mode=sources&password=xxx',
            'GET /api/forecasts?naics=541512&password=xxx',
          ],
        },
        timing: `${Date.now() - startTime}ms`,
      });
    }

    // Execute query with pagination
    query = query
      .order('anticipated_award_date', { ascending: true, nullsFirst: false })
      .range(offset, offset + limit - 1);

    const { data: forecasts, count, error } = await query;

    if (error) {
      throw new Error(error.message);
    }

    // DoD EARLY SIGNALS (Option B, docs/PRD-dod-forecast-coverage.md): the
    // agency_forecasts table has ZERO DoD rows, but DoD posts Sources Sought /
    // RFIs / Special Notices on SAM 6-12 months pre-RFP — real forward signal
    // we already ingest in sam_opportunities. Surface those in the forecast
    // feed when DoD is in scope, clearly labeled as "early signal" (not a
    // formal LRAF). Honest interim until component scrapers land (Option A).
    // DoD early signals come from sam_opportunities, which lacks clean pop_state /
    // set_aside_type fields — so we CANNOT honor a state or set-aside filter on them.
    // When the user has set either filter, skip the injection entirely rather than
    // pollute the results with unfiltered DoD signals (the bug the harness caught:
    // state=ZZ returned 60 unfiltered DoD signals, making a no-match look like 60 hits).
    const dodInScope = !state && !setAside && (
      !agency
      || agency.toLowerCase().includes('def')
      || agency.toLowerCase().includes('dod')
      || agency.toLowerCase().includes('army')
      || agency.toLowerCase().includes('navy')
      || agency.toLowerCase().includes('air force')
    );
    // Lookback window for DoD early signals (how far back the Sources Sought
    // can have been POSTED). Default 180d; ?lookbackDays= overrides. We also
    // include items with no/expired deadline when within the window so a useful
    // early signal isn't dropped just because its short response window closed.
    const lookbackDays = Math.min(Math.max(parseInt(searchParams.get('lookbackDays') || '180', 10) || 180, 30), 730);
    let dodSignals: Array<Record<string, unknown>> = [];
    // Office names for DoDAAC codes (directory table) — so forecast offices read
    // "10th Contracting Squadron", not "FA7000".
    const dodaacNames = dodInScope ? await loadDodaacNames() : new Map<string, string>();
    if (dodInScope) {
      const since = new Date(Date.now() - lookbackDays * 86400000).toISOString();
      let sig = supabase
        .from('sam_opportunities')
        .select('solicitation_number, title, description, naics_code, department, office, posted_date, response_deadline, set_aside_description, notice_type')
        .ilike('department', '%defense%')
        .in('notice_type', ['Sources Sought', 'Special Notice', 'Presolicitation'])
        .gte('posted_date', since)
        .order('posted_date', { ascending: false })
        .limit(60);
      if (naics) {
        const term = naics.split(/[, ]+/)[0].trim();
        sig = term.length <= 4 ? sig.ilike('naics_code', `${term}%`) : sig.eq('naics_code', term);
      }
      if (search) sig = sig.or(`title.ilike.%${search}%,description.ilike.%${search}%`);
      const { data: sigData } = await sig;
      dodSignals = sigData || [];

      // RELEASE DETECTION (Eric: "how do we know if they let out the
      // solicitation?"): a Sources Sought whose RFP already dropped shows up
      // again under the SAME solicitation_number as a Solicitation / Combined /
      // Award. Flag those so the user knows the stage — still pre-RFP (shape it)
      // vs already released (go bid). One batched lookup, not N+1.
      const solNums = dodSignals.map(s => s.solicitation_number).filter(Boolean) as string[];
      if (solNums.length > 0) {
        const { data: followOns, error: followOnsErr } = await supabase
          .from('sam_opportunities')
          // truncation-ok: .in(solNums) bounded by the DoD-signal batch above, never a scan of
          // the 178,436-row sam_opportunities table.
          .select('solicitation_number, notice_type')
          .in('solicitation_number', solNums)
          .in('notice_type', ['Solicitation', 'Combined Synopsis/Solicitation', 'Award Notice']);
        if (followOnsErr) console.error('[forecasts] follow-on sam query error:', followOnsErr.message);
        const released = new Map<string, string>();
        for (const f of (followOns || []) as { solicitation_number: string; notice_type: string }[]) {
          released.set(f.solicitation_number, f.notice_type);
        }
        dodSignals = dodSignals.map(s => ({
          ...s,
          rfpReleased: released.has(s.solicitation_number as string),
          rfpStage: released.get(s.solicitation_number as string) || null,
        }));
      }
    }

    // Real buyer work-words per NAICS (naics_vocabulary) — one lookup per distinct
    // code across this page's forecasts + DoD signals (in-process cached), attached
    // as `vocab` so each forecast card shows what the code actually means. Fails
    // soft: any lookup error → no terms for that code.
    const forecastCodes = Array.from(new Set([
      ...(forecasts || []).map((f: { naics_code?: string }) => String(f.naics_code || '').trim()),
      ...dodSignals.map((s) => String((s as { naics_code?: string }).naics_code || '').trim()),
    ].filter(Boolean)));
    const vocabByCode = new Map<string, string[]>();
    await Promise.all(forecastCodes.map(async (code) => {
      const terms = await getVocabulary(code, { limit: 5 }).catch(() => []);
      vocabByCode.set(code, terms.map((t) => t.term));
    }));
    const vocabFor = (code: string | null | undefined) => vocabByCode.get(String(code || '').trim()) || [];

    // Build response
    const listDiscovery = forecastListDiscovery(searchParams);
    const listTotal = forecastListTotal(count, listDiscovery?.coverage);
    // Demand for forecast data we do not hold (docs/PLAN-data-coverage-loop.md). Fire-and-forget: never awaited.
    // First page only: paging through one search is one demand signal, not one per page.
    if (offset === 0) void logCoverageGaps('forecast', 'api_forecasts', listDiscovery?.coverage_gaps, undefined, forecasts?.length ?? null);
    const response = {
      success: true,
      query: {
        naics,
        agency,
        state,
        setAside,
        fiscalYear,
        search,
      },
      // #1673: a count that did not come back is UNKNOWN (null), never 0, and so is the count for a buyer whose
      // forecast coverage is unestablished (the query "succeeds" with 0, but nothing was measured). hasMore then falls
      // back to "a full page".
      pagination: {
        total: listTotal,
        limit,
        offset,
        hasMore: typeof listTotal === 'number' ? listTotal > offset + limit : (forecasts?.length ?? 0) >= limit,
      },
      // #1673: the canonical Forecast coverage for this request (the SAME block the Maps Forecast horizon and MCP
      // read). coverage 'unestablished' = no requested buyer has a forecast publisher we hold: an empty list is a
      // coverage gap, not a measured zero. 'partial' names the uncovered buyers in coverage_gaps. Additive: the rows
      // above are unchanged.
      discovery: listDiscovery,
      forecasts: [
        ...(forecasts?.map(f => ({
          id: f.id,
          title: f.title,
          description: f.description?.substring(0, 200),
          agency: f.source_agency,
          department: f.department,
          office: f.contracting_office || f.program_office,
          naics: f.naics_code,
          naicsDescription: f.naics_description,
          psc: f.psc_code,
          fiscalYear: f.fiscal_year,
          quarter: f.anticipated_quarter,
          awardDate: f.anticipated_award_date,
          valueMin: f.estimated_value_min,
          valueMax: f.estimated_value_max,
          valueRange: f.estimated_value_range,
          setAside: f.set_aside_type,
          contractType: f.contract_type,
          incumbent: f.incumbent_name,
          state: f.pop_state,
          status: f.status,
          contact: isAdmin && f.poc_email ? { name: f.poc_name, email: f.poc_email } : null,
          lastSynced: f.last_synced_at,
          signalType: 'forecast' as const,
          vocab: vocabFor(f.naics_code),
        })) || []),
        // DoD early signals from SAM, mapped into the same shape + flagged.
        ...dodSignals.map(s => ({
          id: `sam:${s.solicitation_number}`,
          title: s.title,
          description: String(s.description || '').substring(0, 200),
          agency: 'Department of Defense',
          department: s.department,
          // Use the DoDAAC-decoded office when the solicitation # allows it.
          office: formatDodaacOffice(String(s.solicitation_number || ''), dodaacNames) || s.office || null,
          naics: s.naics_code,
          naicsDescription: null,
          psc: null,
          fiscalYear: null,
          quarter: null,
          awardDate: null,
          valueMin: null,
          valueMax: null,
          valueRange: null,
          setAside: s.set_aside_description,
          contractType: null,
          incumbent: null,
          state: null,
          status: 'early_signal',
          contact: null,
          lastSynced: s.posted_date,
          // Label so the UI can distinguish a real LRAF forecast from an early
          // SAM signal (Sources Sought / Special Notice).
          signalType: 'dod_early_signal' as const,
          noticeType: s.notice_type,
          solicitationNumber: s.solicitation_number,
          responseDeadline: s.response_deadline,
          rfpReleased: !!s.rfpReleased,
          rfpStage: s.rfpStage || null,
          vocab: vocabFor((s as { naics_code?: string }).naics_code),
        })),
      ],
      dodEarlySignalCount: dodSignals.length,
      timing: `${Date.now() - startTime}ms`,
    };

    // Add aggregations for filtered results
    if (forecasts && forecasts.length > 0) {
      const setAsideCounts: Record<string, number> = {};
      const agencyCounts: Record<string, number> = {};
      let totalValueMin = 0;
      let totalValueMax = 0;

      forecasts.forEach(f => {
        if (f.set_aside_type) {
          setAsideCounts[f.set_aside_type] = (setAsideCounts[f.set_aside_type] || 0) + 1;
        }
        agencyCounts[f.source_agency] = (agencyCounts[f.source_agency] || 0) + 1;
        if (f.estimated_value_min) totalValueMin += f.estimated_value_min;
        if (f.estimated_value_max) totalValueMax += f.estimated_value_max;
      });

      Object.assign(response, {
        aggregations: {
          bySetAside: Object.entries(setAsideCounts)
            .map(([type, count]) => ({ type, count }))
            .sort((a, b) => b.count - a.count),
          byAgency: Object.entries(agencyCounts)
            .map(([agency, count]) => ({ agency, count }))
            .sort((a, b) => b.count - a.count),
          estimatedValueRange: {
            min: totalValueMin,
            max: totalValueMax,
            formatted: `$${(totalValueMin / 1e6).toFixed(1)}M - $${(totalValueMax / 1e6).toFixed(1)}M`,
          },
        },
      });
    }

    // Snapshot the default user-facing forecast view for graceful degradation.
    // Only the main list mode (not admin/coverage/sources sub-modes) is cached.
    if (mode !== 'coverage' && mode !== 'sources') {
      saveSnapshot(forecastsSnapshotKey(searchParams), response as Record<string, unknown>).catch(() => {});
      return NextResponse.json({ ...response, ...freshMeta() });
    }
    return NextResponse.json(response);

  } catch (error) {
    console.error('Forecast API error:', error);

    // If the DB is unreachable (not an app bug), serve the last-good snapshot
    // with an "as of {time}" banner instead of a dead 500 panel.
    if (isUpstreamOutage(error) && mode !== 'coverage' && mode !== 'sources') {
      try {
        const snap = await readSnapshot<Record<string, unknown>>(forecastsSnapshotKey(searchParams));
        if (snap) {
          return NextResponse.json({ ...snap.data, ...degradedMeta(snap.savedAt) });
        }
      } catch { /* fall through to 500 */ }
    }

    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        timing: `${Date.now() - startTime}ms`,
      },
      { status: 500 }
    );
  }
}

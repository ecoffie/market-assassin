/**
 * /api/cron/saved-search-alerts — the Opportunity Map "Save search" alert dispatcher.
 *
 * For each ENABLED saved search due today, re-run its saved filter set against fresh
 * active opportunities (via the SHARED applyMapFilters — identical to what the user saw
 * on the map), diff against last_seen_notice_ids, and email the NEW matches. Stamps
 * last_alerted_at + the seen ids so nothing double-sends. Pages due rows in
 * bounded batches inside one invocation until the day's audience is drained
 * or a time/row ceiling below the 290s timeout is hit. Leftover backlog is
 * reported as partial/error — never success.
 *
 * FORECASTS (Eric, 2026-08-02: "you should be able to see any new forecast that surfaces
 * that you might have missed"). A saved search with the forecast horizon on also diffs
 * agency_forecasts. Two things make this the important half:
 *
 *   1. 14,389 of 33,075 forecasts have NO coordinate — the agency said "TBD" or
 *      "VENDOR'S FACILITY", or published no place field at all — so they can never appear
 *      on the map. This alert is the only PUSH channel that reaches them.
 *   2. Forecasts are the earliest signal in the cycle (6-18mo upstream of a solicitation)
 *      and had no proactive path at all: chat, MCP and the market report are all PULL, so
 *      a user only found a forecast if they already suspected it existed.
 *
 * NEW-RECORD ONLY, deliberately. Field-change alerts ("TBD → Q2 FY26", set-aside decided)
 * are the obvious follow-up, and the enterprise pattern is to make those opt-in and narrow
 * — Salesforce caps field-history tracking at 20 fields per object precisely because
 * unbounded change alerts get muted. Ship the id-diff first, tune changes against real
 * volume later.
 *
 * FORECAST ENGINE (2026-09-23). The Forecast half has two engines:
 *   legacy    — applyForecastFilters over q/naics/agency/state (the pre-migration semantics). DEFAULT.
 *   canonical — the canonical Discovery plan through src/lib/saved-searches/forecast-discovery.ts, the
 *               SAME request→plan builder the Maps Forecast horizon uses. Carries coverage: an
 *               unavailable publisher is never a zero, a partial list names what was not measured.
 * canonical runs only when SAVED_SEARCH_FORECAST_CANONICAL is exactly 'true', or read-only under
 * ?mode=preview&forecastEngine=canonical. Both engines share decideSavedSearchAlert (dedupe/new-record
 * rules unchanged). Open is unchanged by either.
 *
 * Registered as a cron_jobs row (dispatcher-fired) — NOT vercel.json.
 * ?mode=preview lists what WOULD send without sending. ?limit=N caps each
 * fetch page, not the day's work.
 */
import { NextRequest, NextResponse } from 'next/server';
import { loadProfileBoundary, readProfileScopeRow, type LoadedBoundary } from '@/lib/opportunities/profile-agency-boundary';
import { createClient } from '@supabase/supabase-js';
import { multiVal } from '@/lib/opportunities/map-filters';
import { openEngineChanged, resolveOpenEngine, savedSearchOpenEvaluation, savedSearchUsesAgencyBoundary, type SavedSearchOpenEngine } from '@/lib/saved-searches/open-evaluator';
import { sendEmail } from '@/lib/send-email';
import { savedSearchWantsOpen } from '@/lib/saved-searches/alert-scope';
import type { SavedSearchMode } from '@/lib/saved-searches/constants';
import { claimSend, releaseClaim, saveEvaluation } from '@/lib/saved-searches/send-claim';
import { buildEmail } from '@/lib/alerts/saved-search-email';
import { applyForecastFilters } from '@/lib/opportunities/map-data';
import { toAlertRow, type ForecastRowForAlert } from '@/lib/alerts/forecast-alert-row';
import { cronOutcomeHttpStatus, reportCronOutcome } from '@/lib/cron-self-report';
import {
  forecastCoverageNotice,
  resolveForecastEngine,
  type ForecastEngine,
  type ForecastHorizonOutcome,
} from '@/lib/saved-searches/forecast-discovery';
import { decideSavedSearchAlert } from '@/lib/saved-searches/alert-decision';
import { hierarchyFilterLimitations } from '@/lib/opportunities/hierarchy-sub-agency';
import {
  evaluateForecastWatermark,
  readForecastSnapshot,
  readPublisherFloors,
  stateFromRow,
  stateToColumns,
} from '@/lib/saved-searches/forecast-watermark';
import {
  SAVED_SEARCH_ALERT_BATCH_SIZE,
  SAVED_SEARCH_ALERT_ROW_CEILING,
  SAVED_SEARCH_ALERT_TIME_BUDGET_MS,
  runSavedSearchAlertDrain,
  classifySendBlock,
  type SavedSearchAlertDueRow,
  type SavedSearchAlertEvalCounts,
} from '@/lib/saved-searches/alert-drain';
import { dueSavedSearchFrequenciesAt, isSavedSearchDueAt } from '@/lib/saved-searches';
import { storedNaicsValidity } from '@/lib/saved-searches/stored-naics';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function sb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

const PIN_COLS = 'notice_id, title, department, naics_code, set_aside_code, notice_type, posted_date, response_deadline, ui_link, solicitation_number, pop_state, pop_city';

const FORECAST_COLS = 'external_id, title, source_agency, department, contracting_office, naics_code, '
  + 'set_aside_type, fiscal_year, anticipated_quarter, anticipated_award_date, solicitation_date, '
  + 'estimated_value_max, estimated_value_range, pop_city, pop_state, last_synced_at';

const MINDY_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://getmindy.ai';
const JOB_NAME = 'saved-search-alerts';
const DUE_SELECT =
  'id, user_email, name, mode, filters, alert_frequency, last_seen_notice_ids, total_alerts_sent, last_alerted_at';
// The watermark columns exist only after 20260924_saved_search_forecast_watermark.sql; the legacy engine
// never selects them, so deploying this code before the migration cannot break the legacy cron.
const DUE_SELECT_CANONICAL = `${DUE_SELECT}, forecast_seen_through, forecast_gap_since, forecast_pending, forecast_alert_claim_until`;
/**
 * Open-engine state (20261114_saved_search_open_engine.sql). Selected only when the column exists, so this
 * code can deploy before the migration: the legacy Open engine runs exactly as before without it.
 */
const OPEN_ENGINE_COL = 'open_engine';
type OpenEngineColumn = 'present' | 'absent' | 'unknown';

/**
 * EMERGENCY-ROLLBACK SAFETY. Whether the watermark columns exist decides what the LEGACY engine may do:
 *   absent  — migration never applied: legacy behaves exactly as before.
 *   present — legacy NEVER delivers Forecasts for a search the canonical engine has measured
 *             (forecast_seen_through set). Its shared seen list is Open-only by then, so legacy Forecast
 *             delivery would re-alert its whole 200-row window as "new". Open continues; Forecast state is
 *             left untouched, so turning canonical back on resumes from the stored watermark.
 *   unknown — the probe failed for another reason: fail SAFE, no legacy Forecast delivery this invocation.
 */
export type WatermarkColumns = 'absent' | 'present' | 'unknown';

/**
 * Does this saved search want FORECASTS?
 *
 * The map's horizon chips (open / recompete / forecast) drive what the user is
 * looking at, and a saved search records them in `filters.horizons`. A search
 * saved BEFORE horizons were captured has no such key — those stay open-only,
 * which is what their owner saw when they saved it. Never opt an existing
 * search into a new corpus retroactively; that is a surprise alert, not a
 * feature.
 */
function forecastFilterUnsupported(s: SavedSearch): boolean {
  return hierarchyFilterLimitations((s.filters || {}) as Record<string, unknown>, ['forecast']).length > 0;
}

function wantsForecasts(s: SavedSearch): boolean {
  const h = (s.filters as Record<string, unknown>)?.horizons;
  if (h && typeof h === 'object') return (h as Record<string, unknown>).forecast === true;
  return s.mode === 'forecast';
}

/**
 * A stored filter value as the string applyForecastFilters expects.
 *
 * Saved searches written by the MCP/agent path store lists as JSON ARRAYS (`naics: ['492110', …]`), while
 * the map stores comma-separated strings. applyForecastFilters calls `.trim()`, so an array threw, the whole
 * search was reported as forecast_query_failed and never stamped (bcfb5381, every Monday from 2026-10-19).
 * The Open half already accepts both shapes. Strings pass through UNCHANGED, so existing searches keep their
 * exact semantics. An array is joined via multiVal, so it builds the same query as its comma-separated twin.
 * Any other shape becomes "no filter on that field" rather than a throw (same rule as multiVal).
 */
function forecastFilterValue(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return multiVal(v).join(',') || null;
  return null;
}

/**
 * Forecast rows matching a saved search's filters.
 *
 * ⚠️ NO map_lat FILTER. This is the whole point: 14,389 of 33,075 forecasts
 * have no coordinate (the agency said "TBD"/"VENDOR'S FACILITY", or published
 * no place field), so they can never appear on the map. The alert is the only
 * PUSH channel that can reach them — filtering on coordinates here would
 * recreate the exact blind spot this is meant to close.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchForecastMatches(db: any, s: SavedSearch): Promise<ForecastRowForAlert[]> {
  const f = (s.filters || {}) as Record<string, unknown>;
  let q = db.from('agency_forecasts').select(FORECAST_COLS).limit(200);
  q = applyForecastFilters(q, {
    q: forecastFilterValue(f.q), naics: forecastFilterValue(f.naics),
    agency: forecastFilterValue(f.agency), state: forecastFilterValue(f.state),
  });
  const { data, error } = await q.order('last_synced_at', { ascending: false });
  if (error) {
    console.error('[saved-search-alerts] forecast query failed:', error.message);
    throw new Error('forecast_query_failed');
  }
  return (data || []) as ForecastRowForAlert[];
}

type SavedSearch = SavedSearchAlertDueRow;

type PreviewRow = {
  email: string;
  name: string;
  newCount: number;
  forecastEngine?: ForecastEngine;
  forecastCoverage?: string;
  coverageNotices?: string[];
  openNewCount?: number;
  forecastNewCount?: number;
  /** Open evaluator that produced this row's matches, and whether this run re-baselines on an engine change. */
  openEngine?: SavedSearchOpenEngine;
  openEngineTransition?: boolean;
  openMatches?: number;
  forecastWatermarkBefore?: string | null;
  forecastWatermarkAfter?: string | null;
  forecastInProgress?: number;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function stampSearchEvaluation(db: any, id: string, updates: Record<string, unknown>): Promise<boolean> {
  const { error } = await db
    .from('saved_searches')
    .update({
      ...updates,
      last_alerted_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);
  return !error;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyDueSavedSearchScope(q: any, dueFrequencies: readonly string[], excludeIds: readonly string[]) {
  q = q
    .eq('alerts_enabled', true)
    // ⚠️ DEFENCE IN DEPTH. An anonymous map watch is stored with
    // alerts_enabled=false and can only become alertable through a VERIFIED
    // claim, which replaces the anon id with the session's real account. This
    // predicate is the second lock: even if a row were ever written or migrated
    // with alerts_enabled wrongly true, an `anon:<uuid>` owner is not an email
    // address and must never enter an email send.
    .not('user_email', 'like', 'anon:%')
    .eq('mode', 'open')
    .in('alert_frequency', [...dueFrequencies]);
  if (excludeIds.length > 0) {
    q = q.not('id', 'in', `(${excludeIds.join(',')})`);
  }
  return q;
}

function fetchDueSavedSearchBatch(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  dueFrequencies: readonly string[],
  excludeIds: readonly string[],
  limit: number,
  select: string = DUE_SELECT,
) {
  return applyDueSavedSearchScope(
    db.from('saved_searches').select(select).limit(limit),
    dueFrequencies,
    excludeIds,
  )
    .order('last_alerted_at', { ascending: true, nullsFirst: true })
    .order('id', { ascending: true });
}

function countDueSavedSearches(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  dueFrequencies: readonly string[],
  excludeIds: readonly string[],
) {
  return applyDueSavedSearchScope(
    db.from('saved_searches').select('id', { count: 'exact', head: true }),
    dueFrequencies,
    excludeIds,
  );
}

async function evaluateSavedSearch(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  s: SavedSearch,
  now: Date,
  preview: boolean,
  previewRows: PreviewRow[],
  forecastEngine: ForecastEngine = 'legacy',
  watermarkColumns: WatermarkColumns = 'absent',
  openEngine: SavedSearchOpenEngine = 'legacy',
  openEngineColumn: OpenEngineColumn = 'absent',
): Promise<SavedSearchAlertEvalCounts> {
  if (!isSavedSearchDueAt(s.alert_frequency, now)) return { skippedNotDue: 1 };

  // F2: the saved Open horizon is the user's instruction — a Forecast-only watch gets no Open email.
  const doOpen = savedSearchWantsOpen(s.mode as SavedSearchMode, (s.filters || {}) as Record<string, unknown>);
  // A filter forecasts cannot represent (Marine Corps) withholds the Forecast half instead of running it
  // with the filter silently dropped — that would email every agency's forecasts as this watch's market.
  const forecastLimited = wantsForecasts(s) && forecastFilterUnsupported(s);
  const doForecast = wantsForecasts(s) && !forecastLimited;
  if (!doOpen && !doForecast) return forecastLimited ? { forecastCoverage: 'unsupported_filter' } : {};

  // STORED NAICS VALIDITY (2026-10-05). A code that is not Census 2022 matches nothing, so a search whose
  // codes are ALL unknown "succeeds" every day with zero results — indistinguishable from a quiet market.
  // Report it by id and write nothing (its state is preserved for a corrected search). Never drop or replace
  // an unknown code: dropping the only code would WIDEN the search to every opportunity.
  const { stored: storedNaics, invalid: badNaics } = storedNaicsValidity(s.filters);
  if (badNaics.length && badNaics.length === storedNaics.length) {
    console.error(`[saved-search-alerts] ${s.id}: every stored NAICS is unknown (${badNaics.join(',')}) — not evaluated`);
    return { failureClass: 'invalid_saved_naics', invalidNaics: badNaics };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let opps: any[] = [];

  if (doOpen) {
    // Run the SAME filters the user saved. Recent active opps only (posted last 30d as a
    // sane ceiling — new matches are what matter for an alert).
    // scope=profile means "my market", and it is only honoured when the caller SUPPLIES
    // the profile. parseMapFilters reads it from opts, never from the saved filters — so
    // this cron was running a profile-scoped search against the ENTIRE active corpus with
    // no NAICS filter at all, then emailing the result as the user's saved market.
    const savedFilters = s.filters as Record<string, string>;
    let profileOpts: { profileNaics?: string[]; profileStates?: string[]; profileAgencyPredicate?: string | null } | undefined;
    if (savedFilters.scope === 'profile') {
      // Gold master: opportunity-map loadProfile. Onboarding writes NAICS/states to
      // user_notification_settings.user_email. user_profiles has no location_states
      // (PostgREST 42703) — selecting it fails every profile-scoped search, measured
      // 2026-09-09 as a standing profile_query_failed=6 on the daily cron.
      // + the customer's confirmed agencies (issue #3564): "my market" on the Map is bounded by them, so the alert
      // that replays it is too (readProfileScopeRow guards the pre-migration agencies_source column).
      const { data: prof, error: profErr } = await readProfileScopeRow(db, s.user_email);
      // A failed profile read and an empty profile are indistinguishable, and treating a
      // failure as "no codes" would fall through to the unscoped query this fix exists to
      // prevent. Skip and retry tomorrow rather than email the whole corpus once.
      if (profErr) {
        console.error(`[saved-search-alerts] profile read failed for ${s.user_email}:`, profErr.message);
        return { failureClass: 'profile_query_failed' };
      }
      const pn = (prof?.naics_codes as string[] | null) || [];
      const ps = (prof?.location_states as string[] | null) || [];
      // The confirmed-agency boundary is a CANONICAL-engine input only: the legacy engine (the env rollback) never
      // reads it, so it is not built there and its view can never stop legacy delivery (Reviewer B on #3642). Under
      // canonical it is built only when it would actually APPLY to this search: an explicit agency or a market-naming
      // query drops it, so such a search never depends on the view (Codex on #3642). A boundary that should apply but
      // could not be built must not email the unbounded market: skip and retry, exactly like a failed profile read.
      // 'not_deployed' (view not yet migrated) behaves as before the boundary existed.
      let boundary: LoadedBoundary | null = null;
      if (openEngine === 'canonical' && savedSearchUsesAgencyBoundary(savedFilters, { profileNaics: pn, profileStates: ps })) {
        try { boundary = await loadProfileBoundary(db, prof); } catch (e) { boundary = { state: 'unavailable', predicate: null, reason: (e as Error)?.message || 'threw' }; }
        if (boundary.state === 'unavailable') {
          console.error(`[saved-search-alerts] confirmed-agency boundary unavailable for ${s.id}:`, boundary.reason);
          return { failureClass: 'profile_query_failed' };
        }
      }
      // No profile codes AND no applied agency boundary = no way to honour the scope. Skip rather than silently widen
      // to everything: an alert claiming to be "your market" must not be the whole corpus. A confirmed-agency-only
      // profile is a bounded market under canonical, as it is on the Map (Codex on #3642).
      if (!pn.length && boundary?.state !== 'applied') {
        console.warn(`[saved-search-alerts] skipping ${s.id}: scope=profile but no profile NAICS and no applied agency boundary for ${s.user_email}`);
        if (!preview) {
          const stamped = await stampSearchEvaluation(db, s.id, {});
          if (!stamped) return { failureClass: 'state_update_failed' };
        }
        return { skippedNoProfile: 1 };
      }
      profileOpts = { profileNaics: pn, profileStates: ps, profileAgencyPredicate: boundary?.predicate ?? null };
    }
    // A stored filter the parser cannot read (sapBuyer saved as `true`, 2026-10-01) is THIS search's
    // failure, reported by id — never an anonymous unexpected_schedule_error, and nothing is stamped, so
    // the search's missed interval is preserved for an explicit recovery instead of silently baselined.
    // ONE MEANING (open-evaluator.ts): under the canonical engine this is the Map's own adapter
    // (mapsOpenRequest + applyMapsOpenFilters); legacy is kept only as the env rollback.
    let ev: ReturnType<typeof savedSearchOpenEvaluation>;
    try {
      ev = savedSearchOpenEvaluation(savedFilters, profileOpts, openEngine);
    } catch (e) {
      console.error(`[saved-search-alerts] ${s.id}: stored filters cannot be evaluated:`, (e as Error)?.message);
      return { failureClass: 'invalid_saved_filters' };
    }
    // A refused plan is the owner's to refine. Never run it (it would be `notice_id IS NULL` → a clean zero)
    // and write nothing, so the search's interval is preserved for the corrected search.
    if (!ev.ok) {
      console.warn(`[saved-search-alerts] ${s.id}: canonical plan ${ev.status} — not evaluated`);
      return { failureClass: 'search_needs_refinement' };
    }
    // The evaluator applies the posted-date window (default 30 days) on BOTH engines.
    const q = ev.apply(db.from('sam_opportunities').select(PIN_COLS).limit(200));
    // posted_date is DAY-granular: hundreds of notices can share one (682 on 2026-10-23). Without a tiebreaker the
    // 200-row window is an arbitrary subset that changes between runs, and rows rotating in read as "new". notice_id
    // makes it a total order, so the window only moves when the data does.
    const { data, error: qErr } = await q
      .order('posted_date', { ascending: false })
      .order('notice_id', { ascending: true });
    if (qErr) {
      // The failing search used to be anonymous: no id, no error, only a class count in cron_job_runs (recurring daily
      // 2026-11-25..29). The detail goes to the log and the run's failedSearches list; the cron_job_runs note stays a
      // pure class list, because the dispatcher watchdog only classifies class lists.
      const detail = `${qErr.code ?? 'no_code'} ${qErr.message ?? ''}`.trim().slice(0, 160);
      console.error(`[saved-search-alerts] ${s.id}: open-opportunity query failed: ${detail}`);
      return { failureClass: 'opportunity_query_failed', failureDetail: detail };
    }
    opps = data || [];
  }

  // CANONICAL engine: the Forecast horizon runs on the created_at watermark, and last_seen_notice_ids
  // becomes Open-only state. See evaluateCanonicalForecast.
  // Engine-change re-baseline (alert-decision.ts engineTransition). Only meaningful when Open ran and the
  // stored engine is readable; a missing column means every search has only ever seen legacy.
  const storedEngine = openEngineColumn === 'present' ? s.open_engine : null;
  const engineTransition = doOpen && openEngineChanged(storedEngine, openEngine);
  // Stamp the engine on every successful write once the column exists, so the NEXT change is detectable.
  const engineStamp: Record<string, unknown> = doOpen && openEngineColumn === 'present' ? { [OPEN_ENGINE_COL]: openEngine } : {};
  const openPreview = { openEngine, openEngineTransition: engineTransition, openMatches: opps.length };

  if (doForecast && forecastEngine === 'canonical') {
    return evaluateCanonicalForecast(db, s, opps, preview, previewRows, { engineTransition, engineStamp, openPreview });
  }

  // Rollback guard (see WatermarkColumns): legacy must never deliver Forecasts for a search the canonical
  // engine has measured, and must not guess when it cannot tell. Open proceeds either way.
  const legacyForecastPaused = doForecast && (
    watermarkColumns === 'unknown' || (watermarkColumns === 'present' && !!s.forecast_seen_through)
  );
  if (doForecast && !legacyForecastPaused) {
    // Forecasts are the EARLIEST signal (6-18mo upstream) and the only corpus with no
    // push channel until now. Adapted into the same card shape so one email template
    // serves both — see src/lib/alerts/forecast-alert-row.ts.
    try {
      const fc = await fetchForecastMatches(db, s);
      opps = opps.concat(fc.map((r) => toAlertRow(r, MINDY_URL)));
    } catch {
      return { failureClass: 'forecast_query_failed' };
    }
  }

  // FIRST RUN (never alerted): snapshot the current matches as "seen" WITHOUT emailing —
  // else a brand-new saved search blasts every current match (200) as "new". Only opps
  // that appear AFTER this baseline are alerts. (Same pattern as pursuit-changes.)
  // The rules live in decideSavedSearchAlert (Open under the canonical engine; Open + legacy Forecast here).
  const decision = decideSavedSearchAlert({
    lastAlertedAt: s.last_alerted_at,
    lastSeenIds: s.last_seen_notice_ids,
    records: opps || [],
    engineTransition,
  });

  const paused = legacyForecastPaused ? { forecastCoverage: 'rollback_paused' as const } : {};
  if (decision.action === 'baseline') {
    if (preview) previewRows.push({ email: s.user_email, name: s.name, newCount: 0, ...openPreview });
    if (!preview) {
      const stamped = await stampSearchEvaluation(db, s.id, {
        last_seen_notice_ids: decision.nextSeen,
        ...engineStamp,
      });
      if (!stamped) return { failureClass: 'state_update_failed', ...paused };
    }
    return { noMatches: 1, ...paused };
  }

  if (decision.action === 'no_new') {
    if (preview) previewRows.push({ email: s.user_email, name: s.name, newCount: 0, ...openPreview });
    if (!preview) {
      const stamped = await stampSearchEvaluation(db, s.id, { ...engineStamp });
      if (!stamped) return { failureClass: 'state_update_failed', ...paused };
    }
    return { noMatches: 1, ...paused };
  }

  const fresh = decision.fresh;

  if (preview) {
    previewRows.push({ email: s.user_email, name: s.name, newCount: fresh.length, ...openPreview });
    return { matched: 1, ...paused };
  }

  const { subject, html, text } = buildEmail(s, fresh);
  let ok = false;
  let blockReason: string | undefined;
  try {
    ok = await sendEmail({
      to: s.user_email, subject, html, text,
      emailType: 'saved_search_alert', eventSource: 'saved_search',
      onBlocked: (r) => { blockReason = r; },
    });
  } catch {
    return { matched: 1, sendAttempts: 1, failureClass: 'email_send_failed' };
  }

  if (!ok) return { matched: 1, sendAttempts: 1, failureClass: classifySendBlock(blockReason) };

  const cappedSeen = decision.nextSeenAfterSend;
  const stamped = await stampSearchEvaluation(db, s.id, {
    last_seen_notice_ids: cappedSeen,
    total_alerts_sent: (s.total_alerts_sent || 0) + 1,
    ...engineStamp,
  });
  if (!stamped) return { matched: 1, sendAttempts: 1, failureClass: 'state_update_failed', ...paused };
  return { matched: 1, sendAttempts: 1, sent: 1, ...paused };
}

/**
 * CANONICAL engine for a Forecast-alerting search (SAVED_SEARCH_FORECAST_CANONICAL='true').
 *
 *   Forecast new = canonical plan ∧ covered publisher ∧ created_at ∈ (watermark, snapshot] ∧ > publisher floor.
 *   Open new     = the existing decideSavedSearchAlert over last_seen_notice_ids — which now holds OPEN ids
 *                  only (Forecast ids are never added), so neither horizon can evict the other's state.
 *
 * State moves in ONE update, and only when the run completed: after a successful send, or when there was
 * nothing to send. A failed query / snapshot / floor read / send writes nothing. Unavailable and refused
 * plans leave the Forecast watermark untouched. A NULL watermark baselines silently (safety net for new
 * searches and missed migrations; production cutover uses scripts/saved-search-forecast-baseline.ts).
 */
async function evaluateCanonicalForecast(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  s: SavedSearch,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  openRows: any[],
  preview: boolean,
  previewRows: PreviewRow[],
  open: { engineTransition: boolean; engineStamp: Record<string, unknown>; openPreview: Partial<PreviewRow> } = { engineTransition: false, engineStamp: {}, openPreview: {} },
): Promise<SavedSearchAlertEvalCounts> {
  // ONE immutable snapshot, taken at the start of the Forecast evaluation (DB clock, lagged).
  const snap = await readForecastSnapshot(db);
  if ('error' in snap) return { failureClass: 'forecast_query_failed' };
  const fl = await readPublisherFloors(db);
  if ('error' in fl) return { failureClass: 'forecast_query_failed' };
  const before = stateFromRow(s);
  const fo = await evaluateForecastWatermark(db, s.filters, before, { snapshot: snap.snapshot, floors: fl.floors });
  if (fo.kind === 'failed') {
    console.error('[saved-search-alerts] canonical forecast evaluation failed:', fo.error);
    return { failureClass: 'forecast_query_failed' };
  }

  const forecastCoverage: SavedSearchAlertEvalCounts['forecastCoverage'] =
    fo.kind === 'measured' ? (fo.coverage === 'partial' ? 'partial' : 'covered')
    : fo.kind === 'in_progress' ? 'in_progress'
    : fo.kind === 'unavailable' ? 'unavailable'
    : fo.kind === 'needs_refinement' ? 'needs_refinement'
    : 'baseline';
  const cov = { forecastCoverage };
  const notice = fo.kind === 'measured' || fo.kind === 'unavailable' || fo.kind === 'needs_refinement'
    ? forecastCoverageNotice(fo as unknown as ForecastHorizonOutcome) : null;
  const coverageNotices = notice ? [notice] : [];
  // Forecast state: a completed interval / baseline moves the watermark; an interval in progress persists only its
  // keyset progress (forecast_pending). Unavailable / refused → untouched.
  const forecastState = fo.kind === 'measured' || fo.kind === 'baseline' || fo.kind === 'in_progress' ? stateToColumns(fo.nextState) : {};

  const openDecision = decideSavedSearchAlert({ lastAlertedAt: s.last_alerted_at, lastSeenIds: s.last_seen_notice_ids, records: openRows, engineTransition: open.engineTransition });
  const openFresh = openDecision.action === 'send' ? openDecision.fresh : [];
  const openSeen = {
    ...(openDecision.action === 'baseline' ? { last_seen_notice_ids: openDecision.nextSeen }
      : openDecision.action === 'send' ? { last_seen_notice_ids: openDecision.nextSeenAfterSend } : {}),
    ...open.engineStamp,
  };
  // PRESENTATION: the email carries the interval's full COUNT but only its evidence rows (the template renders 3).
  const forecastEvidence = fo.kind === 'measured' ? fo.evidence.map((r) => toAlertRow(r, MINDY_URL)) : [];
  const forecastCount = fo.kind === 'measured' ? fo.count : 0;
  const fresh = [...openFresh, ...forecastEvidence];
  const total = openFresh.length + forecastCount;

  if (preview) {
    previewRows.push({
      email: s.user_email, name: s.name, newCount: total, forecastEngine: 'canonical', forecastCoverage,
      coverageNotices, openNewCount: openFresh.length, forecastNewCount: forecastCount, ...open.openPreview,
      ...(fo.kind === 'in_progress' ? { forecastInProgress: fo.processed } : {}),
      forecastWatermarkBefore: before.seenThrough, forecastWatermarkAfter: fo.kind === 'measured' || fo.kind === 'baseline' ? fo.nextState.seenThrough : before.seenThrough,
    });
    return total ? { matched: 1, ...cov } : { noMatches: 1, ...cov };
  }

  // DELIVERY GUARANTEES (src/lib/saved-searches/send-claim.ts): every write is a compare-and-set on the version this
  // run read; a send is preceded by a lease. Overlapping runs send at most once per state; a failure before/at send
  // changes nothing; a send whose state save fails twice is re-sent only after the lease expires (at-least-once).
  if (total === 0) {
    const saved = await saveEvaluation(db, s, { ...openSeen, ...forecastState });
    if (saved === 'concurrent') return { skippedConcurrent: 1, ...cov };
    if (saved === 'error') return { failureClass: 'state_update_failed', ...cov };
    return { noMatches: 1, ...cov };
  }

  const claim = await claimSend(db, s);
  if (!claim.claimed) {
    if (claim.reason === 'concurrent') return { skippedConcurrent: 1, ...cov };
    console.error('[saved-search-alerts] send claim failed:', claim.error);
    return { matched: 1, failureClass: 'state_update_failed', ...cov };
  }

  const { subject, html, text } = buildEmail(s, fresh, coverageNotices, { total });
  let ok = false;
  let blockReason: string | undefined;
  try {
    ok = await sendEmail({
      to: s.user_email, subject, html, text, emailType: 'saved_search_alert', eventSource: 'saved_search',
      onBlocked: (r) => { blockReason = r; },
    });
  } catch {
    await releaseClaim(db, s.id, claim.until).catch(() => {});
    return { matched: 1, sendAttempts: 1, failureClass: 'email_send_failed', ...cov };
  }
  if (!ok) {
    await releaseClaim(db, s.id, claim.until).catch(() => {});
    return { matched: 1, sendAttempts: 1, failureClass: classifySendBlock(blockReason), ...cov };
  }

  const after = { ...openSeen, ...forecastState, total_alerts_sent: (s.total_alerts_sent || 0) + 1 };
  let saved = await saveEvaluation(db, s, after, { claim: claim.until });
  if (saved !== 'saved') saved = await saveEvaluation(db, s, after, { claim: claim.until });   // one retry
  if (saved !== 'saved') {
    console.error(`[saved-search-alerts] ${s.id}: email sent but state not saved (${saved}) — lease held until ${claim.until}; the interval will be re-sent after it expires`);
    return { matched: 1, sendAttempts: 1, sent: 1, failureClass: 'state_update_failed', ...cov };
  }
  return { matched: 1, sendAttempts: 1, sent: 1, ...cov };
}

// buildEmail (the Target-card email) lives in a lib so it's testable + offline-previewable.

export async function GET(request: NextRequest) {
  // Server-side authorization FIRST, before any read, write or send. Only the CRON_SECRET bearer the
  // dispatcher sends (or verified admin auth for a preview run) runs this job; a caller-set header never does.
  const auth = await authorizeCronRequest(request, { isTest: request.nextUrl.searchParams.get('mode') === 'preview' });
  if (!auth.ok) return auth.response;
  const preview = request.nextUrl.searchParams.get('mode') === 'preview';
  const dispatcherRun = request.headers.get('x-cron-dispatch') === '1';
  const batchSize = Math.min(
    200,
    Math.max(1, parseInt(request.nextUrl.searchParams.get('limit') || String(SAVED_SEARCH_ALERT_BATCH_SIZE), 10) || SAVED_SEARCH_ALERT_BATCH_SIZE),
  );
  const db = sb();
  const now = new Date();
  const dueFrequencies = dueSavedSearchFrequenciesAt(now);
  const previewRows: PreviewRow[] = [];
  const forecastEngine = resolveForecastEngine(
    process.env.SAVED_SEARCH_FORECAST_CANONICAL,
    preview,
    request.nextUrl.searchParams.get('forecastEngine'),
  );

  const openEngine = resolveOpenEngine(
    process.env.SAVED_SEARCH_OPEN_CANONICAL,
    preview,
    request.nextUrl.searchParams.get('openEngine'),
  );
  let openEngineColumn: OpenEngineColumn = 'present';
  {
    const { error: probeErr } = await db.from('saved_searches').select(OPEN_ENGINE_COL).limit(1);
    if (probeErr) {
      const msg = `${probeErr.code ?? ''} ${probeErr.message ?? ''}`;
      openEngineColumn = /42703|PGRST204|open_engine|does not exist|schema cache/i.test(msg) ? 'absent' : 'unknown';
    }
  }
  // Without its state column the canonical Open engine cannot re-baseline on the switch, and the first run
  // would email weeks-old matches as new. Refuse loudly (preview writes nothing, so it may still run).
  if (openEngine === 'canonical' && openEngineColumn !== 'present' && !preview) {
    return NextResponse.json({ success: false, outcome: 'error', openEngine, openEngineColumn, note: 'canonical Open engine requires migration 20261114_saved_search_open_engine.sql' }, { status: 500 });
  }

  // Probe once per invocation whether the watermark columns exist (see WatermarkColumns).
  let watermarkColumns: WatermarkColumns = 'present';
  {
    const { error: probeErr } = await db.from('saved_searches').select('forecast_seen_through').limit(1);
    if (probeErr) {
      const msg = `${probeErr.code ?? ''} ${probeErr.message ?? ''}`;
      watermarkColumns = /42703|PGRST204|forecast_seen_through|does not exist|schema cache/i.test(msg) ? 'absent' : 'unknown';
    }
  }
  if (forecastEngine === 'canonical' && watermarkColumns !== 'present') {
    // The canonical engine cannot run without its state columns; refuse loudly rather than half-run.
    return NextResponse.json({ success: false, outcome: 'error', forecastEngine, watermarkColumns, note: 'canonical Forecast engine requires migration 20260924_saved_search_forecast_watermark.sql' }, { status: 500 });
  }

  const results = await runSavedSearchAlertDrain({
    dueFrequencies,
    batchSize,
    rowCeiling: SAVED_SEARCH_ALERT_ROW_CEILING,
    timeBudgetMs: SAVED_SEARCH_ALERT_TIME_BUDGET_MS,
    fetchDueBatch: async ({ limit, excludeIds }) => {
      const { data, error } = await fetchDueSavedSearchBatch(
        db, dueFrequencies, excludeIds, limit,
        `${watermarkColumns === 'present' ? DUE_SELECT_CANONICAL : DUE_SELECT}${openEngineColumn === 'present' ? `, ${OPEN_ENGINE_COL}` : ''}`,
      );
      return { rows: (data || []) as SavedSearch[], error };
    },
    countRemaining: async ({ excludeIds }) => {
      const { count, error } = await countDueSavedSearches(db, dueFrequencies, excludeIds);
      if (error || count === null) return null;
      return count;
    },
    evaluate: async (row) => {
      const counts = await evaluateSavedSearch(db, row, now, preview, previewRows, forecastEngine, watermarkColumns, openEngine, openEngineColumn);
      // A filter forecasts cannot represent (Marine Corps) is reported, never run unfiltered (#1840).
      const withCoverage = wantsForecasts(row) && forecastFilterUnsupported(row) && !counts.forecastCoverage
        ? { ...counts, forecastCoverage: 'unsupported_filter' as const }
        : counts;
      // A search with SOME unknown NAICS still evaluates (its valid codes match); its unknown codes are reported
      // on every outcome so they are never silently tolerated.
      if (withCoverage.invalidNaics) return withCoverage;
      const { invalid } = storedNaicsValidity(row.filters);
      return invalid.length ? { ...withCoverage, invalidNaics: invalid } : withCoverage;
    },
  });

  // Never self-report a preview — measured 2026-11-21: a preview curl with
  // x-cron-dispatch overwrote the day's real error summary with success.
  if (dispatcherRun && !preview) {
    await reportCronOutcome(JOB_NAME, results.outcome, results.errorSummary);
  }

  if (results.stopReason === 'query_failed' && results.processed === 0) {
    return NextResponse.json(
      {
        success: false,
        note: results.failuresByClass.saved_search_query_failed
          ? 'saved_searches query failed'
          : undefined,
        processed: 0,
        remaining: results.remaining,
        outcome: results.outcome,
      },
      { status: 500 },
    );
  }

  // The response carries the SAME status the self-report wrote (cronOutcomeHttpStatus):
  // success 200 (including action-item-only suppressions / invalid NAICS — those used to 500
  // and MCP told customers delivery was degraded), partial 503, error 500. A partial must stay
  // non-2xx: if the self-report write is lost, the dispatcher then records an error, never a
  // clean success (src/lib/cron/dispatch-final-status.ts).
  return NextResponse.json(
    {
      success: results.success,
      outcome: results.outcome,
      forecastEngine,
      watermarkColumns,
      forecastCoverage: results.forecastCoverage,
      processed: results.processed,
      matched: results.matched,
      sendAttempts: results.sendAttempts,
      sent: results.sent,
      noMatches: results.noMatches,
      skippedNotDue: results.skippedNotDue,
      skippedNoProfile: results.skippedNoProfile,
      skippedConcurrent: results.skippedConcurrent,
      failed: results.failed,
      remaining: results.remaining,
      batches: results.batches,
      stopReason: results.stopReason,
      failuresByClass: results.failuresByClass,
      failedSearches: results.failedSearches,
      invalidNaicsSearches: results.invalidNaicsSearches,
      ...(preview ? { preview: previewRows } : {}),
    },
    { status: cronOutcomeHttpStatus(results.outcome) },
  );
}

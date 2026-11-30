import { hasProAccess } from '@/lib/access/resolve-access';
import { unsubscribeUrl as signedUnsubscribeUrl } from '@/lib/email/unsubscribe';
import { NextRequest, NextResponse } from 'next/server';
import { fetchAllPaged } from '@/lib/supabase/paged-read';
import { eligibleSetAsides, eligibleSetAsidesCombined } from '@/lib/market/set-aside-eligibility';
import { loadVaultEligibility, type VaultEligibilityMap } from '@/lib/market/vault-eligibility';
import { createClient } from '@supabase/supabase-js';
import { fetchSamOpportunitiesFromCache, scoreOpportunity, SAMOpportunity } from '@/lib/briefings/pipelines/sam-gov';
import { createSecureAccessUrl } from '@/lib/access-links';
import { persistSentAlert, upsertAlertLog } from '@/lib/alerts/delivery-log';
import { sendEmail } from '@/lib/send-email';
import { drainCycle, pendingForCycle } from '@/lib/alerts/weekly-drain';
import { prioritizeExplicitWeekly } from '@/lib/alerts/weekly-queue';
import { isOpenSearchFailure, openSearchAttempts, openSearchFailureReason, retryOpenSearchToday } from '@/lib/alerts/open-search-failure';
import { distinctiveKeywords } from '@/lib/market/keyword-sanitize';
import { reportCronOutcome } from '@/lib/cron-self-report';
import { weeklyRunOutcome, weeklyRunMessage } from '@/lib/alerts/weekly-run-outcome';
import { appendEmailUtm, createEmailTrackingToken, generateTrackedLink, generateTrackingPixel } from '@/lib/engagement';
import { resolveBriefingAudience } from '@/lib/briefings/delivery/rollout';
import { isInternalTestAccount } from '@/lib/mindy/campaign-exclusions';
import { MINDY_APP_URL, MINDY_FROM_NAME, MINDY_SITE_URL, mindyDashboardUrlFor, renderMindyEmailLogo } from '@/lib/mindy/email-branding';
import {
  getAlertEmailCta,
  renderAlertTopBannerHtml,
  renderBootcampPromoHtml,
  renderKeywordSetupNudgeHtml,
  renderMindyV10PromoHtml,
} from '@/lib/alerts/email-promo';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: any = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

// Map business type to SAM.gov set-aside code

// Alert tier limits
const ALERT_LIMITS = {
  free: 5,      // Free tier: 5 opps/week
  pro: 15,      // Any paid product: 15 opps/week
};

// Uses local SAM cache instead of per-user SAM.gov API calls, so the Sunday batch
// window can cover the free weekly audience without external API rate limits.
// Each run drains pending users until this budget is spent (see src/lib/alerts/weekly-drain.ts).
// Was a fixed BATCH_SIZE = 75/run × 10 windows = 750/cycle against ~1,790 eligible: the
// alphabetical tail was never evaluated. Measured ~1s/user, so a 220s run covers ~200 users
// and the cycle drains well inside the existing Sunday window. Below maxDuration (300s) with
// room for the slowest user, and far below the 10-minute window gap, so runs never overlap.
const RUN_BUDGET_MS = Number(process.env.WEEKLY_ALERT_RUN_BUDGET_MS) || 220_000;

export const maxDuration = 300;

// Products that grant Pro tier (15 opps)
const PRO_TIER_PRODUCTS = [
  'opportunity-hunter-pro',
  'market-assassin-standard',
  'market-assassin-premium',
  'ultimate-govcon-bundle',
  'contractor-database',
  'recompete-contracts',
  'ai-content-generator',
  'starter-govcon-bundle',
  'pro-giant-bundle',
];

// Cache for buyer emails (refreshed on each cron run)
let buyerEmailsCache: Set<string> | null = null;

/**
 * Fetch buyer emails from shop.govcongiants.com purchases
 */
async function fetchBuyerEmails(): Promise<Set<string>> {
  if (buyerEmailsCache) return buyerEmailsCache;

  try {
    const res = await fetch('https://shop.govcongiants.com/api/admin/purchases-report?days=365', {
      headers: { 'x-admin-password': 'admin123' },
    });
    if (!res.ok) {
      console.log('[Weekly Alerts] Could not fetch buyer list, defaulting to free tier');
      return new Set();
    }
    const data = await res.json();
    const purchases = data.purchases || [];

    // Build set of emails who bought pro-tier products
    const proEmails = new Set<string>();
    for (const p of purchases) {
      const productId = (p.productId || '').toLowerCase();
      if (PRO_TIER_PRODUCTS.some(tier => productId.includes(tier))) {
        proEmails.add(p.email.toLowerCase());
      }
    }
    buyerEmailsCache = proEmails;
    console.log(`[Weekly Alerts] Loaded ${proEmails.size} pro tier buyers`);
    return proEmails;
  } catch (err) {
    console.error('[Weekly Alerts] Error fetching buyers:', err);
    return new Set();
  }
}

type AlertTier = { limit: number; tier: 'free' | 'pro'; lookupFailed?: boolean };

/**
 * Get alert limit for a user based on purchase history.
 * `buyerEmails` is the run's shop buyer list, fetched ONCE by the caller (fetchBuyerEmails does not
 * cache a failed fetch, so calling it per user would re-hit the shop on every lookup).
 */
async function getAlertLimit(email: string, buyerEmails: ReadonlySet<string>): Promise<AlertTier> {
  const normalizedEmail = email.toLowerCase();
  let lookupFailed = false;

  // Mindy Pro / Team / an active trial get the Pro limit. Before 2026-11-13 only the legacy shop
  // purchase list below counted, so a paying Mindy Pro subscriber got the free 5/week.
  try {
    if (await hasProAccess(normalizedEmail)) return { limit: ALERT_LIMITS.pro, tier: 'pro' };
  } catch (err) {
    lookupFailed = true;
    console.warn('[Weekly Alerts] Pro check failed; falling back to the purchase list', err);
  }

  if (buyerEmails.has(normalizedEmail)) {
    return { limit: ALERT_LIMITS.pro, tier: 'pro', lookupFailed };
  }
  return { limit: ALERT_LIMITS.free, tier: 'free', lookupFailed };
}

// TIER RESOLUTION (fixed 2026-11-23). #2009 added hasProAccess() to getAlertLimit, and the
// eligibility loop called it SERIALLY for every active user (resolveAccess ≈ 4 sequential round
// trips) BEFORE the drain — and the drain then called it a SECOND time per user. Over ~2,000 users
// that exceeded maxDuration (300s) before a single alert_log row was written, so the 2026-11-15 and
// 2026-11-22 cycles sent zero emails and never self-reported. Now: one lookup per user, bounded
// concurrency, counted against the run budget.
const TIER_LOOKUP_CONCURRENCY = 25;

interface TierResolution {
  tiers: Map<string, AlertTier>;
  /** Users whose Pro check threw (they fell back to the shop purchase list, as before). */
  lookupFailed: string[];
  /** True when the run budget ran out before every user's tier was resolved. */
  stoppedForBudget: boolean;
}

async function resolveTiers(
  emails: readonly string[],
  buyerEmails: ReadonlySet<string>,
  deadline: number,
): Promise<TierResolution> {
  const unique = [...new Set(emails.map((e) => e.toLowerCase()))];
  const tiers = new Map<string, AlertTier>();
  const lookupFailed: string[] = [];
  let next = 0;
  let stoppedForBudget = false;
  const worker = async () => {
    while (next < unique.length) {
      // Never START a lookup past the deadline; in-flight lookups finish.
      if (Date.now() >= deadline) { stoppedForBudget = true; return; }
      const email = unique[next++];
      const result = await getAlertLimit(email, buyerEmails);
      tiers.set(email, result);
      if (result.lookupFailed) lookupFailed.push(email);
    }
  };
  await Promise.all(Array.from({ length: Math.min(TIER_LOOKUP_CONCURRENCY, unique.length) }, worker));
  return { tiers, lookupFailed, stoppedForBudget };
}

interface AlertUser {
  user_email: string;
  // Coach Mode: deliver alerts to the client's real inbox when set (else user_email).
  alert_recipient_email?: string | null;
  naics_codes: string[];
  keywords?: string[] | null;
  business_type: string | null;
  business_description?: string | null;
  set_aside_preferences?: string[] | null;
  agencies: string[];
  location_state: string | null;
  alert_frequency: string;
  alerts_enabled: boolean;
  is_active: boolean;
  total_alerts_sent?: number | null;
}

type WeeklyAlertSource = 'explicit_weekly' | 'free_weekly_fallback';

interface WeeklyAlertJobOptions {
  force?: boolean;
  email?: string | null;
}

function getWeeklyCycleDate(referenceDate = new Date()): string {
  const cycle = new Date(referenceDate);
  cycle.setUTCHours(0, 0, 0, 0);
  cycle.setUTCDate(cycle.getUTCDate() - cycle.getUTCDay());
  return cycle.toISOString().split('T')[0];
}

type WeeklyRow = { user_email: string; delivery_status?: string | null; error_message?: string | null; retry_count?: number | null };

/** Saved keywords are user-typed text; escape before they go into email HTML. */
function escHtml(text: string): string {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * CYCLE TRUTH (2026-10-06): who was expected this cycle, who has been processed, who is not yet
 * reached — explicit weekly vs free weekly fallback — and every outcome reason, read back from this
 * cycle's alert_log rows. Users never reached have NO row, so they appear only as notYetReached.
 * A failed read is reported as unknown, never as zeros.
 */
async function cycleTruth(alertDate: string, expectedUsers: readonly { user_email: string; alert_frequency: string }[]): Promise<Record<string, unknown>> {
  try {
    const rows = await fetchAllPaged<WeeklyRow>(() => getSupabase()
      .from('alert_log')
      // truncation-ok: wrapped in fetchAllPaged (pages with .range inside the helper)
      .select('user_email, delivery_status, error_message, retry_count')
      .eq('alert_date', alertDate)
      .eq('alert_type', 'weekly')
      .order('user_email', { ascending: true }));
    const explicit = new Set(expectedUsers.filter((u) => u.alert_frequency === 'weekly').map((u) => u.user_email.toLowerCase()));
    const expected = new Set(expectedUsers.map((u) => u.user_email.toLowerCase()));
    const outcomes: Record<string, number> = {};
    const done = new Set<string>();
    for (const r of rows) {
      const reason = isOpenSearchFailure(r)
        ? (retryOpenSearchToday(r) ? 'failed:open_search_failed (retry pending)' : 'failed:open_search_failed (attempts exhausted)')
        : r.delivery_status === 'sent' ? 'sent' : `${r.delivery_status}:${r.error_message || 'unspecified'}`;
      outcomes[reason] = (outcomes[reason] || 0) + 1;
      if (!retryOpenSearchToday(r)) done.add(r.user_email.toLowerCase());
    }
    const explicitDone = [...explicit].filter((e) => done.has(e)).length;
    const fallbackDone = [...expected].filter((e) => !explicit.has(e) && done.has(e)).length;
    return {
      alertDate,
      expected: { explicitWeekly: explicit.size, freeWeeklyFallback: expected.size - explicit.size, total: expected.size },
      processed: { explicitWeekly: explicitDone, freeWeeklyFallback: fallbackDone, rowsInCycle: rows.length },
      notYetReached: { explicitWeekly: explicit.size - explicitDone, freeWeeklyFallback: expected.size - explicit.size - fallbackDone },
      outcomes,
    };
  } catch (error) {
    return { alertDate, unknown: true, error: getErrorMessage(error) };
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}

function getAlertSource(user: AlertUser, tier: 'free' | 'pro'): WeeklyAlertSource | null {
  if (user.alert_frequency === 'weekly') {
    return 'explicit_weekly';
  }
  if (tier === 'free') {
    return 'free_weekly_fallback';
  }
  return null;
}

async function getWeeklyDeepDiveAudienceEmails(): Promise<Set<string>> {
  try {
    const audience = await resolveBriefingAudience(getSupabase());
    return new Set(audience.users.map(user => user.email.toLowerCase()));
  } catch (error) {
    console.warn('[Weekly Alerts] Could not resolve Weekly Deep Dive audience for suppression:', getErrorMessage(error));
    return new Set();
  }
}

async function persistProcessedWeeklyAlert({
  user,
  alertDate,
  status,
  source,
  tier,
  opportunitiesCount,
  opportunitiesData,
  errorMessage,
  retryCount,
}: {
  user: AlertUser;
  alertDate: string;
  status: 'skipped' | 'failed';
  source: WeeklyAlertSource;
  tier: 'free' | 'pro';
  opportunitiesCount: number;
  opportunitiesData?: Record<string, unknown>[];
  errorMessage?: string;
  retryCount?: number;
}) {
  const processedAt = new Date().toISOString();

  await upsertAlertLog(getSupabase(), {
    user_email: user.user_email,
    alert_date: alertDate,
    alert_type: 'weekly',
    opportunities_count: opportunitiesCount,
    opportunities_data: opportunitiesData || [{
      alertSource: source,
      tier,
      reason: errorMessage || status,
    }],
    sent_at: processedAt,
    delivery_status: status,
    error_message: errorMessage || null,
    ...(typeof retryCount === 'number' ? { retry_count: retryCount } : {}),
  });
}

/**
 * Core job logic - extracted so GET and POST can both use it
 *
 * Processes TWO groups of users:
 * 1. Users with alert_frequency='weekly' (explicitly chose weekly)
 * 2. Free tier users with alert_frequency='daily' (skipped by daily-alerts cron)
 */
async function runWeeklyAlertJob(options: WeeklyAlertJobOptions = {}): Promise<NextResponse> {
  // The run budget starts at job ENTRY: user reads, buyer list and tier resolution all count
  // against it, not only the drain (they once consumed the whole 300s before the drain began).
  const jobStartedAt = Date.now();
  const deadline = jobStartedAt + RUN_BUDGET_MS;
  try {
    console.log('[Weekly Alerts] Starting weekly alert job...');
    const alertDate = getWeeklyCycleDate();

    // Get all active alert users who want alerts (weekly OR daily)
    // Daily-alerts cron skips free tier users, so we include them here
    // DELIVERY BUG (fixed 2026-08-23): this read was unpaginated against a population of
    // 2,028 eligible users (measured), so it saw at most 1,000. The ~1,028 users past the cap
    // were dropped BEFORE the dedup+batch step, which means they were never queued on ANY
    // cycle — not "delayed", never sent. Stable .order('user_email') so pages partition
    // cleanly across the Sunday/Monday batch window.
    let allUsers: AlertUser[];
    try {
      allUsers = await fetchAllPaged<AlertUser>(() => getSupabase()
        .from('user_notification_settings')
        // truncation-ok: wrapped in fetchAllPaged (pages with .range inside the helper)
        .select('*')
        .eq('is_active', true)
        .eq('alerts_enabled', true)
        .order('user_email', { ascending: true }));
    } catch (usersError) {
      console.error('[Weekly Alerts] Error fetching users:', usersError);
      return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
    }
    // Internal test accounts never receive the scheduled customer digest.
    allUsers = allUsers.filter((u) => !isInternalTestAccount(u.user_email));

    if (!allUsers || allUsers.length === 0) {
      console.log('[Weekly Alerts] No active alert users found');
      return NextResponse.json({ success: true, message: 'No users to process', sent: 0 });
    }

    // Vault certifications for this run — ONE batched query. Fails soft to an
    // empty map (= business_type-only, today's behaviour).
    const vaultEligibility: VaultEligibilityMap = await loadVaultEligibility(
      getSupabase(),
      allUsers.map((u: { user_email: string }) => u.user_email),
    );
    if (vaultEligibility.size) {
      console.log(`[Weekly Alerts] Vault certifications loaded for ${vaultEligibility.size} user(s)`);
    }

    // Refresh buyer cache first — fetched ONCE for the whole run.
    buyerEmailsCache = null;
    const buyerEmails = await fetchBuyerEmails();

    // Suppress fallback weekly alerts for users already receiving the richer Weekly Deep Dive.
    // If a user explicitly chose weekly alerts, honor that preference.
    const weeklyDeepDiveAudienceEmails = options.email ? new Set<string>() : await getWeeklyDeepDiveAudienceEmails();

    // Candidates whose eligibility can still depend on tier (Deep Dive suppression needs no tier).
    let candidates: AlertUser[] = allUsers.filter((user) =>
      user.alert_frequency === 'weekly' || !weeklyDeepDiveAudienceEmails.has(user.user_email.toLowerCase()));
    if (options.email) {
      candidates = candidates.filter(user => user.user_email.toLowerCase() === options.email?.toLowerCase());
    }

    // Each candidate's tier is resolved ONCE (bounded concurrency) and reused by the drain.
    const tierResolution = await resolveTiers(candidates.map((u) => u.user_email), buyerEmails, deadline);
    const tierByEmail = tierResolution.tiers;
    const jobName = new Date().getUTCDay() === 1 ? 'weekly-alerts-mon' : 'weekly-alerts';
    if (tierResolution.lookupFailed.length > 0) {
      console.warn(`[Weekly Alerts] Pro check failed for ${tierResolution.lookupFailed.length} user(s); they fell back to the purchase list`);
    }

    if (tierResolution.stoppedForBudget) {
      // Out of budget before eligibility finished. Do not guess anyone's tier and do not send:
      // report it (never a silent kill), and a later window of the cycle starts over.
      const unresolved = candidates.length - tierByEmail.size;
      const message = `weekly cycle ${alertDate}: run budget (${RUN_BUDGET_MS}ms) spent resolving tiers; ${unresolved} of ${candidates.length} candidates unresolved, 0 processed this run`;
      console.error(`[Weekly Alerts] ${message}`);
      if (!options.email) {
        // 0 processed this run: a stall, never a handoff (weeklyRunOutcome with attempted 0).
        await reportCronOutcome(jobName, weeklyRunOutcome({ jobName, remaining: unresolved, attempted: 0 }), message);
      }
      return NextResponse.json({
        success: false,
        stoppedForBudget: true,
        phase: 'tier_resolution',
        message,
        tiers: {
          candidates: candidates.length,
          resolved: tierByEmail.size,
          unresolved,
          lookupFailed: tierResolution.lookupFailed.length,
        },
        runBudgetMs: RUN_BUDGET_MS,
        elapsedMs: Date.now() - jobStartedAt,
        alertDate,
      });
    }

    // Filter to:
    // 1. Users who chose weekly
    // 2. Free tier users (no product purchase) regardless of preference
    // 3. Exclude users already covered by Weekly Deep Dive unless they explicitly chose weekly alerts
    const users: AlertUser[] = candidates.filter((user) =>
      user.alert_frequency === 'weekly' || tierByEmail.get(user.user_email.toLowerCase())?.tier === 'free');

    if (users.length === 0) {
      console.log('[Weekly Alerts] No users to process after tier filtering');
      return NextResponse.json({ success: true, message: 'No users to process', sent: 0 });
    }

    // Already processed this cycle = the drain cursor. PAGED: once a cycle can hold more
    // than 1,000 rows (it now drains ~1,790), an unpaged read would truncate the dedup set
    // and re-send to users who already got this week's alert.
    let processedThisWeek: WeeklyRow[];
    try {
      processedThisWeek = await fetchAllPaged<WeeklyRow>(() => getSupabase()
        .from('alert_log')
        // truncation-ok: wrapped in fetchAllPaged (pages with .range inside the helper)
        .select('user_email, delivery_status, error_message, retry_count')
        .eq('alert_date', alertDate)
        .eq('alert_type', 'weekly')
        .order('user_email', { ascending: true }));
    } catch (dedupError) {
      // Without the dedup set we cannot tell who already got this week's alert. Refuse
      // rather than risk a duplicate send; the next window retries.
      console.error('[Weekly Alerts] Dedup read failed — not sending this run:', dedupError);
      return NextResponse.json({ error: 'Failed to read this cycle\'s alert_log' }, { status: 500 });
    }

    // An Open-search FAILURE is the one row that is not final: the user is searched again by a later
    // window of the same cycle, at most MAX_SAME_DAY_OPEN_SEARCH_ATTEMPTS times — the same policy as
    // daily-alerts (lib/alerts/open-search-failure.ts). Every other row is the drain cursor's "done".
    const processedEmails = new Set(processedThisWeek.filter((r) => !retryOpenSearchToday(r)).map((r) => r.user_email.toLowerCase()));
    const priorOpenSearchAttempts = new Map<string, number>();
    for (const r of processedThisWeek) {
      if (isOpenSearchFailure(r)) priorOpenSearchAttempts.set(r.user_email.toLowerCase(), openSearchAttempts(r));
    }
    // Explicit weekly subscribers first: if a run's budget is spent, the fallback audience waits,
    // never the users who chose weekly (lib/alerts/weekly-queue.ts).
    const pending = prioritizeExplicitWeekly(pendingForCycle(users, processedEmails));

    console.log(`[Weekly Alerts] ${pending.length} pending of ${users.length} eligible (${processedEmails.size} already processed this cycle); budget ${RUN_BUDGET_MS}ms`);

    if (pending.length === 0) {
      return NextResponse.json({
        success: true,
        message: 'All users already processed this week',
        sent: 0,
        alreadyProcessed: processedEmails.size,
        cycle: await cycleTruth(alertDate, users),
      });
    }

    const results = {
      sent: 0,
      skipped: 0,
      failed: 0,
      noNaics: 0,
      noMatches: 0,
      openSearchFailed: 0, // the Open search itself errored — NOT a zero; retried in a later window
      errors: [] as string[],
    };

    // Drain this cycle's pending users until done or the run budget (counted from job entry) is spent.
    const drain = await drainCycle(pending, async (user) => {
      try {
        // The tier resolved ONCE for this run (resolveTiers) — no second per-user lookup.
        const resolvedTier = tierByEmail.get(user.user_email.toLowerCase());
        if (!resolvedTier) throw new Error('tier_unresolved');
        const { limit: alertLimit, tier } = resolvedTier;
        const alertSource = getAlertSource(user, tier);

        if (!alertSource) {
          // Selected as eligible, but no longer eligible at send time (tier changed or the
          // tier lookup degraded). Record it, so the user is evaluated once this cycle
          // instead of being re-selected by every later window and never resolved.
          await persistProcessedWeeklyAlert({
            user,
            alertDate,
            status: 'skipped',
            source: 'free_weekly_fallback',
            tier,
            opportunitiesCount: 0,
            errorMessage: 'not_eligible_at_send',
          });
          results.skipped++;
          return;
        }

        // TARGETING (2026-10-06). Weekly searched on NAICS only and skipped everyone without codes as
        // 'No NAICS configured' — including users whose saved KEYWORDS are their whole targeting,
        // while the app tells them they are set up. Keyword-only users now search on their keywords
        // through the SAME shared cache path as daily alerts (same keyword mode, same error contract).
        // A NAICS profile is UNCHANGED: its weekly search and score still ignore keywords.
        // Guard: no NAICS and no DISTINCTIVE keyword leaves the shared search with no filter at all —
        // that would mail the whole market as "matched your profile", so it is an explicit skip.
        const weeklyNaics: string[] = user.naics_codes || [];
        const savedKeywords: string[] = (user.keywords || []).filter(Boolean) as string[];
        const keywordOnly = weeklyNaics.length === 0 && distinctiveKeywords(savedKeywords).length > 0;
        if (weeklyNaics.length === 0 && !keywordOnly) {
          await persistProcessedWeeklyAlert({
            user,
            alertDate,
            status: 'skipped',
            source: alertSource,
            tier,
            opportunitiesCount: 0,
            errorMessage: savedKeywords.length > 0 ? 'No NAICS configured; keywords too generic to search' : 'No NAICS configured',
          });
          results.skipped++;
          results.noNaics++;
          return;
        }

        // Build search params from user profile
        // Canonical eligibility (src/lib/market/set-aside-eligibility.ts). Was
        // 'Small Business' -> 'SBP' (PARTIAL small business, 36 active cache-wide)
        // and non-additive, which zeroed real users out. Unrestricted work is OR'd
        // in by fetchSamOpportunitiesFromCache.
        // Union business_type (one string) with the Vault array the user
        // actually maintains — else a "Small Business" + vault [WOSB] firm
        // never sees the WOSB pool reserved for it.
        const setAsides = eligibleSetAsidesCombined(
          user.business_type,
          vaultEligibility.get((user.user_email || '').toLowerCase()),
        );

        // Fetch opportunities from the local SAM cache. The cache is synced by cron
        // and avoids per-user SAM.gov API calls in the weekly send hot path.
        const searchResult = await fetchSamOpportunitiesFromCache({
          naicsCodes: weeklyNaics,
          keywords: keywordOnly ? savedKeywords : undefined,
          setAsides,
          state: user.location_state || undefined,
          // Only actionable opportunity types
          noticeTypes: ['p', 'r', 'k', 'o'], // presolicitation, sources sought, combined, solicitation
          postedFrom: getDateDaysAgo(7), // Last 7 days
          limit: 50,
        });

        // A failed search is UNKNOWN, not an empty market (#1853's contract). Recording it as
        // 'No matching opportunities found' claimed a zero nobody measured and closed the user out of
        // the cycle. Record the failure; a later window of the cycle searches the user again.
        if (searchResult.queryStatus === 'error') {
          const prior = priorOpenSearchAttempts.get(user.user_email.toLowerCase()) ?? 0;
          await persistProcessedWeeklyAlert({
            user,
            alertDate,
            status: 'failed',
            source: alertSource,
            tier,
            opportunitiesCount: 0,
            opportunitiesData: [],
            errorMessage: openSearchFailureReason(searchResult.queryError),
            retryCount: prior,
          });
          console.warn(`[Weekly Alerts] ${user.user_email}: Open search FAILED (attempt ${prior + 1}) — recorded failed, NOT "No matching opportunities found"`);
          results.openSearchFailed++;
          return;
        }

        const opportunities = searchResult.opportunities;

        // Score and rank opportunities
        const scoredOpps = opportunities.map(opp => ({
          ...opp,
          score: scoreOpportunity(opp, {
            naics_codes: weeklyNaics,
            agencies: user.agencies || [],
            keywords: keywordOnly ? savedKeywords : [],
            business_description: user.business_description || null,
            business_type: user.business_type || null,
            setAsides: user.set_aside_preferences || undefined,
          }),
        })).sort((a, b) => b.score - a.score);

        // Apply tier-based limit (5 for free, 15 for paid)
        const topOpps = scoredOpps.slice(0, alertLimit);
        console.log(`[Weekly Alerts] ${user.user_email}: tier=${tier}, limit=${alertLimit}, found=${scoredOpps.length}`);

        if (topOpps.length === 0) {
          console.log(`[Weekly Alerts] No opportunities found for ${user.user_email}`);
          await persistProcessedWeeklyAlert({
            user,
            alertDate,
            status: 'skipped',
            source: alertSource,
            tier,
            opportunitiesCount: 0,
            errorMessage: 'No matching opportunities found',
          });
          results.skipped++;
          results.noMatches++;
          return;
        }

        // Send email with tier info.
        // RESIDUAL (shared with daily-alerts, not changed here): the email is sent BEFORE its
        // `sent` row is written. If that write fails, the catch below writes a `failed` row,
        // which still dedups this cycle; a duplicate needs both writes to fail.
        // The send guard's reason (suppressed:<x> / synthetic_client_address / suppression_check_failed) is
        // kept in the row's context as guard_reason; error_message stays exactly 'send_guard_blocked'.
        let guardReason: string | null = null;
        const onBlocked = (reason: string) => { guardReason = reason; };
        const delivered = await sendAlertEmail(user.user_email, topOpps, user, tier, scoredOpps.length, onBlocked);

        // Parity with daily-alerts: a guard-blocked send (unsubscribed / bounced) is a visible
        // skip, never a phantom `sent` with last_alert_sent / total_alerts_sent bumped.
        if (delivered === false) {
          await persistProcessedWeeklyAlert({
            user,
            alertDate,
            status: 'skipped',
            source: alertSource,
            tier,
            opportunitiesCount: topOpps.length,
            opportunitiesData: [{ alertSource, tier, reason: 'send_guard_blocked', guard_reason: guardReason }],
            errorMessage: 'send_guard_blocked',
          });
          console.warn(`[Weekly Alerts] Guard blocked ${user.user_email} (${guardReason ?? '?'}): skipped, NOT sent`);
          results.skipped++;
          return;
        }

        await persistSentAlert({
          supabase: getSupabase(),
          email: user.user_email,
          alertType: 'weekly',
          alertDate,
          opportunitiesCount: topOpps.length,
          opportunitiesData: topOpps.slice(0, 5).map((o, i) => ({
            alertSource,
            tier,
            rank: i + 1,
            title: o.title,
            agency: o.department,
            naics: o.naicsCode,
            deadline: o.responseDeadline,
          })),
          currentTotalAlertsSent: user.total_alerts_sent,
          lastAlertCount: topOpps.length,
        });

        console.log(`[Weekly Alerts] Sent ${topOpps.length} opportunities to ${user.user_email}`);
        results.sent++;

      } catch (userError: unknown) {
        console.error(`[Weekly Alerts] Error processing ${user.user_email}:`, userError);
        const tier = tierByEmail.get(user.user_email.toLowerCase())?.tier ?? 'free';
        const alertSource = getAlertSource(user, tier) || 'free_weekly_fallback';
        const errorMessage = getErrorMessage(userError);
        await persistProcessedWeeklyAlert({
          user,
          alertDate,
          status: 'failed',
          source: alertSource,
          tier,
          opportunitiesCount: 0,
          errorMessage,
        }).catch(logError => {
          console.error(`[Weekly Alerts] Failed to persist failure for ${user.user_email}:`, logError);
        });
        results.failed++;
        results.errors.push(`${user.user_email}: ${errorMessage}`);
      }
        }, { budgetMs: Math.max(0, deadline - Date.now()) });

    const remainingUsers = drain.remaining;
    console.log(`[Weekly Alerts] Run done. Sent: ${results.sent}, Skipped: ${results.skipped}, Failed: ${results.failed}, Remaining this cycle: ${remainingUsers}`);

    // The dispatcher stops listening after 12s, so this run reports its own outcome (weekly-run-outcome.ts):
    // drained → success; progress with work left and more windows due → continuing (a non-error handoff);
    // no progress, or still pending in the Monday final window → partial / error. Never silent.
    if (!options.email) {
      const outcome = weeklyRunOutcome({ jobName, remaining: remainingUsers, attempted: drain.attempted });
      const message = weeklyRunMessage(outcome, alertDate, remainingUsers, users.length);
      if (message) await reportCronOutcome(jobName, outcome, message);
      else await reportCronOutcome(jobName, outcome);
    }

    return NextResponse.json({
      success: true,
      results,
      batch: {
        processed: drain.attempted,
        alreadyProcessed: processedEmails.size,
        remaining: remainingUsers,
        totalEligible: users.length,
        stoppedForBudget: drain.stoppedForBudget,
        runBudgetMs: RUN_BUDGET_MS,
        elapsedMs: Date.now() - jobStartedAt,
        alertDate,
      },
      tiers: {
        candidates: candidates.length,
        resolved: tierByEmail.size,
        lookupFailed: tierResolution.lookupFailed.length,
        lookupFailedEmails: tierResolution.lookupFailed.slice(0, 50),
      },
      cycle: await cycleTruth(alertDate, users),
    });
  } catch (error: unknown) {
    console.error('[Weekly Alerts] Error:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/cron/weekly-alerts
 * Legacy endpoint - still works for manual triggers with CRON_SECRET
 */
export async function POST(request: NextRequest) {
  // Verify cron secret
  const authHeader = request.headers.get('authorization');
  const adminPassword = request.nextUrl.searchParams.get('password');
  const hasAdminPassword = adminPassword === (process.env.ADMIN_PASSWORD);
  if (!hasValidCronSecret(request) && !hasAdminPassword) {
    if (process.env.NODE_ENV === 'production') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  const { searchParams } = request.nextUrl;
  return runWeeklyAlertJob({
    force: searchParams.get('force') === 'true' || searchParams.get('catchup') === 'true',
    email: searchParams.get('email'),
  });
}

/**
 * GET endpoint - runs the cron job when called by Vercel cron
 * Vercel crons use GET requests, so we run the job here
 */
export async function GET(request: NextRequest) {
  const email = request.nextUrl.searchParams.get('email');
  const isTest = request.nextUrl.searchParams.get('test') === 'true';
  const isCatchup = request.nextUrl.searchParams.get('catchup') === 'true';
  const force = request.nextUrl.searchParams.get('force') === 'true' || isCatchup;

  // Check if this is a Vercel cron request
  const isVercelCron = hasValidCronSecret(request);
  const authHeader = request.headers.get('authorization');
  const hasCronSecret = hasValidCronSecret(request);
  const adminPassword = request.nextUrl.searchParams.get('password');
  const hasAdminPassword = adminPassword === (process.env.ADMIN_PASSWORD);

  // Run the job if triggered by Vercel cron or has CRON_SECRET
  if (isVercelCron || hasCronSecret || hasAdminPassword) {
    // DAY-OF-WEEK GUARD: Weekly alerts only send on Sunday (UTC)
    const today = new Date();
    const dayOfWeek = today.getUTCDay(); // 0 = Sunday

    if (dayOfWeek !== 0 && !force) {
      console.log(`[Weekly Alerts] Skipped - not Sunday (day ${dayOfWeek})`);
      return NextResponse.json({
        success: true,
        message: `Weekly alerts only send on Sunday unless catchup=true or force=true. Today is day ${dayOfWeek}.`,
        skipped: true,
        dayOfWeek,
      });
    }

    return runWeeklyAlertJob({ force, email: isTest ? email : null });
  }

  // If checking specific user (not cron trigger)
  if (!email) {
    return NextResponse.json({
      message: 'Weekly Alerts Cron Job',
      usage: 'GET ?email=xxx to inspect a user. Use authorized GET/POST with ?catchup=true for manual catch-up.',
      schedule: 'Sunday batch window from 23:00 UTC into Monday 00:30 UTC',
      runBudgetMs: RUN_BUDGET_MS,
    });
  }

  // Test mode for specific user
  const { data: user } = await getSupabase()
    .from('user_notification_settings')
    // truncation-ok: one user by email, .single()
    .select('*')
    .eq('user_email', email.toLowerCase())
    .single();

  if (!user) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 });
  }

  return NextResponse.json({
    user: {
      email: user.user_email,
      naicsCodes: user.naics_codes,
      businessType: user.business_type,
      agencies: user.agencies,
      isActive: user.is_active,
      lastAlertSent: user.last_alert_sent,
    },
    message: 'Use POST to send test alert',
  });
}

// Helper: Get date N days ago in YYYY-MM-DD format
function getDateDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().split('T')[0];
}

// Helper: Format date for display
function formatDate(dateString: string): string {
  if (!dateString) return 'N/A';
  try {
    return new Date(dateString).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return dateString;
  }
}

// Helper: Get days until deadline
function getDaysUntil(dateString: string): number {
  if (!dateString) return 999;
  const target = new Date(dateString);
  const today = new Date();
  const diff = target.getTime() - today.getTime();
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

// Send alert email
async function sendAlertEmail(
  email: string,
  opportunities: (SAMOpportunity & { score: number })[],
  user: AlertUser,
  tier: 'free' | 'pro' = 'free',
  totalAvailable: number = 0,
  onBlocked?: (reason: string) => void,
): Promise<boolean> {
  const emailDate = new Date().toISOString().split('T')[0];
  const tokenResult = await createEmailTrackingToken(email, 'weekly_alert', emailDate);
  const trackingToken = tokenResult?.token;
  const trackedUrl = (url: string, label: string, content = label) => {
    const urlWithUtm = appendEmailUtm(url, {
      campaign: 'weekly_alert',
      content,
    });
    return trackingToken ? generateTrackedLink(trackingToken, urlWithUtm, label) : urlWithUtm;
  };

  const unsubscribeUrl = signedUnsubscribeUrl(email, 'weekly_alert');
  const preferencesUrl = await createSecureAccessUrl(email, 'preferences');
  const mindyDashboardUrl = mindyDashboardUrlFor(email);
  const alertCta = getAlertEmailCta(preferencesUrl, mindyDashboardUrl, user);

  const showUpgradeToMindyPro = tier === 'free' && totalAvailable > 5;

  /**
   * The opportunity title opens THAT opportunity IN MINDY — `?opp=<notice_id>`, the map's
   * typed record address (opportunity-map/route.ts ~8281 -> openOppDrawer), the same contract
   * Share, Favorites, /today, the daily alert and the saved-search alert all use.
   *
   * It used to be `opp.uiLink` -> sam.gov. Measured on prod (`user_engagement`, 30d to
   * 2026-09-21): 176 of the weekly alert's 1,526 clicks were `sam_gov_opportunity` — the
   * email's ONLY per-opportunity link, and the one click with the most intent behind it,
   * spent leaving the product with no path back. Every other alert/briefing surface had
   * already been moved off SAM for exactly this reason; this one was simply missed.
   *
   * ⚠️ RECORD LINK — the id and NOTHING that can exclude it
   * (docs/engineering/record-links-vs-market-links.md). Do not add naics/agency/state here.
   *
   * SAM is still one click away (the drawer carries the notice's own SAM link), and the
   * meta line keeps an explicit "SAM.gov" link for anyone who wants the source record
   * directly — nothing was taken away.
   */
  const oppHref = (o: SAMOpportunity) =>
    o.noticeId
      ? `${MINDY_SITE_URL}/opportunity-map?opp=${encodeURIComponent(o.noticeId)}`
      : o.uiLink;

  const opportunitiesHtml = opportunities.map((opp, i) => {
    const daysUntil = getDaysUntil(opp.responseDeadline);
    const urgencyColor = daysUntil <= 7 ? '#dc2626' : daysUntil <= 14 ? '#d97706' : '#16a34a';
    const urgencyText = daysUntil <= 7 ? 'Due Soon!' : daysUntil <= 14 ? 'Due in 2 weeks' : '';

    return `
      <tr>
        <td style="padding: 16px; border-bottom: 1px solid #e5e7eb;">
          <div style="margin-bottom: 8px;">
            <span style="background: #dbeafe; color: #1e40af; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 500;">
              ${opp.noticeType || 'Solicitation'}
            </span>
            ${opp.setAside ? `<span style="background: #ede9fe; color: #6d28d9; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 500; margin-left: 4px;">${opp.setAside}</span>` : ''}
            ${urgencyText ? `<span style="background: ${urgencyColor}20; color: ${urgencyColor}; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 500; margin-left: 4px;">${urgencyText}</span>` : ''}
          </div>
          <a href="${trackedUrl(oppHref(opp), 'open_in_map', `opportunity_${opp.noticeId || i + 1}`)}" style="color: #1e40af; font-weight: 600; text-decoration: none; font-size: 15px;">
            ${i + 1}. ${opp.title.slice(0, 100)}${opp.title.length > 100 ? '...' : ''}
          </a>
          <div style="color: #6b7280; font-size: 13px; margin-top: 6px;">
            <strong>Agency:</strong> ${opp.department}${opp.subTier ? ` - ${opp.subTier}` : ''}<br>
            <strong>NAICS:</strong> ${opp.naicsCode || 'N/A'} &nbsp;|&nbsp;
            <strong>Posted:</strong> ${formatDate(opp.postedDate)} &nbsp;|&nbsp;
            <strong style="color: ${urgencyColor};">Due:</strong> <span style="color: ${urgencyColor};">${formatDate(opp.responseDeadline)}</span>
            ${opp.noticeId && opp.uiLink ? ` &nbsp;|&nbsp; <a href="${trackedUrl(opp.uiLink, 'sam_gov_opportunity', `sam_${opp.noticeId}`)}" style="color: #6b7280; text-decoration: underline;">SAM.gov</a>` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 650px; margin: 0 auto; padding: 20px; background: #f3f4f6;">
  ${renderAlertTopBannerHtml(alertCta, trackedUrl)}
  <div style="background: linear-gradient(135deg, #020617 0%, #4c1d95 100%); padding: 30px; text-align: center; border-radius: 0;">
    ${renderMindyEmailLogo(52)}
    <h1 style="color: white; margin: 0; font-size: 24px;">Mindy</h1>
    <p style="color: #c4b5fd; margin: 8px 0 0 0; font-size: 16px;">Weekly SAM.gov Opportunity Alert</p>
    <p style="color: #cbd5e1; margin: 10px auto 0 auto; font-size: 12px; line-height: 1.5; max-width: 440px;">
      ${alertCta.headerSubtitle}
    </p>
    <p style="margin: 16px 0 0 0;">
      <a href="${trackedUrl(alertCta.url, alertCta.trackingLabel, 'header_dashboard')}" style="background: #7c3aed; color: white; padding: 10px 18px; text-decoration: none; border-radius: 999px; font-weight: 700; display: inline-block; font-size: 13px;">
        ${alertCta.label}
      </a>
    </p>
  </div>

  ${alertCta.needsKeywordSetup ? renderKeywordSetupNudgeHtml(preferencesUrl, trackedUrl) : ''}

  <div style="background: #ffffff; padding: 25px; border: 1px solid #e5e7eb; border-top: none;">
    <p style="margin: 0 0 20px 0; font-size: 16px;">
      <strong>${opportunities.length} new opportunities</strong> matched your profile this week:
    </p>

    <div style="background: #f8fafc; padding: 12px 16px; border-radius: 8px; margin-bottom: 20px; font-size: 14px; color: #64748b;">
      <strong>Your filters:</strong>
      ${user.naics_codes?.length
        ? `NAICS: ${user.naics_codes.slice(0, 3).join(', ')}${user.naics_codes.length > 3 ? ` +${user.naics_codes.length - 3} more` : ''}`
        : `Keywords: ${escHtml((user.keywords || []).filter(Boolean).slice(0, 3).join(', '))}${(user.keywords || []).filter(Boolean).length > 3 ? ` +${(user.keywords || []).filter(Boolean).length - 3} more` : ''}`}
      ${user.business_type ? ` | Set-aside: ${user.business_type}` : ''}
      ${user.location_state ? ` | Location: ${user.location_state}` : ''}
    </div>

    <table style="width: 100%; border-collapse: collapse; background: white; border-radius: 8px; overflow: hidden; border: 1px solid #e5e7eb;">
      ${opportunitiesHtml}
    </table>

    ${showUpgradeToMindyPro ? `
    <!-- Mindy Pro Upgrade CTA (for free tier with more opps available) -->
    <div style="background: linear-gradient(135deg, #1e3a8a 0%, #7c3aed 100%); border-radius: 10px; padding: 24px; margin-top: 25px; text-align: center;">
      <h3 style="color: white; margin: 0 0 10px 0; font-size: 18px;">You're Missing ${totalAvailable - 5} More Opportunities!</h3>
      <p style="color: #e9e3ff; margin: 0 0 16px 0; font-size: 14px;">
        Free tier shows 5 opps/week. We found <strong>${totalAvailable}</strong> matches for your profile.<br>
        Mindy Pro gives you <strong>15 opps/week</strong>, priority ranking, and richer recommendations.
      </p>
      <a href="${trackedUrl(mindyDashboardUrl, 'upgrade_mindy_pro')}" style="background: white; color: #7c3aed; padding: 12px 28px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">
        Upgrade to Mindy Pro
      </a>
    </div>
    ` : ''}

    ${renderMindyV10PromoHtml(trackedUrl)}

    ${renderBootcampPromoHtml(trackedUrl)}

    <div style="background: linear-gradient(135deg, #7c3aed 0%, #a855f7 100%); border-radius: 10px; padding: 24px; margin-top: 25px; text-align: center;">
      <h3 style="color: white; margin: 0 0 10px 0; font-size: 18px;">${alertCta.footerHeadline}</h3>
      <p style="color: #e9d5ff; margin: 0 0 16px 0; font-size: 14px;">
        ${alertCta.footerBody}
      </p>
      <a href="${trackedUrl(alertCta.url, alertCta.trackingLabel, 'ranked_dashboard')}" style="background: white; color: #7c3aed; padding: 12px 28px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">
        ${alertCta.label}
      </a>
      <p style="color: #ddd6fe; font-size: 11px; margin: 10px 0 0 0;">${alertCta.footerFinePrint}</p>
    </div>

    <!-- Feedback Section -->
    <div style="background: #f5f3ff; border: 1px solid #ddd6fe; border-radius: 10px; padding: 16px 20px; margin-top: 25px; text-align: center;">
      <p style="color: #6d28d9; margin: 0 0 12px 0; font-size: 14px; font-weight: 600;">
        Was this weekly digest helpful?
      </p>
      <div>
        <a href="${trackedUrl(`${MINDY_SITE_URL}/api/feedback?email=${encodeURIComponent(email)}&type=helpful&source=weekly_digest`, 'feedback_helpful')}" style="background: #22c55e; color: white; padding: 8px 20px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 13px; display: inline-block; margin: 0 6px;">
          👍 Yes
        </a>
        <a href="${trackedUrl(`${MINDY_SITE_URL}/api/feedback?email=${encodeURIComponent(email)}&type=not_helpful&source=weekly_digest`, 'feedback_not_helpful')}" style="background: #ef4444; color: white; padding: 8px 20px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 13px; display: inline-block; margin: 0 6px;">
          👎 No
        </a>
      </div>
    </div>
  </div>

  <div style="background: #f8fafc; padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px; text-align: center;">
    <p style="color: #6b7280; font-size: 12px; margin: 0;">
      <a href="${trackedUrl(preferencesUrl, 'manage_preferences')}" style="color: #6b7280;">Manage Preferences</a> &nbsp;|&nbsp;
      <a href="${trackedUrl(mindyDashboardUrl, 'view_dashboard')}" style="color: #6b7280;">Mindy Dashboard</a> &nbsp;|&nbsp;
      <a href="${trackedUrl(unsubscribeUrl, 'unsubscribe')}" style="color: #6b7280;">Unsubscribe</a>
    </p>
    <p style="color: #9ca3af; font-size: 11px; margin: 10px 0 0 0;">
      &copy; ${new Date().getFullYear()} Mindy | getmindy.ai
    </p>
  </div>
  ${trackingToken ? generateTrackingPixel(trackingToken) : ''}
</body>
</html>
`;

  // sendEmail returns false (not throw) when the send guard blocks the recipient —
  // suppression list (unsubscribed / bounced). The caller must record that as a skip.
  return sendEmail({
    from: `"${MINDY_FROM_NAME}" <${process.env.EMAIL_FROM || 'alerts@mail.getmindy.ai'}>`,
    // Coach-managed client rows deliver to the client's real inbox; else user_email.
    to: user.alert_recipient_email || email,
    subject: `Mindy Weekly Alert: ${opportunities.length} New SAM.gov Matches - Week of ${formatDate(new Date().toISOString())}`,
    html: htmlContent,
    text: `${opportunities.length} new opportunities matched your profile this week. Manage preferences: ${preferencesUrl}`,
    emailType: 'weekly_alert',
    eventSource: 'weekly_alert',
    onBlocked,
    tags: {
      email_type: 'weekly_alert',
      alert_type: 'weekly',
      match_count: opportunities.length,
      total_available: totalAvailable,
      tier,
      naics_primary: user.naics_codes?.[0] || 'none',
      user_segment: user.business_type || 'uncertified',
      state: user.location_state || 'none',
    },
    metadata: {
      tracking_token: trackingToken || null,
      naics_codes: user.naics_codes || [],
      business_type: user.business_type || null,
      location_state: user.location_state || null,
      opportunity_ids: opportunities.map(opp => opp.noticeId).filter(Boolean),
    },
  });
}

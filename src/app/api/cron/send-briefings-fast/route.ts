/**
 * Send Briefings (Fast) - GREEN SAM.gov Format
 *
 * UPDATED April 17, 2026: Now fetches from SAM.gov cache and sends GREEN format
 * instead of using pre-computed templates.
 *
 * Processing time per user: ~100-200ms (database query + email generation)
 * Capacity: 500+ users per cron run
 *
 * Schedule: 7 AM UTC daily
 *
 * Process:
 * 1. Get all users with briefings_enabled=true
 * 2. For each user, fetch SAM opportunities from cache by NAICS
 * 3. Generate GREEN email with active solicitations
 * 4. Send email
 */

import { NextRequest, NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';
import { createClient } from '@supabase/supabase-js';
import { fetchSamOpportunitiesFromCache, fetchSamOpportunityNoticeSummaryFromCache } from '@/lib/briefings/pipelines/sam-gov';
import { buildSamGreenBriefing, generateSamGreenEmailHtml } from '@/lib/briefings/delivery/sam-green-email-template';
import { runAgencyFilterBenchmark } from '@/lib/briefings/agency-filter-benchmark-runner';
import { applyOpenAlertMode, filterMarketToSavedIndustry } from '@/lib/alerts/open-contract-d';
import { alertModeFromAggregated } from '@/lib/alerts/alert-mode';
import { openSearchFailureReason } from '@/lib/alerts/open-search-failure';
import { getMindyFeedbackSignals } from '@/lib/mindy/feedback-scoring';
import {
  recordBriefingProgramDelivery,
  resolveBriefingAudience,
} from '@/lib/briefings/delivery/rollout';
import { sendEmail } from '@/lib/send-email';
import { logToolError, recordToolSuccess, ToolNames, ErrorTypes } from '@/lib/tool-errors';
import { createEmailTrackingToken } from '@/lib/engagement';
import { isInternalTestAccount } from '@/lib/mindy/campaign-exclusions';

// Process up to 200 users per cron run (~150ms each = 30 seconds total)
// Increased from 100 to ensure all 958+ users are covered in 10 cron runs
const BATCH_SIZE = 200;
const BRIEFING_MARKET_FETCH_LIMIT = 250;

/**
 * Queue a failed briefing for automatic retry (dead letter queue)
 */
async function queueForRetry(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userEmail: string,
  naicsCodes: string[],
  failureReason: string,
  briefingDate: string
): Promise<void> {
  try {
    await supabase.rpc('queue_briefing_retry', {
      p_user_email: userEmail,
      p_briefing_type: 'daily',
      p_briefing_date: briefingDate,
      p_naics_codes: JSON.stringify(naicsCodes),
      p_failure_reason: failureReason,
    });
  } catch (err) {
    // Don't fail the main process if retry queue fails
    console.error(`[SendBriefingsFast] Failed to queue retry for ${userEmail}:`, err);
  }
}

export async function GET(request: NextRequest) {
  const testEmail = request.nextUrl.searchParams.get('email');
  const isTest = request.nextUrl.searchParams.get('test') === 'true';
  const dryRun = request.nextUrl.searchParams.get('dry_run') === '1' || request.nextUrl.searchParams.get('dry_run') === 'true';
  const benchmark = request.nextUrl.searchParams.get('benchmark') === '1' || request.nextUrl.searchParams.get('benchmark') === 'true';

  // AUTH: the CRON_SECRET bearer (sent by /api/cron/dispatch) for any run; ?test=true also
  // accepts verified admin auth. ?email= is only a test FILTER, never authorization, and
  // x-vercel-cron is client-supplied, so it is not trusted. Rejected before any LLM call or send.
  const cronAuth = await authorizeCronRequest(request, { isTest });
  if (!cronAuth.ok) return cronAuth.response;

  // PREVIEW-ONLY READ-ONLY TIMING BENCHMARK (zero DB writes, zero emails, zero customer reads).
  // Measures before (auto_seeded / capped limit query) vs after (user_confirmed / bounded 4,000-row
  // scan + compiled agency filter) across synthetic briefing and alert profiles.
  if (dryRun && benchmark) {
    if (process.env.VERCEL_ENV === 'production') {
      return NextResponse.json(
        { success: false, error: 'Timing benchmark is preview/local only and refused in production.' },
        { status: 403 },
      );
    }
    const result = await runAgencyFilterBenchmark(BRIEFING_MARKET_FETCH_LIMIT);
    return NextResponse.json(result);
  }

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

  const startTime = Date.now();
  const today = new Date().toISOString().split('T')[0];
  let briefingsSent = 0;
  let briefingsSkipped = 0;
  let briefingsFailed = 0;
  let noOpportunitiesCount = 0;
  const errors: string[] = [];

  console.log('[SendBriefingsFast] Starting GREEN SAM.gov briefing delivery...');

  try {
    // Step 1: Get users to process
    const audienceResolution = await resolveBriefingAudience(getSupabase());
    let usersToProcess = audienceResolution.users;
    const activeCohortId = audienceResolution.activeCohort?.id || null;

    // Internal test accounts never receive a scheduled briefing; an explicit
    // ?email= QA run below can still reach one on purpose.
    if (!testEmail) usersToProcess = usersToProcess.filter(u => !isInternalTestAccount(u.email));

    // Filter to test email if specified
    if (testEmail) {
      usersToProcess = usersToProcess.filter(u => u.email === testEmail.toLowerCase());
      if (usersToProcess.length === 0) {
        return NextResponse.json({
          success: false,
          error: `No user found with email: ${testEmail}`,
        });
      }
    }

    // Check for already processed today (sent OR skipped) - FILTER BY briefing_type='daily'
    // Must exclude skipped users too, otherwise they get re-processed every run
    // CRITICAL: Filter by briefing_type to avoid collision with weekly/pursuit briefings
    const { data: processedToday, error: processedErr } = await getSupabase()
      .from('briefing_log')
      // for any single predicate (daily 164 / weekly 147 / pursuit 149) vs the 1,000 cap. The table is
      // 56,685 rows, but TABLE SIZE IS NOT THE POPULATION — the predicate is. Revisit if daily sends
      // ever approach ~1,000 users/day.
      // truncation-ok: predicate-bounded (see the note above) — measured, not assumed.
      .select('user_email, delivery_status')
      .eq('briefing_date', today)
      .eq('briefing_type', 'daily')
      .in('delivery_status', ['sent', 'skipped']);

    // FAIL CLOSED on a dedup-query error (silent-failure follow-up, 2026-07-28). This list is the
    // ONLY thing preventing a re-send: if the query fails and we swallow it, processedEmails is empty,
    // so EVERY already-sent user is re-processed → a duplicate briefing to the whole audience. A failed
    // dedup read must ABORT the run (the next cron tick retries), never silently send duplicates.
    if (processedErr) {
      console.error('[SendBriefingsFast] dedup query (briefing_log) failed — aborting to avoid duplicate sends:', processedErr.message);
      return NextResponse.json({
        success: false,
        error: 'Dedup query failed; aborted this run to avoid duplicate briefings. Will retry next tick.',
        detail: processedErr.message,
      }, { status: 503 });
    }

    const processedEmails = new Set((processedToday || []).map((s: { user_email: string }) => s.user_email));
    const sentCount = (processedToday || []).filter((s: { delivery_status: string }) => s.delivery_status === 'sent').length;
    const skippedCount = (processedToday || []).filter((s: { delivery_status: string }) => s.delivery_status === 'skipped').length;

    // Filter out already processed and limit batch
    usersToProcess = usersToProcess
      .filter(u => !processedEmails.has(u.email))
      .slice(0, BATCH_SIZE);

    console.log(`[SendBriefingsFast] Processing ${usersToProcess.length} users (${sentCount} sent, ${skippedCount} skipped today)`);

    // Step 2: Process each user
    for (const user of usersToProcess) {
      const userStartTime = Date.now();

      try {
        const userNaics = user.naics_codes || [];
        const userPsc = user.psc_codes || [];
        const userKeywords = user.keywords || [];
        const userStates = user.location_states || [];
        const userAgencies = user.agencies || [];
        const userAgenciesSource = user.agencies_source ?? null;

        if (userNaics.length === 0 && userKeywords.length === 0 && userPsc.length === 0) {
          noOpportunitiesCount++;
          console.log(`[SendBriefingsFast] SKIP ${user.email}: no NAICS/keywords/PSC — will not substitute a default market`);
          await getSupabase().from('briefing_log').upsert({
            user_email: user.email,
            briefing_date: today,
            briefing_type: 'daily',
            briefing_content: { message: 'No targeting on profile', naics: userNaics, psc: userPsc, keywords: userKeywords },
            items_count: 0,
            tools_included: ['sam_cache_green', 'no_targeting'],
            delivery_status: 'skipped',
            created_at: new Date().toISOString(),
          }, { onConflict: 'user_email,briefing_date,briefing_type' });
          briefingsSkipped++;
          continue;
        }

        // Fetch SAM opportunities from cache using user's full profile
        // Includes: NAICS codes, PSC codes (industry classification), target agencies, keywords, and location_states
        const samResult = await fetchSamOpportunitiesFromCache({
          naicsCodes: userNaics.slice(0, 10), // Limit to 10 NAICS codes
          pscCodes: userPsc.slice(0, 10), // Limit to 10 PSC codes
          agencies: userAgencies.length > 0 ? userAgencies : undefined,
          agenciesSource: userAgenciesSource,
          keywords: userKeywords.slice(0, 10), // Limit to 10 keywords
          states: userStates.slice(0, 10), // Filter by user's location_states (Place of Performance)
          limit: BRIEFING_MARKET_FETCH_LIMIT, // Pull a broader matched market set for strategic ranking + notice summaries
          savedNaics: userNaics,
        });

        const noticeSummary = samResult.queryStatus === 'error' ? null : await fetchSamOpportunityNoticeSummaryFromCache({
          naicsCodes: userNaics.slice(0, 10),
          pscCodes: userPsc.slice(0, 10),
          agencies: userAgencies.length > 0 ? userAgencies : undefined,
          agenciesSource: userAgenciesSource,
          keywords: userKeywords.slice(0, 10),
          states: userStates.slice(0, 10),
        });
        if (!noticeSummary || noticeSummary.complete === false) {
          const reason = openSearchFailureReason(noticeSummary
            ? { code: 'notice_summary_incomplete', message: 'SAM notice summary could not be completed' }
            : samResult.queryError);
          briefingsFailed++;
          errors.push(`${user.email}: ${reason}`);
          // No market was measured. A failed row remains eligible under the sent/skipped dedup guard.
          const { error: logError } = await getSupabase().from('briefing_log').upsert({
            user_email: user.email,
            briefing_date: today,
            briefing_type: 'daily',
            briefing_content: { message: reason },
            tools_included: ['sam_cache_green', 'open_search_failed'],
            delivery_status: 'failed',
            error_message: reason,
            created_at: new Date().toISOString(),
          }, { onConflict: 'user_email,briefing_date,briefing_type' });
          if (logError) console.error('[SendBriefingsFast] Could not record failed SAM search:', logError.message);
          await queueForRetry(getSupabase(), user.email, userNaics, reason, today);
          continue;
        }

        const appliedOpen = applyOpenAlertMode(
          {
            rows: samResult.opportunities,
            distinctiveMatchCount: samResult.distinctiveMatchCount ?? samResult.keywordMatchCount ?? 0,
            outcome: samResult.openKeywordOutcome ?? 'no_keywords_configured',
          },
          alertModeFromAggregated(undefined),
          userKeywords,
        );
        const industry = filterMarketToSavedIndustry(
          appliedOpen.rows,
          userNaics,
          (opp) => opp.naicsCode,
        );
        const matchedOpportunities = industry.rows;
        if (industry.droppedOffIndustry > 0) {
          console.log(`[SendBriefingsFast] ${user.email}: dropped ${industry.droppedOffIndustry} off-industry rows`);
        }

        if (matchedOpportunities.length === 0) {
          noOpportunitiesCount++;
          const profileSummary = [
            userNaics.length > 0 ? `NAICS: ${userNaics.slice(0, 3).join(',')}` : null,
            userPsc.length > 0 ? `PSC: ${userPsc.slice(0, 2).join(',')}` : null,
            userKeywords.length > 0 ? `KW: ${userKeywords.slice(0, 2).join(',')}` : null,
          ].filter(Boolean).join(' | ');
          console.log(`[SendBriefingsFast] No opportunities for ${user.email} (${profileSummary || 'no profile'})`);

          // Log as skipped (no opportunities found)
          await getSupabase().from('briefing_log').upsert({
            user_email: user.email,
            briefing_date: today,
            briefing_type: 'daily',
            briefing_content: { message: 'No opportunities found for profile', naics: userNaics, psc: userPsc, keywords: userKeywords },
            items_count: 0,
            tools_included: ['sam_cache_green', 'no_opportunities'],
            delivery_status: 'skipped',
            created_at: new Date().toISOString(),
          }, { onConflict: 'user_email,briefing_date,briefing_type' });

          briefingsSkipped++;
          continue;
        }

        // Build GREEN briefing from SAM opportunities (NO AI - fast path)
        // Uses buildSamGreenBriefing (instant) instead of generateDailyBriefFromSam (4s/user)
        const feedbackSignals = await getMindyFeedbackSignals(user.email);

        const greenBriefing = buildSamGreenBriefing(matchedOpportunities, {
          naicsCodes: userNaics,
          agencies: user.agencies || [],
          agenciesSource: userAgenciesSource,
          keywords: userKeywords,
          businessType: user.business_type,
          businessDescription: user.business_description,
          feedbackSignals,
        }, noticeSummary);

        // Log briefing attempt
        await getSupabase().from('briefing_log').upsert({
          user_email: user.email,
          briefing_date: today,
          briefing_type: 'daily',
          briefing_content: greenBriefing,
          items_count: greenBriefing.opportunities.length,
          tools_included: ['sam_cache_green'],
          delivery_status: 'pending',
          retry_count: 0,
          created_at: new Date().toISOString(),
        }, { onConflict: 'user_email,briefing_date,briefing_type' });

        // Generate GREEN email WITH open/click tracking.
        // The template has always rendered the pixel and tracked links — but
        // only when handed a token, and this caller never passed one. Result:
        // 55,506 briefings sent, 9 tracking tokens, and email_opened_at NULL on
        // every row, while daily_alert (which does pass one) shows a 22.3% open
        // rate on 109,262 tokens. Tracking was never missing here, just unwired.
        const tokenResult = await createEmailTrackingToken(user.email, 'daily_briefing', today);
        const emailTemplate = generateSamGreenEmailHtml(greenBriefing, user.email, tokenResult?.token);

        // Send email
        await sendEmail({
          to: user.email,
          subject: emailTemplate.subject,
          html: emailTemplate.htmlBody,
          text: emailTemplate.textBody,
        });

        briefingsSent++;
        await recordToolSuccess(ToolNames.BRIEFINGS);

        // Update log with success (filter by briefing_type to avoid collision)
        await getSupabase().from('briefing_log').update({
          delivery_status: 'sent',
          email_sent_at: new Date().toISOString(),
          tools_included: ['sam_cache_green', 'daily_market_intel'],
        }).eq('user_email', user.email).eq('briefing_date', today).eq('briefing_type', 'daily');

        // Record delivery for rollout tracking (use actual cohortId for proper rotation)
        if (!isTest) {
          await recordBriefingProgramDelivery(activeCohortId, user.email, 'daily_brief');
        }

        const userElapsed = Date.now() - userStartTime;
        console.log(`[SendBriefingsFast] ✅ Sent to ${user.email} (${greenBriefing.opportunities.length} opps, ${userElapsed}ms)`);

      } catch (err) {
        briefingsFailed++;
        const errorMsg = err instanceof Error ? err.message : String(err);
        const errorStack = err instanceof Error ? err.stack : undefined;
        errors.push(`${user.email}: ${errorMsg}`);
        console.error(`[SendBriefingsFast] ❌ Failed for ${user.email}:`, err);

        // Log to tool_errors for dashboard visibility (critical tracking)
        await logToolError({
          tool: ToolNames.BRIEFINGS,
          errorType: ErrorTypes.EMAIL_FAILURE,
          errorMessage: errorMsg,
          userEmail: user.email,
          errorStack,
          requestPath: '/api/cron/send-briefings-fast',
        }).catch(() => {}); // Don't let logging failure break the flow

        // Update log with failure (filter by briefing_type to avoid collision)
        await getSupabase().from('briefing_log').update({
          delivery_status: 'failed',
          error_message: errorMsg,
        }).eq('user_email', user.email).eq('briefing_date', today).eq('briefing_type', 'daily');

        // Queue for automatic retry
        const userNaics = user.naics_codes || [];
        await queueForRetry(getSupabase(), user.email, userNaics, errorMsg, today);
      }
    }

    const elapsed = Date.now() - startTime;
    const avgTimePerUser = usersToProcess.length > 0 ? Math.round(elapsed / usersToProcess.length) : 0;

    console.log(`[SendBriefingsFast] Complete: ${briefingsSent} sent, ${briefingsSkipped} skipped, ${briefingsFailed} failed, ${noOpportunitiesCount} no opps`);

    return NextResponse.json({
      success: true,
      briefingsSent,
      briefingsSkipped,
      briefingsFailed,
      noOpportunitiesCount,
      totalUsersProcessed: usersToProcess.length,
      avgTimePerUserMs: avgTimePerUser,
      format: 'GREEN_SAM_CACHE',
      errors: errors.length > 0 ? errors.slice(0, 10) : undefined,
      elapsed,
    });

  } catch (error) {
    console.error('[SendBriefingsFast] Fatal error:', error);
    return NextResponse.json({
      success: false,
      error: String(error),
      briefingsSent,
      briefingsFailed,
      elapsed: Date.now() - startTime,
    }, { status: 500 });
  }
}

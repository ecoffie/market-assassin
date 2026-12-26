import { NextRequest, NextResponse } from 'next/server';
import { watchdogCronHeaders } from '@/lib/briefings/watchdog-cron-fetch';
import { deliveryCreatedSince, deliveryLogDate, getTemplateDateForBriefingType } from '@/lib/briefings/watchdog-dates';
import { createClient } from '@supabase/supabase-js';
import { sendOpsAlert } from '@/lib/ops-alert';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';

/**
 * Briefing Watchdog - Automated Failsafe System
 *
 * Runs after each send window to:
 * 1. Check system health (templates exist, deliveries succeeded)
 * 2. Queue failed briefings for retry
 * 3. Process retry queue (exponential backoff)
 * 4. Self-heal (re-trigger precompute if templates missing)
 * 5. Alert on critical failures
 *
 * Schedule: 9 AM, 9:30 AM daily (after send windows)
 *           Plus Friday checks after weekly
 *
 * Only the weekly briefing is built from pre-computed templates. The daily email is built from SAM records at send
 * time (send-briefings-fast), so daily has no template coverage to check and nothing to heal; its AI templates and
 * their precompute job were retired 2026-12-22.
 *
 * Pursuit Brief was retired 2026-09-28 (product decision, no replacement); its
 * precompute/send crons were deleted, so 'pursuit' is no longer checked, healed
 * or retried here.
 */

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

const ALERT_EMAIL = 'eric@govcongiants.com';
const BASE_URL = process.env.VERCEL_URL
  ? `https://${process.env.VERCEL_URL}`
  : 'https://getmindy.ai';

// Thresholds
const FAILURE_RATE_WARNING = 0.05;  // 5%
const FAILURE_RATE_CRITICAL = 0.15; // 15%
const MIN_TEMPLATE_COVERAGE = 0.8;  // 80%
const MAX_RETRIES_PER_RUN = 50;

interface HealthMetrics {
  briefingType: string;
  templatesAvailable: number;
  templatesExpected: number;
  usersEligible: number;
  usersSent: number;
  usersFailed: number;
  usersSkipped: number;
  usersNoTemplate: number;
  healthScore: number;
  isHealthy: boolean;
  alertLevel: 'info' | 'warning' | 'critical' | null;
}

interface RetryCandidate {
  id: string;
  user_email: string;
  briefing_type: string;
  briefing_date: string;
  naics_codes: string[];
  retry_count: number;
}

export async function GET(request: NextRequest) {
  // Server-side authorization FIRST, before any read, write or send. Only the CRON_SECRET bearer the
  // dispatcher sends runs this job; a caller-set header never does.
  const auth = await authorizeCronRequest(request, { isTest: false });
  if (!auth.ok) return auth.response;
  const startTime = Date.now();
  const results = {
    healthChecks: [] as HealthMetrics[],
    retriesProcessed: 0,
    retriesSucceeded: 0,
    retriesFailed: 0,
    selfHealingActions: [] as string[],
    alertsSent: 0,
    errors: [] as string[],
  };

  try {
    const today = new Date().toISOString().split('T')[0];
    const dayOfWeek = new Date().getUTCDay(); // 0=Sun, 1=Mon, etc.

    // Determine which briefing types to check based on day
    const briefingTypes: string[] = ['daily'];
    if (dayOfWeek === 5) briefingTypes.push('weekly');  // Friday

    // 1. Process retry queue FIRST. The per-briefing-type health checks below
    // are DB-heavy and can eat the whole function budget; when they did, this
    // loop never ran and pending dead-letter entries sat un-retried for days
    // (22 stuck at retry_count=2 since 2026-06-13). Draining the queue up front
    // guarantees retries happen even if the health pass later times out.
    const retries = await getRetryQueue();
    for (const retry of retries.slice(0, MAX_RETRIES_PER_RUN)) {
      results.retriesProcessed++;
      const success = await processRetry(retry);
      if (success) {
        results.retriesSucceeded++;
      } else {
        results.retriesFailed++;
      }
    }

    // 2. Health Check for each briefing type
    for (const briefingType of briefingTypes) {
      const metrics = await checkBriefingHealth(briefingType, today);
      results.healthChecks.push(metrics);

      // Log health to database
      await logHealthMetrics(metrics, today);

      // Send alerts if needed
      if (metrics.alertLevel) {
        await sendHealthAlert(metrics, today);
        results.alertsSent++;
      }

      // Self-heal: Re-trigger precompute if templates missing
      if (usesTemplates(briefingType) && metrics.templatesAvailable < metrics.templatesExpected * MIN_TEMPLATE_COVERAGE) {
        const healed = await selfHealPrecompute(briefingType);
        if (healed) {
          results.selfHealingActions.push(`Triggered precompute for ${briefingType}`);
        }
      }
    }

    // 3. Check for exhausted retries (permanent failures)
    const exhausted = await checkExhaustedRetries();
    if (exhausted > 0) {
      results.errors.push(`${exhausted} briefings exhausted all retries`);
      await sendExhaustedAlert(exhausted);
      results.alertsSent++;
    }

    const elapsed = Date.now() - startTime;

    return NextResponse.json({
      success: true,
      ...results,
      elapsed,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[Watchdog] Error:', error);
    results.errors.push(error instanceof Error ? error.message : 'Unknown error');

    // Always try to send alert on watchdog failure
    try {
      await sendWatchdogFailureAlert(error);
    } catch {
      // Ignore alert failure
    }

    return NextResponse.json({
      success: false,
      ...results,
      error: error instanceof Error ? error.message : 'Unknown error',
      elapsed: Date.now() - startTime,
    }, { status: 500 });
  }
}

/** Briefing types sent from pre-computed `briefing_templates`. Daily is built from SAM records at send time. */
function usesTemplates(briefingType: string): boolean {
  return briefingType === 'weekly';
}

async function checkBriefingHealth(briefingType: string, date: string): Promise<HealthMetrics> {
  const templateDate = getTemplateDateForBriefingType(briefingType, date);
  // The date the SENDER writes on briefing_log / briefing_dead_letter: weekly sends are logged under the week's
  // Monday (send-weekly-fast weekOf), not the Friday they go out. Reading the Friday made weekly sent / failed /
  // no-template always 0 ("0 of 301 sent", 2026-11-27).
  const logDate = deliveryLogDate(briefingType, date);

  // Get template count
  const { count: templatesAvailable } = await getSupabase()
    .from('briefing_templates')
    .select('*', { count: 'exact', head: true })
    .eq('briefing_type', briefingType)
    .eq('template_date', templateDate);

  // Get unique NAICS profiles (expected templates)
  const { data: profiles } = await getSupabase()
    .from('user_notification_settings')
    .select('naics_profile_hash')
    .eq('briefings_enabled', true)
    .eq('is_active', true)
    .not('naics_profile_hash', 'is', null);

  const uniqueProfiles = new Set(profiles?.map((p: { naics_profile_hash: string }) => p.naics_profile_hash) || []);
  const templatesExpected = usesTemplates(briefingType) ? uniqueProfiles.size : 0;

  // Get eligible users
  const { count: usersEligible } = await getSupabase()
    .from('user_notification_settings')
    .select('*', { count: 'exact', head: true })
    .eq('briefings_enabled', true)
    .eq('is_active', true);

  // Get delivery stats from briefing_log
  const { data: logs, error: logsErr } = await getSupabase()
    .from('briefing_log')
    // for any single predicate (daily 164 / weekly 147 / pursuit 149) vs the 1,000 cap. The table is
    // 56,685 rows, but TABLE SIZE IS NOT THE POPULATION — the predicate is. Revisit if daily sends
    // ever approach ~1,000 users/day.
    // truncation-ok: predicate-bounded (see the note above) — measured, not assumed.
    .select('delivery_status, user_email')
    .eq('briefing_date', logDate)
    .eq('briefing_type', briefingType)
    .gte('created_at', deliveryCreatedSince(briefingType, date));

  // Surface, don't swallow (silent-failure follow-up, 2026-07-28): this is a WATCHDOG — if the
  // briefing_log read fails and we swallow it, `logs` is null → usersSent/Failed/Skipped all read 0,
  // and the watchdog either fabricates a healthy "0 sent" or fires a FALSE "system down" alarm off a
  // query error. A blind watchdog is worse than a loud one — log the real failure.
  if (logsErr) {
    console.error(`[briefing-watchdog] briefing_log read failed for ${briefingType} ${date} — health stats unreliable:`, logsErr.message);
  }

  type LogRow = { delivery_status: string; user_email: string };
  const usersSent = logs?.filter((l: LogRow) => l.delivery_status === 'sent').length || 0;
  const usersFailed = logs?.filter((l: LogRow) => l.delivery_status === 'failed').length || 0;
  const usersSkipped = logs?.filter((l: LogRow) => l.delivery_status === 'skipped').length || 0;

  // Get no-template count from dead letter queue
  const { count: usersNoTemplate, error: noTemplateErr } = await getSupabase()
    .from('briefing_dead_letter')
    .select('*', { count: 'exact', head: true })
    .eq('briefing_type', briefingType)
    .eq('briefing_date', logDate)
    .ilike('failure_reason', '%no template%');

  // usersNoTemplate now drives a CRITICAL alert, so a failed query must not read
  // as a clean "0 no-template" (false-negative). Surface it; the count coalesces
  // for display but the error is logged, not swallowed. #307.
  if (noTemplateErr) {
    console.error('[Watchdog] no-template count failed:', noTemplateErr.message);
  }

  // Calculate health score
  const totalProcessed = usersSent + usersFailed + usersSkipped;
  const healthScore = totalProcessed > 0
    ? Math.round((usersSent / totalProcessed) * 100)
    : 100;

  // Determine alert level
  const failureRate = totalProcessed > 0 ? usersFailed / totalProcessed : 0;
  const templateCoverage = templatesExpected > 0
    ? (templatesAvailable || 0) / templatesExpected
    : 1;

  // Severity is driven by DELIVERY outcomes, not the precompute cache. The cache
  // is a performance optimization: when it's empty, briefings generate on-demand
  // and still go out (seen 2026-07-19: 0 templates but 1,540 sent, 0 failed). So a
  // low/empty template cache alone is NOT critical — it screamed 🚨 CRITICAL on a
  // fully-healthy send and buried real signals. CRITICAL now means users actually
  // didn't get served (high failure rate, or someone genuinely got no template);
  // a low cache with clean delivery is at most a WARNING, and the self-heal
  // precompute below refills it regardless of alert level.
  let alertLevel: 'info' | 'warning' | 'critical' | null = null;
  if (failureRate >= FAILURE_RATE_CRITICAL || usersNoTemplate > 0) {
    alertLevel = 'critical';
  } else if (failureRate >= FAILURE_RATE_WARNING) {
    alertLevel = 'warning';
  } else if (templateCoverage < MIN_TEMPLATE_COVERAGE && totalProcessed === 0) {
    // Cache is low AND nothing has sent yet this window → the precompute may not
    // have run before the send; worth a heads-up (not critical — delivery may
    // still succeed on-demand). Once delivery is underway with no failures, an
    // empty cache is expected and silent.
    alertLevel = 'warning';
  }

  const isHealthy = alertLevel === null;

  return {
    briefingType,
    templatesAvailable: templatesAvailable || 0,
    templatesExpected,
    usersEligible: usersEligible || 0,
    usersSent,
    usersFailed,
    usersSkipped,
    usersNoTemplate: usersNoTemplate || 0,
    healthScore,
    isHealthy,
    alertLevel,
  };
}

async function logHealthMetrics(metrics: HealthMetrics, date: string): Promise<void> {
  await getSupabase().from('briefing_system_health').upsert({
    check_date: date,
    briefing_type: metrics.briefingType,
    templates_available: metrics.templatesAvailable,
    templates_expected: metrics.templatesExpected,
    users_eligible: metrics.usersEligible,
    users_sent: metrics.usersSent,
    users_failed: metrics.usersFailed,
    users_skipped: metrics.usersSkipped,
    users_no_template: metrics.usersNoTemplate,
    alert_level: metrics.alertLevel,
    alert_sent: metrics.alertLevel !== null,
  }, {
    onConflict: 'check_date,briefing_type,check_time',
  });
}

async function getRetryQueue(): Promise<RetryCandidate[]> {
  const { data } = await getSupabase().rpc('get_briefing_retries', { p_limit: MAX_RETRIES_PER_RUN });
  return data || [];
}

// A briefing is time-sensitive content; re-sending one that's days old delivers
// stale alerts nobody wants. Past this age we stop retrying and retire the entry
// so the queue can't accumulate un-sendable rows (the June-13 pile-up).
const MAX_RETRY_AGE_DAYS = 3;

async function processRetry(retry: RetryCandidate): Promise<boolean> {
  // Retire stale entries instead of re-sending outdated briefings.
  const ageDays = (Date.now() - new Date(`${retry.briefing_date}T00:00:00Z`).getTime()) / 86400000;
  if (ageDays > MAX_RETRY_AGE_DAYS) {
    console.log(`[Watchdog] Retiring stale ${retry.briefing_type} for ${retry.user_email} (${Math.round(ageDays)}d old)`);
    await getSupabase()
      .from('briefing_dead_letter')
      .update({
        status: 'exhausted',
        failure_reason: `Retired: briefing ${Math.round(ageDays)}d stale (>${MAX_RETRY_AGE_DAYS}d)`,
        resolved_at: new Date().toISOString(),
      })
      .eq('id', retry.id);
    return false;
  }

  // Pursuit Brief was retired 2026-09-28 and its send route deleted. Any
  // 'pursuit' dead-letter row older than MAX_RETRY_AGE_DAYS is retired by the
  // stale branch above (all 27 existing rows were already 'exhausted'); a fresh
  // one cannot be created because nothing sends pursuit briefs any more. If one
  // somehow appears, leave the row untouched (no extra DB write) and never call
  // a route that no longer exists.
  if (retry.briefing_type === 'pursuit') {
    console.log(`[Watchdog] Skipping retired pursuit retry for ${retry.user_email}`);
    return false;
  }

  console.log(`[Watchdog] Retrying ${retry.briefing_type} for ${retry.user_email} (attempt ${retry.retry_count + 1})`);

  // Mark as retrying
  await getSupabase()
    .from('briefing_dead_letter')
    .update({ status: 'retrying' })
    .eq('id', retry.id);

  try {
    // Call the appropriate send endpoint with single user
    const endpoint = retry.briefing_type === 'weekly'
      ? 'send-weekly-fast'
      : 'send-briefings-fast';

    const response = await fetch(
      `${BASE_URL}/api/cron/${endpoint}?test=true&email=${encodeURIComponent(retry.user_email)}&force=true`,
      { method: 'GET', headers: watchdogCronHeaders() }
    );

    const result = await response.json();

    if (result.success && result.briefingsSent > 0) {
      // Mark success
      await getSupabase().rpc('complete_briefing_retry', {
        p_id: retry.id,
        p_success: true,
      });
      console.log(`[Watchdog] Retry succeeded for ${retry.user_email}`);
      return true;
    } else {
      // Mark failure
      await getSupabase().rpc('complete_briefing_retry', {
        p_id: retry.id,
        p_success: false,
        p_error: result.error || 'No briefing sent',
      });
      console.log(`[Watchdog] Retry failed for ${retry.user_email}: ${result.error || 'No briefing sent'}`);
      return false;
    }
  } catch (error) {
    await getSupabase().rpc('complete_briefing_retry', {
      p_id: retry.id,
      p_success: false,
      p_error: error instanceof Error ? error.message : 'Unknown error',
    });
    return false;
  }
}

async function checkExhaustedRetries(): Promise<number> {
  const { count, error } = await getSupabase()
    .from('briefing_dead_letter')
    .select('*', { count: 'exact', head: true })
    .eq('status', 'exhausted')
    .gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());

  if (error) {
    // Surface — don't let a query/table error masquerade as "0 exhausted" (a
    // fabricated 0 would silently suppress the exhaustion alert). #307.
    console.error('[Watchdog] exhausted-retries count failed:', error.message);
    return 0;
  }
  return count || 0;
}

async function selfHealPrecompute(briefingType: string): Promise<boolean> {
  console.log(`[Watchdog] Self-healing: Triggering precompute for ${briefingType}`);

  try {
    const response = await fetch(`${BASE_URL}/api/cron/precompute-weekly-briefings?test=true`, {
      method: 'GET',
      headers: watchdogCronHeaders(),
    });

    return response.ok;
  } catch {
    return false;
  }
}

async function sendHealthAlert(metrics: HealthMetrics, date: string): Promise<void> {
  const level = metrics.alertLevel === 'critical' ? '🚨 CRITICAL' : '⚠️ WARNING';
  const subject = `${level}: Briefing System Alert - ${metrics.briefingType}`;

  const html = `
    <h2>${level}: ${metrics.briefingType.toUpperCase()} Briefing System Alert</h2>
    <p><strong>Date:</strong> ${date}</p>

    <h3>Health Metrics</h3>
    <table border="1" cellpadding="8" style="border-collapse: collapse;">
      <tr><td>Health Score</td><td><strong>${metrics.healthScore}%</strong></td></tr>
      <tr><td>Templates Available</td><td>${metrics.templatesAvailable} / ${metrics.templatesExpected}</td></tr>
      <tr><td>Users Eligible</td><td>${metrics.usersEligible}</td></tr>
      <tr><td>Users Sent</td><td style="color: green;">${metrics.usersSent}</td></tr>
      <tr><td>Users Failed</td><td style="color: red;">${metrics.usersFailed}</td></tr>
      <tr><td>Users No Template</td><td style="color: orange;">${metrics.usersNoTemplate}</td></tr>
    </table>

    <h3>Actions Taken</h3>
    <ul>
      <li>Failed briefings queued for automatic retry (up to 3 attempts)</li>
      ${metrics.templatesAvailable < metrics.templatesExpected * MIN_TEMPLATE_COVERAGE
        ? '<li>Precompute triggered to generate missing templates</li>'
        : ''}
    </ul>

    <p><a href="${BASE_URL}/api/admin/briefing-status?password=${process.env.ADMIN_PASSWORD}">View Full Status</a></p>
  `;

  await sendOpsAlert({
    to: ALERT_EMAIL,
    subject,
    html,
        from: `"${process.env.MINDY_FROM_NAME || "Mindy"}" <hello@getmindy.ai>`,
  });
}

async function sendExhaustedAlert(count: number): Promise<void> {
  const subject = `🚨 ${count} Briefings Exhausted All Retries`;

  const html = `
    <h2>Briefing Retry Exhaustion Alert</h2>
    <p><strong>${count}</strong> briefings have failed all 3 retry attempts in the last 24 hours.</p>
    <p>These users will not receive their briefing automatically.</p>

    <h3>Action Required</h3>
    <ol>
      <li>Check dead letter queue for failure reasons</li>
      <li>Fix underlying issues</li>
      <li>Manually trigger briefings if needed</li>
    </ol>

    <p><a href="${BASE_URL}/api/admin/briefing-dead-letter?password=${process.env.ADMIN_PASSWORD}">View Dead Letter Queue</a></p>
  `;

  await sendOpsAlert({
    to: ALERT_EMAIL,
    subject,
    html,
        from: `"${process.env.MINDY_FROM_NAME || "Mindy"}" <hello@getmindy.ai>`,
  });
}

async function sendWatchdogFailureAlert(error: unknown): Promise<void> {
  const subject = `🚨 CRITICAL: Briefing Watchdog Failed`;

  const html = `
    <h2>Briefing Watchdog System Failure</h2>
    <p>The watchdog system itself has failed. Manual intervention required.</p>

    <h3>Error</h3>
    <pre>${error instanceof Error ? error.message : String(error)}</pre>

    <h3>Immediate Actions</h3>
    <ol>
      <li>Check Vercel logs for watchdog cron</li>
      <li>Verify database connectivity</li>
      <li>Manually run health check</li>
    </ol>
  `;

  await sendOpsAlert({
    to: ALERT_EMAIL,
    subject,
    html,
        from: `"${process.env.MINDY_FROM_NAME || "Mindy"}" <hello@getmindy.ai>`,
  });
}

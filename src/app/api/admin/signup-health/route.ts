/**
 * Signup Health Monitor
 *
 * GET /api/admin/signup-health?password=xxx
 *
 * Monitors the health of signup flows by:
 * 1. Checking recent signup_events for success/failure rates
 * 2. Running synthetic tests against signup endpoints
 * 3. Checking for error spikes in the last hour
 *
 * Enterprise SaaS pattern: Synthetic monitoring + funnel analytics
 */

import { NextRequest, NextResponse } from 'next/server';
import { isReservedTestDomain } from '@/lib/email/reserved-domains';
import { createClient } from '@supabase/supabase-js';

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

function getSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

type HealthStatus = 'healthy' | 'degraded' | 'critical' | 'unknown';

/**
 * Whether the signup_events read can be trusted. Unknown is never zero:
 * - 'error'   — the read failed (or the table is missing): counts are null, not 0.
 * - 'no_data' — the read worked and found no signups: attempted is a real 0, but
 *               there is no success rate to measure, so health is 'unknown', not 'healthy'.
 * - 'ok'      — real events.
 */
type SignupDataStatus = 'ok' | 'no_data' | 'error';

interface FunnelStep {
  step: string;
  started: number;
  completed: number;
  /** null when nobody started the step: there is no rate to measure, not a 0% drop-off. */
  dropoffRate: number | null;
}

interface SignupHealthMetrics {
  // Recent activity (last 24h). null = the read failed (unknown), never 0.
  signupsAttempted: number | null;
  signupsCompleted: number | null;
  signupsFailed: number | null;
  /** null when there is nothing to measure (read failed, or no signups attempted). */
  successRate: number | null;
  dataStatus: SignupDataStatus;

  // Error breakdown. null = the read failed (unknown), not "no errors".
  errorsByType: Record<string, number> | null;

  // Funnel metrics (last 24h). null = the funnel read failed (unavailable), not an empty funnel.
  funnelDropoffs: FunnelStep[] | null;
  funnelStatus: 'ok' | 'error';

  // Synthetic test results
  syntheticTests: {
    endpoint: string;
    status: 'pass' | 'fail';
    responseTime: number;
    error?: string;
  }[];

  // Overall health. healthScore is null when the status is 'unknown'.
  healthScore: number | null;
  healthStatus: HealthStatus;
  alerts: string[];
}


/** Paginated read — PostgREST caps responses at 1,000 rows silently. See docs/engineering/postgrest-1000-row-cap.md */
async function readAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[]; error: { message: string } | null }> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) return { data: out, error };
    if (!data?.length) break;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return { data: out, error: null };
}

type RecentSignupMetrics =
  | { ok: true; attempted: number; completed: number; failed: number; errorsByType: Record<string, number> }
  | { ok: false; error: string };

async function getRecentSignupMetrics(supabase: ReturnType<typeof getSupabase>): Promise<RecentSignupMetrics> {
  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Get signup events from the last 24h
  // A BAD signup day is exactly when this truncates: attempted/completed/failed are
  // all .filter().length over this read, so a spike past 1,000 events would cap the
  // failure count and make the incident look smaller than it is.
  let { data: events, error } = await readAllRows<{
    event_type: string; status: string | null; error_type: string | null; created_at: string; user_email: string | null;
  }>((from, to) => supabase
    .from('signup_events')
    .select('event_type, status, error_type, created_at, user_email')
    .gte('created_at', twentyFourHoursAgo)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false }) // tie-break: equal created_at must not shuffle across pages
    .range(from, to));

  if (error) {
    // A failed read (or a missing table) is UNKNOWN, never zero signups.
    console.error('[signup-health] signup_events read failed:', error.message);
    return { ok: false, error: error.message };
  }
  // the health check's synthetic signups (reserved test domains) are not customers: keep them out of the rates
  events = events.filter((e) => !isReservedTestDomain(e.user_email ?? ''));

  const attempted = events.filter(e => e.event_type === 'signup_started').length;
  const completed = events.filter(e => e.event_type === 'signup_completed').length;
  const failed = events.filter(e => e.status === 'failed').length;

  const errorsByType: Record<string, number> = {};
  events.forEach(e => {
    const kind = e.error_type;
    if (!kind) return;
    errorsByType[kind] = (errorsByType[kind] || 0) + 1;
  });

  return { ok: true, attempted, completed, failed, errorsByType };
}

async function getFunnelMetrics(
  supabase: ReturnType<typeof getSupabase>,
): Promise<{ ok: true; steps: FunnelStep[] } | { ok: false; error: string }> {
  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Bind the error: a renamed column fails the WHOLE PostgREST query, and an empty
  // step-dropoff table is indistinguishable from a broken one at the UI.
  const { data: rawEvents, error: stepError } = await readAllRows<{ event_type: string; step: string | null; created_at: string; user_email: string | null }>((from, to) => supabase
    .from('signup_events')
    .select('event_type, step, created_at, user_email')
    .gte('created_at', twentyFourHoursAgo)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false }) // stable pages: an unordered paged read can skip or repeat rows
    .range(from, to));

  if (stepError) {
    // A failed read is UNAVAILABLE, never an empty funnel.
    console.error('[signup-health] step dropoff read failed:', stepError.message);
    return { ok: false, error: stepError.message };
  }
  // readAllRows always returns an array (a failed read returned above). Exclude synthetic health-check signups.
  const events = rawEvents.filter((e) => !isReservedTestDomain(e.user_email ?? ''));

  // Group by step
  const steps = ['email', 'business_description', 'industries', 'agencies', 'geography', 'delivery'];
  const funnelData: FunnelStep[] = steps.map(step => {
    const started = events.filter(e => e.step === step && e.event_type === 'step_started').length;
    const completed = events.filter(e => e.step === step && e.event_type === 'step_completed').length;
    const dropoffRate = started > 0 ? Math.round((1 - completed / started) * 100) : null;
    return { step, started, completed, dropoffRate };
  });

  return { ok: true, steps: funnelData };
}

async function runSyntheticTests(): Promise<{
  endpoint: string;
  status: 'pass' | 'fail';
  responseTime: number;
  error?: string;
}[]> {
  const baseUrl = process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : 'https://getmindy.ai';

  const tests = [
    {
      name: 'Alerts Signup Page',
      endpoint: '/alerts/signup',
      method: 'GET' as const,
      expectedStatus: 200,
    },
    {
      name: 'Save Profile API (OPTIONS)',
      endpoint: '/api/alerts/save-profile',
      method: 'OPTIONS' as const,
      expectedStatus: [200, 204],
    },
    {
      name: 'Preferences API (GET without auth)',
      endpoint: '/api/alerts/preferences?email=test-synthetic@test.com',
      method: 'GET' as const,
      // Should return 401 for unauthenticated users - that's correct behavior
      expectedStatus: [401],
    },
  ];

  const results = [];

  for (const test of tests) {
    const start = Date.now();
    try {
      const response = await fetch(`${baseUrl}${test.endpoint}`, {
        method: test.method,
        headers: {
          'User-Agent': 'GovCon-Synthetic-Monitor/1.0',
        },
      });

      const responseTime = Date.now() - start;
      const expectedStatuses = Array.isArray(test.expectedStatus) ? test.expectedStatus : [test.expectedStatus];
      const passed = expectedStatuses.includes(response.status);

      results.push({
        endpoint: test.name,
        status: passed ? 'pass' as const : 'fail' as const,
        responseTime,
        error: passed ? undefined : `Expected ${expectedStatuses.join('/')}, got ${response.status}`,
      });
    } catch (err) {
      results.push({
        endpoint: test.name,
        status: 'fail' as const,
        responseTime: Date.now() - start,
        error: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  }

  return results;
}

function calculateHealthScore(metrics: {
  successRate: number | null;
  dataStatus: SignupDataStatus;
  dataError?: string;
  errorsByType: Record<string, number>;
  syntheticTests: { status: string }[];
}): { score: number | null; status: HealthStatus; alerts: string[] } {
  let score = 100;
  const alerts: string[] = [];

  if (metrics.dataStatus === 'error') {
    alerts.push(`Critical: signup_events read failed, signup metrics unavailable (${metrics.dataError ?? 'unknown error'})`);
  } else if (metrics.dataStatus === 'no_data') {
    alerts.push('Warning: no signups attempted in the last 24h, success rate unavailable');
  }

  // Deduct for low success rate (only when there is one to measure)
  if (metrics.successRate === null) {
    // nothing to deduct: an unknown rate is reported as unknown below, never as 100%
  } else if (metrics.successRate < 50) {
    score -= 40;
    alerts.push(`Critical: Signup success rate is ${metrics.successRate}%`);
  } else if (metrics.successRate < 80) {
    score -= 20;
    alerts.push(`Warning: Signup success rate is ${metrics.successRate}%`);
  } else if (metrics.successRate < 95) {
    score -= 10;
  }

  // Deduct for auth errors (the specific issue we just fixed)
  const authErrors = metrics.errorsByType['auth_failed'] || 0;
  if (authErrors > 10) {
    score -= 30;
    alerts.push(`Critical: ${authErrors} auth failures in last 24h`);
  } else if (authErrors > 3) {
    score -= 15;
    alerts.push(`Warning: ${authErrors} auth failures in last 24h`);
  }

  // Deduct for synthetic test failures
  const failedTests = metrics.syntheticTests.filter(t => t.status === 'fail').length;
  if (failedTests > 0) {
    score -= failedTests * 15;
    alerts.push(`${failedTests} synthetic test(s) failing`);
  }

  // Clamp score
  score = Math.max(0, Math.min(100, score));

  // Determine status
  let status: HealthStatus;
  if (score >= 80) {
    status = 'healthy';
  } else if (score >= 50) {
    status = 'degraded';
  } else {
    status = 'critical';
  }

  // Without a measurable success rate the monitor cannot call signups healthy.
  // Known problems (synthetic failures, auth errors) still surface as degraded/critical.
  if (metrics.successRate === null && status === 'healthy') {
    return { score: null, status: 'unknown', alerts };
  }

  return { score, status, alerts };
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const password = searchParams.get('password');
  const format = searchParams.get('format');
  const runSynthetic = searchParams.get('synthetic') !== 'false'; // default true

  if (password !== ADMIN_PASSWORD) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const supabase = getSupabase();

  try {
    // Get metrics
    const recentMetrics = await getRecentSignupMetrics(supabase);
    const funnelMetrics = await getFunnelMetrics(supabase);

    // Run synthetic tests (optional, can be slow)
    const syntheticTests = runSynthetic ? await runSyntheticTests() : [];

    // Unknown is never zero: a failed read gives null counts, and no attempts gives no rate.
    const dataStatus: SignupDataStatus = !recentMetrics.ok ? 'error'
      : recentMetrics.attempted === 0 ? 'no_data' : 'ok';
    const attempted = recentMetrics.ok ? recentMetrics.attempted : null;
    const completed = recentMetrics.ok ? recentMetrics.completed : null;
    const failed = recentMetrics.ok ? recentMetrics.failed : null;
    const errorsByType = recentMetrics.ok ? recentMetrics.errorsByType : null;
    const successRate = recentMetrics.ok && recentMetrics.attempted > 0
      ? Math.round((recentMetrics.completed / recentMetrics.attempted) * 100)
      : null;

    // Calculate health
    const { score, status, alerts } = calculateHealthScore({
      successRate,
      dataStatus,
      dataError: recentMetrics.ok ? undefined : recentMetrics.error,
      errorsByType: errorsByType ?? {},
      syntheticTests,
    });

    if (!funnelMetrics.ok) {
      alerts.push(`Warning: signup funnel read failed, step drop-offs unavailable (${funnelMetrics.error})`);
    }

    const result: SignupHealthMetrics = {
      signupsAttempted: attempted,
      signupsCompleted: completed,
      signupsFailed: failed,
      successRate,
      dataStatus,
      errorsByType,
      funnelDropoffs: funnelMetrics.ok ? funnelMetrics.steps : null,
      funnelStatus: funnelMetrics.ok ? 'ok' : 'error',
      syntheticTests,
      healthScore: score,
      healthStatus: status,
      alerts,
    };

    if (format === 'html') {
      const statusColor = status === 'healthy' ? '#10b981' :
                          status === 'degraded' ? '#f59e0b' :
                          status === 'unknown' ? '#6b7280' : '#dc2626';
      const UNAVAILABLE = '<span title="unavailable">unavailable</span>';
      const show = (n: number | null, suffix = '') => (n === null ? UNAVAILABLE : `${n}${suffix}`);

      const html = `
<!DOCTYPE html>
<html>
<head>
  <title>Signup Health Monitor</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 20px; max-width: 1000px; margin: 0 auto; background: #f9fafb; }
    h1 { color: #1f2937; }
    .card { background: white; border-radius: 8px; padding: 20px; margin-bottom: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
    .health-badge { display: inline-block; padding: 8px 16px; border-radius: 999px; font-weight: 600; color: white; background: ${statusColor}; font-size: 18px; }
    .stat { display: inline-block; margin-right: 30px; margin-bottom: 15px; }
    .stat-value { font-size: 24px; font-weight: 700; color: #1f2937; }
    .stat-label { font-size: 12px; color: #6b7280; text-transform: uppercase; }
    .alert { padding: 12px; margin-bottom: 8px; border-radius: 6px; }
    .alert-warning { background: #fef3c7; color: #92400e; }
    .alert-critical { background: #fee2e2; color: #991b1b; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 10px; text-align: left; border-bottom: 1px solid #e5e7eb; }
    th { background: #f3f4f6; }
    .pass { color: #10b981; }
    .fail { color: #dc2626; }
  </style>
</head>
<body>
  <h1>Signup Health Monitor</h1>

  <div class="card">
    <h2>Health Status</h2>
    <span class="health-badge">${status.toUpperCase()}${score === null ? '' : ` (${score}/100)`}</span>

    <div style="margin-top: 20px;">
      <div class="stat">
        <div class="stat-value">${show(attempted)}</div>
        <div class="stat-label">Signups Attempted (24h)</div>
      </div>
      <div class="stat">
        <div class="stat-value">${show(completed)}</div>
        <div class="stat-label">Completed</div>
      </div>
      <div class="stat">
        <div class="stat-value">${show(successRate, '%')}</div>
        <div class="stat-label">Success Rate</div>
      </div>
      <div class="stat">
        <div class="stat-value">${show(failed)}</div>
        <div class="stat-label">Failed</div>
      </div>
    </div>
  </div>

  ${alerts.length > 0 ? `
  <div class="card">
    <h2>Alerts</h2>
    ${alerts.map(alert => `
      <div class="alert ${alert.includes('Critical') ? 'alert-critical' : 'alert-warning'}">
        ${alert}
      </div>
    `).join('')}
  </div>
  ` : ''}

  <div class="card">
    <h2>Synthetic Tests</h2>
    <table>
      <thead>
        <tr>
          <th>Endpoint</th>
          <th>Status</th>
          <th>Response Time</th>
          <th>Error</th>
        </tr>
      </thead>
      <tbody>
        ${syntheticTests.map(test => `
          <tr>
            <td>${test.endpoint}</td>
            <td class="${test.status}">${test.status.toUpperCase()}</td>
            <td>${test.responseTime}ms</td>
            <td>${test.error || '-'}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  </div>

  ${errorsByType && Object.keys(errorsByType).length > 0 ? `
  <div class="card">
    <h2>Errors by Type (24h)</h2>
    <table>
      <thead>
        <tr>
          <th>Error Type</th>
          <th>Count</th>
        </tr>
      </thead>
      <tbody>
        ${Object.entries(errorsByType).map(([type, count]) => `
          <tr>
            <td>${type}</td>
            <td>${count}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  </div>
  ` : ''}

  <div style="margin-top: 20px; color: #6b7280; font-size: 14px;">
    <a href="?password=${password}&format=html">Refresh</a> |
    <a href="?password=${password}">View JSON</a> |
    Last checked: ${new Date().toISOString()}
  </div>
</body>
</html>
      `;

      return new NextResponse(html, {
        headers: { 'Content-Type': 'text/html' },
      });
    }

    return NextResponse.json(result);

  } catch (error) {
    console.error('[Signup Health] Error:', error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : 'Unknown error',
    }, { status: 500 });
  }
}

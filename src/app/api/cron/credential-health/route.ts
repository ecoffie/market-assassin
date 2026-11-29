/**
 * GET /api/cron/credential-health: daily check that each external key and OAuth client still works
 * (src/lib/ops/credential-health.ts).
 *
 * Auth: the CRON_SECRET bearer the dispatcher sends; ?test=true also accepts verified admin auth (same rule as the
 * other operator-runnable crons). Rejected before any provider call.
 *
 * Outcome:
 *   - any credential `fail` → HTTP 503 (cron_job_runs records the error, the backstop) + one ops alert via
 *     sendOpsAlert (Slack; Eric moved internal ops/health alerts off email on 2026-07-01). Slack does not depend on
 *     Resend, so a broken RESEND_API_KEY still alerts.
 *   - only `unknown` (network/throttle/5xx) → HTTP 200, outcome "unknown", no alert. Unknown is never a failure.
 *   - all pass → HTTP 200
 * The response carries per-credential status, HTTP status and a fixed reason code. Never a key, prefix or body.
 * A cron_jobs row is added only after this route is proven on production (Agent 4 owns that).
 */
import { NextRequest, NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';
import { reportCronOutcome } from '@/lib/cron-self-report';
import { sendOpsAlert } from '@/lib/ops-alert';
import { alertHtml, runCredentialHealth, summarize } from '@/lib/ops/credential-health';
import { expiryAlertHtml, expiryEntries, expiryWarnings } from '@/lib/ops/credential-expiry';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const JOB_NAME = 'credential-health';

export async function GET(request: NextRequest) {
  const isTest = request.nextUrl.searchParams.get('test') === 'true';
  const auth = await authorizeCronRequest(request, { isTest });
  if (!auth.ok) return auth.response;

  const checkedAt = new Date().toISOString();
  const results = await runCredentialHealth();
  const s = summarize(results);
  console.log(`[credential-health] ${s.outcome}: ${s.line}`);

  let alerted: boolean | 'skipped_test' = false;
  if (s.outcome === 'fail') {
    if (isTest) {
      alerted = 'skipped_test';
    } else {
      try {
        const r = await sendOpsAlert({
          subject: `Mindy credential check: ${s.failed.length} failing (${s.failed.map((f) => f.credential).join(', ')})`,
          html: alertHtml(results, checkedAt),
          emailType: 'credential_health_alert',
        });
        alerted = r.ok;
      } catch (e) {
        // The 503 below still lands in cron_job_runs. Log only the error class, never provider text.
        console.error('[credential-health] ops alert failed:', (e as Error)?.name || 'Error');
        alerted = false;
      }
    }
    if (!isTest) await reportCronOutcome(JOB_NAME, 'error', `failing: ${s.failed.map((f) => `${f.credential}(${f.http_status ?? '-'}:${f.reason})`).join(', ')}`.slice(0, 500));
  }

  // Step 2: expiry reminders (dates only, src/lib/ops/credential-expiry.json). A warning, never a failure: the live
  // check above decides pass/fail.
  const expiry = expiryWarnings(expiryEntries(), new Date(checkedAt));
  let expiryAlerted: boolean | 'skipped_test' = false;
  if (expiry.length) {
    if (isTest) {
      expiryAlerted = 'skipped_test';
    } else {
      try {
        const r = await sendOpsAlert({
          subject: `Mindy credential expiry: ${expiry.map((w) => `${w.credential} ${w.level === 'passed' ? 'passed' : `in ${w.days_left}d`}`).join(', ')}`,
          html: expiryAlertHtml(expiry),
          emailType: 'credential_expiry_alert',
        });
        expiryAlerted = r.ok;
      } catch {
        expiryAlerted = false;
      }
    }
  }

  return NextResponse.json(
    { success: s.outcome !== 'fail', outcome: s.outcome, checked_at: checkedAt, alerted, results, expiry, expiry_alerted: expiryAlerted },
    { status: s.outcome === 'fail' ? 503 : 200, headers: { 'cache-control': 'no-store' } },
  );
}

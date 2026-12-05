/**
 * /api/cron/spend-cron-watch — G5: daily AI-spend alert + cron health (Release Bay / Eric, 2026-12-05).
 *
 * Evaluates TODAY (UTC, up to now) with src/lib/ops/spend-cron-watch.ts:
 *   - spend from llm_usage_log against the daily ceiling and each provider/tool's trailing 7-day median;
 *   - cron health per enabled cron_jobs row (over/under-firing vs cron_expr, null http_status, error rate,
 *     restart-instead-of-resume for resumable jobs). Adds to dispatcher-watchdog; does not repeat its checks.
 *
 * Notifications (shouldSendAlert gate, committed only after Slack accepts the post):
 *   - BREACH alert: posted when today's breach set first appears or changes (fingerprint = day + breaches);
 *   - DIGEST: once per UTC day, at or after DIGEST_HOUR_UTC, with every job's state and every UNKNOWN.
 * `?dry_run=true` computes and returns everything and posts nothing. Read-only against the database except the
 * shared ops_alert_state dedupe row.
 *
 * Auth: the dispatcher's CRON_SECRET bearer only, checked before any client is built.
 * Schedule (cron_jobs row, inserted only after this route is live and curled): minute 17 of every third hour, `17 0-23/3 * * *`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { addDays, utcDay } from '@/lib/llm/spend-watch';
import { evaluateSpendCronDay, loadSpendCronInputs, renderDigest } from '@/lib/ops/spend-cron-watch';
import { BREACH_ALERT_KEY, DIGEST_ALERT_KEY, DIGEST_HOUR_UTC, SPEND_DAILY_USD_OVERRIDE } from '@/lib/ops/spend-cron-config';
import { fingerprint, shouldSendAlert } from '@/lib/ops-alert-dedup';
import { sendOpsAlert } from '@/lib/ops-alert';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  if (!hasValidCronSecret(request)) return new NextResponse(null, { status: 401 });
  const dryRun = request.nextUrl.searchParams.get('dry_run') === 'true';
  const now = new Date();
  const day = utcDay(now);
  const sb = getWriteClient();

  const inputs = await loadSpendCronInputs(sb, day, addDays(day, 1));
  const result = evaluateSpendCronDay(inputs, day, { to: now, dailyUsd: SPEND_DAILY_USD_OVERRIDE });
  const digest = renderDigest(result);

  const sent: Record<string, string> = {};
  let deliveryFailed = false;
  if (!dryRun) {
    if (result.alerts.length) {
      const fp = fingerprint([day, ...result.alerts]);
      const gate = await shouldSendAlert(sb, BREACH_ALERT_KEY, fp);
      sent.breach = gate.reason;
      if (gate.send) {
        const r = await sendOpsAlert({
          subject: `Spend/cron breach ${day}: ${result.alerts.length}`,
          html: result.alerts.map((a) => `• ${a}`).join('<br>'),
          dedupe: { key: BREACH_ALERT_KEY, fingerprint: fp },
        });
        if (!r.ok) { deliveryFailed = true; sent.breach = `delivery_failed: ${r.error ?? 'unknown'}`; }
      }
    }
    if (now.getUTCHours() >= DIGEST_HOUR_UTC) {
      const fp = fingerprint([day]);
      const gate = await shouldSendAlert(sb, DIGEST_ALERT_KEY, fp);
      sent.digest = gate.reason;
      if (gate.send) {
        const r = await sendOpsAlert({ ...digest, dedupe: { key: DIGEST_ALERT_KEY, fingerprint: fp } });
        if (!r.ok) { deliveryFailed = true; sent.digest = `delivery_failed: ${r.error ?? 'unknown'}`; }
      }
    }
  }

  const unknown = [
    ...(result.spend.kind === 'unknown' ? [result.spend.reason] : []),
    ...(result.cronUnknown ? [result.cronUnknown] : []),
  ];
  return NextResponse.json({
    ok: !deliveryFailed,
    dryRun,
    day,
    spend: result.spend,
    alerts: result.alerts,
    unknown,
    cronJobs: result.cron?.length ?? null,
    sent,
    digest: digest.subject,
  }, { status: deliveryFailed ? 502 : 200 });
}

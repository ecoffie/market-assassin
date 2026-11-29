/**
 * GET /api/cron/ops-alert-digest: the once-daily ops digest, with the weekly summary on Mondays (UTC) or ?weekly=1.
 * Design: tasks/ops-alert-policy-2026-11-29.md; logic: src/lib/ops/alert-incidents.ts renderDigest.
 *
 * Reads ops_incidents (every source: ops alerts and the cron watchdog) and the last 7 days of ops_alert_fires.
 * Posts one Slack message through sendOpsAlert, or nothing on a quiet non-weekly day. ?dry=1 returns the digest
 * without posting. Read-only apart from the post (and its ops_alert_fires row).
 *
 * Auth: the CRON_SECRET bearer the dispatcher sends; ?test=true also accepts verified admin auth.
 * A cron_jobs row is added only after the route is proven on production (deploy first, then the row).
 */
import { NextRequest, NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';
import { sendOpsAlert } from '@/lib/ops-alert';
import { renderDigest, type FireRow, type OpsIncidentRow } from '@/lib/ops/alert-incidents';
import { getWriteClient } from '@/lib/supabase/server-clients';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const isTest = request.nextUrl.searchParams.get('test') === 'true';
  const auth = await authorizeCronRequest(request, { isTest });
  if (!auth.ok) return auth.response;

  const now = new Date();
  const weekly = request.nextUrl.searchParams.get('weekly') === '1' || now.getUTCDay() === 1;
  const dry = request.nextUrl.searchParams.get('dry') === '1' || isTest;
  const sb = getWriteClient();

  const { data: rows, error: rowsErr } = await sb.from('ops_incidents').select('*');
  if (rowsErr) return NextResponse.json({ success: false, failure: `ops_incidents read: ${rowsErr.message}` }, { status: 500 });
  // The fires log may not exist yet (migration not applied): the digest still runs, with weekly send counts unknown.
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const { data: fires, error: firesErr } = await sb.from('ops_alert_fires').select('alert_key, ok, sent_at').gte('sent_at', since);

  const digest = renderDigest((rows ?? []) as OpsIncidentRow[], firesErr ? [] : ((fires ?? []) as FireRow[]), now, weekly);
  const html = digest && firesErr && weekly
    ? `${digest.html}<p>Alerts-sent counts are UNKNOWN: ops_alert_fires could not be read (${firesErr.message}).</p>`
    : digest?.html;

  let posted: boolean | 'dry' | 'quiet' = digest ? false : 'quiet';
  if (digest && dry) posted = 'dry';
  else if (digest) posted = (await sendOpsAlert({ subject: digest.subject, html: html!, alertKey: weekly ? 'ops-weekly' : 'ops-digest' })).ok;

  return NextResponse.json(
    { success: posted !== false, weekly, posted, subject: digest?.subject ?? null, html: dry ? html ?? null : undefined, fires_readable: !firesErr },
    { status: posted === false ? 502 : 200, headers: { 'cache-control': 'no-store' } },
  );
}

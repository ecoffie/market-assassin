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
import { fetchAllPaged } from '@/lib/supabase/paged-read';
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

  // Only what the digest can show: open incidents plus anything resolved in the last 7 days (the weekly window). Both
  // reads are paged, so neither is silently truncated at PostgREST's 1,000-row cap.
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  let rows: OpsIncidentRow[];
  try {
    rows = await fetchAllPaged<OpsIncidentRow>(() => sb.from('ops_incidents').select('*')
      .or(`status.neq.resolved,resolved_at.gte.${since}`).order('incident_key', { ascending: true }));
  } catch (e) {
    return NextResponse.json({ success: false, failure: `ops_incidents read: ${(e as Error).message}` }, { status: 500 });
  }
  // The fires log may not exist yet (migration not applied): the digest still runs, with weekly send counts UNKNOWN.
  let fires: FireRow[] = [];
  let firesErr: { message: string } | null = null;
  try {
    fires = await fetchAllPaged<FireRow>(() => sb.from('ops_alert_fires').select('alert_key, ok, sent_at')
      .gte('sent_at', since).order('id', { ascending: true }));
  } catch (e) {
    firesErr = { message: (e as Error).message };
  }

  const digest = renderDigest(rows, firesErr ? [] : fires, now, weekly);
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

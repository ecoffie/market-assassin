/**
 * /api/cron/snapshot-metrics
 *
 * Writes ONE daily_metric_snapshots row per metric for "today" (UTC) so the admin
 * dashboard can chart trends instead of recomputing from raw events each load.
 * Fired by the cron dispatcher (cron_jobs row), NOT a vercel.json cron.
 *
 * Metrics captured:
 *   dau                  — distinct users with email_open/link_click TODAY
 *   wau                  — distinct such users in the trailing 7 days
 *   new_signups          — user_notification_settings rows created TODAY
 *   total_users          — total user_notification_settings rows
 *   profile_complete     — users whose NAICS != the 5-code default (matches dashboard)
 *   alerts_sent          — alert_log rows delivery_status='sent' TODAY
 *   zero_alert_users_7d  — active+NAICS users with 0 opps in the last 7 days
 *   setup_emails_sent    — account-setup/welcome/reminder emails sent TODAY
 *   pursuit_owners / pursuit_owners_with_uei / active_accounts / active_accounts_with_uei
 *                        — customer UEI coverage (src/lib/data-core/uei-coverage.ts). Point-in-time
 *                          (as of the run, not the snapshot date). Written only when every read
 *                          succeeds; on any failure the four keys are skipped (unknown), the
 *                          other metrics still land, and the response carries uei_coverage_error.
 *
 * Idempotent: re-running the same day overwrites that day's rows (upsert).
 * ?date=YYYY-MM-DD backfills a specific day. With no ?date, defaults to YESTERDAY
 * (UTC) — the cron fires at 00:00 UTC, so "today" has no data yet; snapshotting the
 * just-closed day captures a full day's alerts/engagement instead of zeros.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getReadClient, getWriteClient, getCountClient } from '@/lib/supabase/server-clients';
import { isExcludedFromMetrics } from '@/lib/mindy/campaign-exclusions';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';
import { computeUeiCoverage } from '@/lib/data-core/uei-coverage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Heavy analytics scans (engagement, settings, alert_log) → read replica when
// configured. The single upsert at the end uses the primary write client. There
// is no read-after-write here (reads all run BEFORE the write), so this split is safe.
function sbRead() {
  return getReadClient();
}
function sbWrite() {
  return getWriteClient();
}
// Head-counts MUST NOT go to the replica — it 400s every HEAD request, which this
// file then recorded as a real 0 for nine days. See getCountClient().
function sbCount() {
  return getCountClient();
}

const DEFAULT_NAICS_SET = new Set(['541512', '541611', '541330', '541990', '561210']);

/** Like fetchAll, but a page error THROWS (a truncated read must never become a smaller count). */
async function fetchAllStrict<T>(label: string, q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await q(from, from + PAGE - 1);
    if (error) throw new Error(`${label}: ${error.message}`);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

async function fetchAll<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null }>): Promise<T[]> {
  const out: T[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data } = await q(from, from + PAGE - 1);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

export async function GET(request: NextRequest) {
  // Server-side authorization FIRST, before any read, write or send. Only the CRON_SECRET bearer the
  // dispatcher sends runs this job; a caller-set header never does.
  const auth = await authorizeCronRequest(request, { isTest: false });
  if (!auth.ok) return auth.response;
  const supabase = sbRead();
  const url = new URL(request.url);

  // No ?date → snapshot YESTERDAY (the just-closed UTC day). The cron fires at 00:00
  // UTC; using new Date() here would summarize a day that has barely begun → all zeros.
  const yesterday = new Date(Date.now() - 86400_000).toISOString().split('T')[0];
  const today = url.searchParams.get('date') || yesterday;
  const dayStart = `${today}T00:00:00.000Z`;
  const dayEnd = `${today}T23:59:59.999Z`;
  const sevenDaysAgo = new Date(new Date(today).getTime() - 6 * 86400_000).toISOString().split('T')[0];
  const sevenDaysAgoIso = `${sevenDaysAgo}T00:00:00.000Z`;

  const metrics: Record<string, number> = {};
  let ueiCoverageError: string | null = null;

  try {
    // --- engagement: DAU (today) + WAU (trailing 7 days) ---
    const engagement = await fetchAll<{ user_email: string | null; created_at: string }>((from, to) =>
      supabase
        .from('user_engagement')
        .select('user_email, created_at')
        .in('event_type', ['email_open', 'link_click'])
        .gte('created_at', sevenDaysAgoIso)
        .lte('created_at', dayEnd)
        .range(from, to),
    );
    const dau = new Set<string>();
    const wau = new Set<string>();
    for (const r of engagement) {
      const e = (r.user_email || '').toLowerCase();
      if (!e || isExcludedFromMetrics(e)) continue; // skip comp/advocate/partner
      wau.add(e);
      if ((r.created_at || '') >= dayStart) dau.add(e);
    }
    metrics.dau = dau.size;
    metrics.wau = wau.size;

    // --- users: total, new today, profile-complete (custom NAICS) ---
    // Exclude comp/advocate/partner accounts from every user count.
    const settingsAll = await fetchAll<{ user_email: string | null; naics_codes: string[] | null; created_at: string | null }>((from, to) =>
      supabase
        .from('user_notification_settings')
        .select('user_email, naics_codes, created_at')
        .range(from, to),
    );
    const settings = settingsAll.filter((s) => !isExcludedFromMetrics(s.user_email));
    metrics.total_users = settings.length;
    metrics.new_signups = settings.filter((s) => (s.created_at || '') >= dayStart && (s.created_at || '') <= dayEnd).length;
    metrics.profile_complete = settings.filter((s) => {
      const codes = s.naics_codes || [];
      return codes.length > 0 && !codes.every((c) => DEFAULT_NAICS_SET.has(String(c)));
    }).length;

    // --- alerts sent today + zero-alert users (7d) ---
    const alertLogs = await fetchAll<{ user_email: string; opportunities_count: number | null; sent_at: string | null }>((from, to) =>
      supabase
        .from('alert_log')
        .select('user_email, opportunities_count, sent_at')
        .gte('alert_date', sevenDaysAgo)
        .eq('delivery_status', 'sent')
        .range(from, to),
    );
    metrics.alerts_sent = alertLogs.filter((r) => (r.sent_at || '') >= dayStart && (r.sent_at || '') <= dayEnd).length;
    const oppByUser = new Map<string, number>();
    for (const r of alertLogs) {
      const e = (r.user_email || '').toLowerCase();
      if (isExcludedFromMetrics(e)) continue;
      oppByUser.set(e, (oppByUser.get(e) || 0) + (r.opportunities_count || 0));
    }
    const activeNaics = await fetchAll<{ user_email: string; naics_codes: string[] | null }>((from, to) =>
      supabase
        .from('user_notification_settings')
        .select('user_email, naics_codes')
        .eq('alerts_enabled', true)
        .eq('is_active', true)
        .range(from, to),
    );
    metrics.zero_alert_users_7d = activeNaics.filter(
      (u) => !isExcludedFromMetrics(u.user_email) && (u.naics_codes || []).length > 0 && !(oppByUser.get((u.user_email || '').toLowerCase()) || 0),
    ).length;

    // --- setup/onboarding emails sent today ---
    // Count-only: head+exact count transfers NO rows (was pulling every matching row
    // just to read .length). Same number, a fraction of the memory/IO.
    //
    // sbCount(), NOT supabase(sbRead): the replica 400s every HEAD, and head:true
    // IS a HEAD. This previously recorded a real 0 for nine days (07-07 → 07-15,
    // 190 emails erased) because the 400 was swallowed and `count ?? 0` made it
    // look like a genuine zero. Errors are surfaced now for the same reason: a
    // missing metric is recoverable, a fabricated one silently isn't.
    {
      const { count, error } = await sbCount()
        .from('email_provider_sends')
        .select('id', { count: 'exact', head: true })
        .in('email_type', ['mi_account_setup', 'market_intelligence_welcome', 'profile_reminder', 'bootcamp_profile_setup'])
        .gte('sent_at', dayStart)
        .lte('sent_at', dayEnd);
      if (error) throw new Error(`snapshot-metrics: setup_emails_sent count failed: ${error.message}`);
      metrics.setup_emails_sent = count ?? 0;
    }

    // --- the moat: the recompete change log ---
    // USASpending has no "as of" query — the nightly sync UPSERTS, so yesterday's value
    // is gone the moment it changes, upstream keeps no copy, and nothing can backfill it
    // at any price. `recompete_changes` is therefore the one asset here that money cannot
    // buy, only time. Capturing its SIZE and its DAILY RATE is what turns "trust us, it's
    // accruing" into a chart — and it means the number is never hand-typed into a strategy
    // doc, where it would go stale the next morning.
    //
    // This also makes a stalled recorder VISIBLE. An empty log because nothing drifted and
    // an empty log because the cron died look identical, and the second one costs history
    // that cannot be recovered. A flat `_total` across days is the alarm.
    //
    // Same discipline as setup_emails_sent above: throw on error, never coalesce an
    // unknown to 0. A fabricated zero here would quietly assert "the moat stopped growing".
    {
      const { count, error } = await sbCount()
        .from('recompete_changes')
        .select('id', { count: 'exact', head: true });
      if (error) throw new Error(`snapshot-metrics: recompete_changes_total count failed: ${error.message}`);
      metrics.recompete_changes_total = count ?? 0;
    }
    {
      const { count, error } = await sbCount()
        .from('recompete_changes')
        .select('id', { count: 'exact', head: true })
        .gte('observed_at', dayStart)
        .lte('observed_at', dayEnd);
      if (error) throw new Error(`snapshot-metrics: recompete_changes_new count failed: ${error.message}`);
      metrics.recompete_changes_new = count ?? 0;
    }

    // --- customer UEI coverage (outcome-loop readiness) ---
    // Isolated: a failure here skips ONLY these four keys (a missing row reads as unknown), never writes a 0,
    // and never blocks the other metrics. Every read is paged with errors surfaced (fetchAllStrict).
    // Point-in-time: never written on a ?date= backfill (today's coverage is not that day's history).
    if (url.searchParams.get('date')) ueiCoverageError = 'skipped: point-in-time metric is not written on a ?date= backfill';
    else try {
      const [owners, active, profiles] = await Promise.all([
        fetchAllStrict<{ user_email: string | null }>('user_pipeline', (from, to) =>
          supabase.from('user_pipeline').select('user_email').order('id').range(from, to)),
        fetchAllStrict<{ user_email: string | null }>('user_notification_settings', (from, to) =>
          supabase.from('user_notification_settings').select('user_email').eq('is_active', true).order('user_email').range(from, to)),
        fetchAllStrict<{ user_email: string | null; uei: string | null }>('user_identity_profile', (from, to) =>
          supabase.from('user_identity_profile').select('user_email, uei').not('uei', 'is', null).order('user_email').range(from, to)),
      ]);
      Object.assign(metrics, computeUeiCoverage({
        pursuitOwnerEmails: owners.map((r) => r.user_email),
        activeAccountEmails: active.map((r) => r.user_email),
        profiles,
        isExcluded: (e) => isExcludedFromMetrics(e),
      }));
    } catch (e) {
      ueiCoverageError = e instanceof Error ? e.message : String(e);
    }

    // --- upsert one row per metric for the day ---
    const rows = Object.entries(metrics).map(([metric_key, value]) => ({
      snapshot_date: today,
      metric_key,
      value,
      updated_at: new Date().toISOString(),
    }));
    const { error } = await sbWrite()
      .from('daily_metric_snapshots')
      .upsert(rows, { onConflict: 'snapshot_date,metric_key' });
    if (error) {
      return NextResponse.json({ success: false, error: error.message, metrics }, { status: 500 });
    }

    return NextResponse.json({ success: true, date: today, captured: rows.length, metrics, ...(ueiCoverageError ? { uei_coverage_error: ueiCoverageError } : {}) });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'snapshot failed', metrics },
      { status: 500 },
    );
  }
}

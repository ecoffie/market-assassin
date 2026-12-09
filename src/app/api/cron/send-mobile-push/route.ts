/**
 * /api/cron/send-mobile-push — "N new opportunities" push for users of the Mindy app.
 *
 * Deliberately a SEPARATE job from daily-alerts: nothing here can slow or crash the email
 * send loop (the May 28–31 Mindy Insights incident). It reads what daily-alerts already
 * DELIVERED today (alert_log, alert_type='daily', delivery_status='sent', count > 0) and
 * pushes to those users' registered devices (mobile_push_tokens).
 *
 * Exactly-once per user/day: a mobile_push_log row is inserted as a CLAIM before sending
 * (unique user_email+push_date+push_type); a re-run skips anyone already claimed.
 *
 * Gates: MOBILE_PUSH_ENABLED='true' and at least one provider configured (APNs / FCM).
 * Schedule: cron_jobs row `send-mobile-push`, after the daily-alerts window.
 * Auth: dispatcher `Bearer $CRON_SECRET` (authorizeCronRequest). `?preview=1` (read-only report of
 * who would be pushed) also accepts admin auth.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { fetchAllPaged } from '@/lib/supabase/paged-read';
import { reportCronOutcome } from '@/lib/cron-self-report';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';
import { pushProvidersConfigured, sendPushToDevices } from '@/lib/push/send';
import { dailyAlertMessage } from '@/lib/push/messages';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const JOB = 'send-mobile-push';
const PUSH_TYPE = 'daily_alert';
const BUDGET_MS = 90_000;
/** Lease duration before an interrupted `status='claimed'` row becomes reclaimable (>2× maxDuration=120s). */
export const PUSH_CLAIM_LEASE_MS = 5 * 60 * 1000;

type TokenRow = { user_email: string; token: string; platform: 'ios' | 'android'; last_seen_at: string };
type AlertRow = { user_email: string; opportunities_count: number | null };
type PushLogRow = { user_email: string; status: string; sent_count: number | null; created_at: string };
type RetryableClaim = { priorStatus: 'claimed' | 'failed'; createdAt: string };

/**
 * Distinguish uncertain transport failures (provider may have accepted the push before the
 * response was lost) from definitive provider rejections (4xx/5xx/config).
 */
const AMBIGUOUS_PROVIDER_ERROR_RE = /timeout|timed out|abort|reset|socket|network|fetch failed|epipe|goaway/i;
function hasUncertainProviderError(errors: string[]): boolean {
  if (errors.length === 0) return true;
  return errors.some((e) => !e || AMBIGUOUS_PROVIDER_ERROR_RE.test(e));
}

export async function GET(request: NextRequest) {
  // A real run needs the dispatcher's CRON_SECRET bearer; ?preview=1 (read-only) also accepts admin auth.
  const preview = request.nextUrl.searchParams.get('preview') === '1';
  const auth = await authorizeCronRequest(request, { isTest: preview });
  if (!auth.ok) return auth.response;

  if (process.env.MOBILE_PUSH_ENABLED !== 'true') {
    return NextResponse.json({ success: true, skipped: true, reason: 'MOBILE_PUSH_ENABLED is not true' });
  }
  const providers = pushProvidersConfigured();
  if (!providers.ios && !providers.android) {
    await reportCronOutcome(JOB, 'error', 'no push provider configured (APNS_* / FCM_SERVICE_ACCOUNT_JSON)');
    return NextResponse.json({ success: false, error: 'no push provider configured', providers }, { status: 500 });
  }

  const started = Date.now();
  const date = request.nextUrl.searchParams.get('date') || new Date().toISOString().split('T')[0];
  const db = getWriteClient();

  try {
    // 1. Every active device, grouped by user.
    const tokens = await fetchAllPaged<TokenRow>(() =>
      db.from('mobile_push_tokens').select('user_email, token, platform').is('disabled_at', null).order('id')); // truncation-ok: fetchAllPaged pages with .range() until drained
    const emails = [...new Set(tokens.map((token) => token.user_email))];

    // 2. Who among them got a non-empty daily alert today, and who was already pushed vs retryable.
    // Completed (`sent`, `no_device`), ambiguous/partial sends (`ambiguous` or `sent_count > 0`),
    // and live `claimed` rows (< PUSH_CLAIM_LEASE_MS) stay deduplicated. Stale `claimed` rows
    // (worker died before sending) and definitive `failed` rows (`sent_count === 0`) are retryable.
    const delivered = new Map<string, number>();
    const done = new Set<string>();
    const retryable = new Map<string, RetryableClaim>();
    for (let i = 0; i < emails.length; i += 200) {
      const chunk = emails.slice(i, i + 200);
      const { data: alerts, error: alertErr } = await db
        .from('alert_log')
        .select('user_email, opportunities_count')
        .eq('alert_date', date)
        .eq('alert_type', 'daily')
        .eq('delivery_status', 'sent')
        .in('user_email', chunk);
      if (alertErr) throw new Error(`alert_log read failed: ${alertErr.message}`);
      for (const a of (alerts || []) as AlertRow[]) {
        const n = Number(a.opportunities_count);
        if (Number.isFinite(n) && n > 0) delivered.set(a.user_email, n);
      }
      const { data: logs, error: logErr } = await db
        .from('mobile_push_log')
        .select('user_email, status, sent_count, created_at') // truncation-ok: bounded by .in() of a 200-email chunk, one row per user per date+type
        .eq('push_date', date)
        .eq('push_type', PUSH_TYPE)
        .in('user_email', chunk);
      if (logErr) throw new Error(`mobile_push_log read failed: ${logErr.message}`);
      for (const l of (logs || []) as PushLogRow[]) {
        const sentCount = typeof l.sent_count === 'number' ? l.sent_count : 0;
        // Completed (`sent`, `no_device`), already-dispatched (`dispatching` — provider may have
        // accepted the push before a crash or failed status write), ambiguous/partial sends, and
        // live `claimed` rows (< PUSH_CLAIM_LEASE_MS) stay deduplicated. Only stale `claimed` rows
        // (proven never to have reached the `dispatching` barrier) and definitive `failed` rows
        // (`sent_count === 0`) are retryable.
        if (
          sentCount > 0 ||
          l.status === 'sent' ||
          l.status === 'no_device' ||
          l.status === 'ambiguous' ||
          l.status === 'dispatching'
        ) {
          done.add(l.user_email);
          continue;
        }
        if (l.status === 'failed') {
          retryable.set(l.user_email, { priorStatus: 'failed', createdAt: l.created_at });
          continue;
        }
        if (l.status === 'claimed') {
          const claimedAtMs = Date.parse(l.created_at);
          if (Number.isFinite(claimedAtMs) && started - claimedAtMs >= PUSH_CLAIM_LEASE_MS) {
            retryable.set(l.user_email, { priorStatus: 'claimed', createdAt: l.created_at });
          } else {
            // Live claim within lease window: leave alone so an active worker is never duplicated.
            done.add(l.user_email);
          }
          continue;
        }
        // Unknown status: fail closed (deduplicate rather than risk double-notifying).
        done.add(l.user_email);
      }
    }

    const pending = [...delivered.entries()].filter(([email]) => !done.has(email));
    if (preview) {
      return NextResponse.json({
        success: true, preview: true, date, providers,
        devices: tokens.length, usersWithDevices: emails.length,
        alertedToday: delivered.size, alreadyPushed: done.size, retryable: retryable.size, wouldPush: pending.length,
      });
    }

    let pushed = 0, failedUsers = 0, statusWriteFailures = 0, sentDevices = 0, disabled = 0, outOfBudget = 0;
    const sampleErrors: string[] = [];
    for (const [email, count] of pending) {
      if (Date.now() - started > BUDGET_MS) { outOfBudget = pending.length - pushed - failedUsers; break; }

      const prior = retryable.get(email);
      const claimIso = new Date().toISOString();
      if (prior) {
        // Atomically reclaim stale `claimed` (never dispatched) or definitively `failed` row via CAS.
        const { data: reclaimed, error: reclaimErr } = await db.from('mobile_push_log')
          .update({ status: 'claimed', error: null, created_at: claimIso }) // truncation-ok: single-row CAS update keyed by unique (user_email, push_date, push_type)
          .eq('user_email', email)
          .eq('push_date', date)
          .eq('push_type', PUSH_TYPE)
          .eq('status', prior.priorStatus)
          .eq('sent_count', 0)
          .eq('created_at', prior.createdAt)
          .select('user_email'); // truncation-ok: single-row CAS update keyed by unique (user_email, push_date, push_type)
        if (reclaimErr) throw new Error(`reclaim failed: ${reclaimErr.message}`);
        if (!Array.isArray(reclaimed) || reclaimed.length === 0) continue;
      } else {
        // Claim first — a duplicate (another run got here) is a skip, not an error.
        const { error: claimErr } = await db.from('mobile_push_log')
          .insert({ user_email: email, push_date: date, push_type: PUSH_TYPE, status: 'claimed', sent_count: 0, created_at: claimIso });
        if (claimErr) {
          if (claimErr.code === '23505') continue;
          throw new Error(`claim failed: ${claimErr.message}`);
        }
      }

      let activeDevices: TokenRow[];
      try {
        // An owner may have signed out or the token may have moved since the initial scan.
        activeDevices = await fetchAllPaged<TokenRow>(() =>
          db.from('mobile_push_tokens').select('user_email, token, platform, last_seen_at') // truncation-ok: fetchAllPaged uses .range() until drained
            .eq('user_email', email).is('disabled_at', null).order('id'));
      } catch {
        failedUsers++;
        if (sampleErrors.length < 5) sampleErrors.push('Could not recheck active device ownership');
        continue;
      }

      // Durable dispatch barrier (Reviewer B on #1916): persist `status='dispatching'` BEFORE calling
      // APNs/FCM. If the worker crashes or the final status write fails after provider acceptance,
      // the row remains `dispatching` and is NEVER reclaimed/re-sent on later runs. Conversely, if
      // this transition fails, we never call the provider so the `claimed` row stays safely reclaimable.
      const { data: dispatchEntered, error: dispatchErr } = await db.from('mobile_push_log')
        .update({ status: 'dispatching' }) // truncation-ok: single-row CAS update keyed by unique (user_email, push_date, push_type)
        .eq('user_email', email)
        .eq('push_date', date)
        .eq('push_type', PUSH_TYPE)
        .eq('status', 'claimed')
        .eq('created_at', claimIso)
        .select('user_email'); // truncation-ok: single-row CAS update keyed by unique (user_email, push_date, push_type)
      if (dispatchErr || !Array.isArray(dispatchEntered) || dispatchEntered.length === 0) {
        failedUsers++;
        if (dispatchErr) {
          const msg = `dispatch barrier failed: ${dispatchErr.message}`;
          console.error('[send-mobile-push]', msg);
          if (sampleErrors.length < 5) sampleErrors.push(msg);
        }
        continue;
      }

      let status: 'sent' | 'failed' | 'no_device' | 'ambiguous';
      let sentForUser = 0;
      let errText: string | null = null;
      try {
        const outcome = activeDevices?.length
          ? await sendPushToDevices(db, email, activeDevices, dailyAlertMessage(count))
          : { devices: 0, sent: 0, disabled: 0, errors: [], uncertain: false };
        sentDevices += outcome.sent;
        disabled += outcome.disabled;
        sentForUser = outcome.sent;
        const isUncertain = outcome.uncertain !== undefined
          ? outcome.uncertain
          : hasUncertainProviderError(outcome.errors);
        status = outcome.devices === 0
          ? 'no_device'
          : outcome.sent > 0
            ? 'sent'
            : isUncertain
              ? 'ambiguous'
              : 'failed';
        if (status === 'sent') pushed++; else failedUsers++;
        if (outcome.errors.length) {
          errText = outcome.errors[0];
          if (sampleErrors.length < 5) sampleErrors.push(...outcome.errors.slice(0, 5 - sampleErrors.length));
        }
      } catch (sendErr) {
        // Provider threw mid-dispatch (ambiguous whether any device received a push): retain deduplication.
        status = 'ambiguous';
        failedUsers++;
        errText = sendErr instanceof Error ? sendErr.message : String(sendErr);
        if (sampleErrors.length < 5) sampleErrors.push(errText);
      }

      const updateFields: Record<string, unknown> = { status, error: errText };
      // Unknown is never zero: on an ambiguous outcome we do not know how many devices received the push.
      if (status !== 'ambiguous') updateFields.sent_count = sentForUser;
      const { error: updErr } = await db.from('mobile_push_log')
        .update(updateFields)
        .eq('user_email', email).eq('push_date', date).eq('push_type', PUSH_TYPE);
      if (updErr) {
        statusWriteFailures++;
        const msg = `status update failed: ${updErr.message}`;
        console.error('[send-mobile-push]', msg);
        if (sampleErrors.length < 5) sampleErrors.push(msg);
      }
    }

    const summary = {
      success: true, date, providers, pending: pending.length,
      pushedUsers: pushed, failedUsers, statusWriteFailures, sentDevices, disabledTokens: disabled,
      remaining: outOfBudget, sampleErrors, ms: Date.now() - started,
    };
    const degraded = failedUsers > 0 || statusWriteFailures > 0 || outOfBudget > 0;
    await reportCronOutcome(JOB, degraded ? 'partial' : 'success',
      failedUsers > 0 || statusWriteFailures > 0
        ? `${failedUsers} users failed, ${statusWriteFailures} status write failures: ${sampleErrors[0] || ''}`
        : undefined);
    return NextResponse.json(summary);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await reportCronOutcome(JOB, 'error', message);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

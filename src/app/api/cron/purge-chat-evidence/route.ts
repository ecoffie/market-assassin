/**
 * Daily purge of quality-sample evidence older than 30 days (option A retention; src/lib/chat/evidence-purge.ts), and
 * of the reviewer notes on those messages (ask_mindy_answer_labels.free_text_reason, ask_mindy_label_overrides
 * .override_reason; verdicts kept). A failed note purge is a failed run (alert + 500), never done.
 *
 * Auth: `Authorization: Bearer $CRON_SECRET` only (x-cron-dispatch never authorizes). `?dry_run=1` counts the first page
 * of expired rows and changes nothing. A failed read or write, or a backlog left at the batch limit, sends an ops alert
 * and returns a non-200 status: a failed cleanup is never silent.
 *
 * BLOCKED: needs a cron_jobs row (production DB write, Eric). Exact row in the PR description.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { sendOpsAlert } from '@/lib/ops-alert';
import { purgeExpiredEvidence, type ExpiredRow, type PurgeDb } from '@/lib/chat/evidence-purge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!hasValidCronSecret(request)) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    const alert = await sendOpsAlert({ subject: 'Chat evidence purge did not run: Supabase not configured', html: '<p>Expired quality-sample evidence was NOT deleted.</p>' });
    // An undelivered alert is reported in the run's response (the dispatcher records it), never dropped.
    return NextResponse.json({ success: false, error: 'Supabase not configured', alert_delivered: alert.ok, alert_error: alert.error ?? null }, { status: 500 });
  }
  const sb = createClient(url, key);
  const db: PurgeDb = {
    expired: (cutoff, limit) => sb.from('mindy_chat_messages')
      .select('id, trace')
      .lt('created_at', cutoff)
      .not('trace->evidence', 'is', null)
      .order('created_at', { ascending: true })
      .limit(limit) as unknown as PromiseLike<{ data: ExpiredRow[] | null; error: { message: string } | null }>,
    update: (id, trace) => sb.from('mindy_chat_messages').update({ trace }).eq('id', id) as unknown as PromiseLike<{ error: { message: string } | null }>,
    clearNotesFor: async (ids) => {
      const l = await sb.from('ask_mindy_answer_labels').update({ free_text_reason: null }).in('message_id', ids).not('free_text_reason', 'is', null);
      if (l.error) return { error: { message: `labels: ${l.error.message}` } };
      const o = await sb.from('ask_mindy_label_overrides').update({ override_reason: null }).in('message_id', ids).not('override_reason', 'is', null);
      return { error: o.error ? { message: `overrides: ${o.error.message}` } : null };
    },
    clearNotesOlderThan: async (cutoff) => {
      const l = await sb.from('ask_mindy_answer_labels').update({ free_text_reason: null }).lt('labelled_at', cutoff).not('free_text_reason', 'is', null);
      if (l.error) return { error: { message: `labels: ${l.error.message}` } };
      const o = await sb.from('ask_mindy_label_overrides').update({ override_reason: null }).lt('created_at', cutoff).not('override_reason', 'is', null);
      return { error: o.error ? { message: `overrides: ${o.error.message}` } : null };
    },
  };
  const dryRun = request.nextUrl.searchParams.get('dry_run') === '1';
  let r: Awaited<ReturnType<typeof purgeExpiredEvidence>>;
  try {
    r = await purgeExpiredEvidence(db, { now: new Date(), dryRun });
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 160);
    const alert = await sendOpsAlert({
      subject: 'Chat evidence purge FAILED: expired evidence was not deleted',
      html: `<p>The purge threw: ${message.replace(/</g, '&lt;')}. Evidence past 30 days must not be kept (option A).</p>`,
    });
    return NextResponse.json({ success: false, error: message, alert_delivered: alert.ok, alert_error: alert.error ?? null }, { status: 500 });
  }
  if (!r.ok || (!dryRun && r.remaining === 'more')) {
    const alert = await sendOpsAlert({
      subject: r.ok ? 'Chat evidence purge left a backlog: expired evidence remains' : 'Chat evidence purge FAILED: expired evidence was not deleted',
      html: `<p>${r.ok ? `Purged ${r.purged} trace(s) older than ${r.cutoff}; more remain past the batch limit.` : `Purged ${r.purged} before failing: ${(r.error ?? '').replace(/</g, '&lt;')}.`} Evidence past 30 days must not be kept (option A).</p>`,
    });
    // An undelivered alert is reported in the run's response (the dispatcher records it), and makes the run a 500.
    return NextResponse.json({ success: false, result: r, alert_delivered: alert.ok, alert_error: alert.error ?? null }, { status: r.ok && alert.ok ? 202 : 500 });
  }
  return NextResponse.json({ success: true, result: r });
}

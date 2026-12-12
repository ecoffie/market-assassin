/**
 * Daily quality sample of Ask Mindy answers, INTERNAL AND TEST ACCOUNTS ONLY (#2970 task 3; Eric 2026-12-12).
 * Logic: src/lib/chat/eval/quality-sample.ts.
 *
 * Auth: `Authorization: Bearer $CRON_SECRET` only (x-cron-dispatch never authorizes). `?dry_run=1` samples and scores
 * but sends no alert; the report is returned (no addresses: accounts are `account_<n>`).
 * Env (all optional): QUALITY_SAMPLE_LIMIT (default 20), QUALITY_SAMPLE_TEST_ACCOUNTS (exact support test addresses),
 * ASK_MINDY_QUALITY_JUDGE_MODEL (a judge from another family than the answering model, e.g. an OpenRouter
 * `<maker>/<model>`; unset = grounded checks read unknown).
 *
 * BLOCKED: needs a cron_jobs row (production DB write, Eric). Exact row in the PR description.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { sendOpsAlert } from '@/lib/ops-alert';
import { judgeFor } from '@/lib/chat/eval/quality-sample-judge';
import {
  INTERNAL_DOMAIN, qualityAlert, qualityReport, sampleInternalAnswers, scoreSample, testAccountsFromEnv,
  type MessageRow, type SampleDb, type SessionRow,
} from '@/lib/chat/eval/quality-sample';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(request: NextRequest) {
  if (!hasValidCronSecret(request)) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
  const sb = createClient(url, key);

  const dryRun = request.nextUrl.searchParams.get('dry_run') === '1';
  const limit = Math.max(1, Math.min(100, Number(process.env.QUALITY_SAMPLE_LIMIT) || 20));
  const since = new Date(Date.now() - DAY_MS);
  const testAccounts = testAccountsFromEnv();

  const db: SampleDb = {
    // The owner filter is in the query: the internal domain, or an exact listed test account.
    internalSessions: (from, tests, max) => sb.from('mindy_chat_sessions')
      .select('id, user_email')
      .gte('updated_at', from)
      .or([`user_email.ilike.*@${INTERNAL_DOMAIN}`, ...tests.map((t) => `user_email.eq."${t.replace(/"/g, '')}"`)].join(','))
      .order('updated_at', { ascending: false })
      .limit(max) as unknown as PromiseLike<{ data: SessionRow[] | null; error: { message: string } | null }>,
    messages: (ids, from) => sb.from('mindy_chat_messages')
      .select('id, session_id, role, content, created_at, trace')
      .in('session_id', ids)
      .gte('created_at', from)
      // Newest first, one page (PostgREST caps a response at 1,000 rows): the sample needs only recent answers, and the
      // sampler orders each session itself. A question older than the page reads as empty, never invented.
      .order('created_at', { ascending: false })
      .limit(1000) as unknown as PromiseLike<{ data: MessageRow[] | null; error: { message: string } | null }>,
  };

  const read = await sampleInternalAnswers(db, { since, limit, testAccounts });
  const judge = judgeFor(process.env.ASK_MINDY_QUALITY_JUDGE_MODEL);
  const scores = [];
  for (const s of read.samples) scores.push(await scoreSample(s, judge));
  const report = qualityReport(read, scores, since);
  const alert = qualityAlert(report);
  let sent: { ok: boolean; error?: string } | null = null;
  if (alert && !dryRun) sent = await sendOpsAlert(alert);
  return NextResponse.json({ success: true, dry_run: dryRun, alert: alert?.subject ?? null, sent, report });
}

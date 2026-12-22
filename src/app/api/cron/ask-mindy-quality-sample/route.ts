/**
 * Daily quality sample of Ask Mindy answers (#2970 task 3; option A, Eric 2026-12-12). Only answers that carry stored
 * evidence, from owners who are STILL eligible (internal, listed test, free plan; src/lib/chat/evidence-policy.ts), on
 * turns that touched no business information. Logic: src/lib/chat/eval/quality-sample.ts.
 *
 * Auth: `Authorization: Bearer $CRON_SECRET` only (x-cron-dispatch never authorizes). `?dry_run=1` samples and scores
 * but writes nothing and sends no alert; the report is returned (no addresses: accounts are `account_<n>`).
 * A live run upserts one verdict row per sampled message into ask_mindy_quality_sample_results (no question, answer,
 * evidence or address; migration 20261213_ask_mindy_eval_loop_tables.sql). A failed write makes the report
 * `complete: false`, the alert says the verdicts were not stored, and the run returns 500.
 * Env (all optional): QUALITY_SAMPLE_LIMIT (default 20), QUALITY_SAMPLE_TEST_ACCOUNTS (exact support test addresses),
 * ASK_MINDY_QUALITY_JUDGE_MODEL (an OpenRouter `<maker>/<model>` from another family than the answering model; called
 * with data collection denied; unset or not OpenRouter = grounded checks read unknown).
 *
 * BLOCKED: needs a cron_jobs row (production DB write, Eric). Exact row in the PR description.
 */
import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { sendOpsAlert } from '@/lib/ops-alert';
import { judgeFor } from '@/lib/chat/eval/quality-sample-judge';
import {
  persistQualitySample, qualityAlert, qualityReport, qualitySampleRow, sampleEvidenceAnswers, scoreSample, withPersistence,
  type MessageRow, type ResultStore, type SampleDb, type Score, type SessionRow,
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

  const db: SampleDb = {
    // Only rows whose trace carries evidence (stored for eligible owners only); newest first, one page.
    evidenceAnswers: (from) => sb.from('mindy_chat_messages')
      .select('id, session_id, role, content, created_at, trace')
      .eq('role', 'assistant')
      .gte('created_at', from)
      .not('trace->evidence', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1000) as unknown as PromiseLike<{ data: MessageRow[] | null; error: { message: string } | null }>,
    sessions: (ids) => sb.from('mindy_chat_sessions')
      .select('id, user_email')
      .in('id', ids)
      .limit(1000) as unknown as PromiseLike<{ data: SessionRow[] | null; error: { message: string } | null }>,
    questions: (ids, from) => sb.from('mindy_chat_messages')
      .select('id, session_id, role, content, created_at, trace')
      .in('session_id', ids)
      .eq('role', 'user')
      .gte('created_at', from)
      .order('created_at', { ascending: false })
      .limit(1000) as unknown as PromiseLike<{ data: MessageRow[] | null; error: { message: string } | null }>,
  };

  const read = await sampleEvidenceAnswers(db, { since, now: new Date(), limit });
  const judge = judgeFor(process.env.ASK_MINDY_QUALITY_JUDGE_MODEL);
  const scores: Score[] = [];
  for (const s of read.samples) scores.push(await scoreSample(s, judge));
  let report = qualityReport(read, scores, since);
  if (!dryRun) {
    const runId = randomUUID();
    const sampledAt = new Date().toISOString();
    const rows = read.samples.map((s, i) => qualitySampleRow(runId, sampledAt, s, scores[i]));
    const store: ResultStore = {
      upsert: (r) => sb.from('ask_mindy_quality_sample_results')
        .upsert(r, { onConflict: 'message_id' }) as unknown as PromiseLike<{ error: { message: string } | null }>,
    };
    report = withPersistence(report, await persistQualitySample(store, rows));
  }
  const alert = qualityAlert(report);
  let sent: { ok: boolean; error?: string } | null = null;
  if (alert && !dryRun) sent = await sendOpsAlert(alert);
  // A failed write or an undelivered alert is never a quiet 200: the dispatcher records the status.
  const loud = Boolean(report.write_error) || sent?.ok === false;
  return NextResponse.json({ success: !loud, dry_run: dryRun, alert: alert?.subject ?? null, sent, report }, { status: loud ? 500 : 200 });
}

/**
 * Daily LLM spend / failure alert (#2970 Task 1). Logic: src/lib/llm/spend-alert.ts.
 *
 * Auth: the dispatcher's `Authorization: Bearer $CRON_SECRET` (it also sends `x-cron-dispatch: 1`, which is caller-set
 * and never authorizes on its own). `?dry_run=1` reads and evaluates but sends nothing; the report is returned.
 *
 * BLOCKED: needs a cron_jobs row (production DB write, Eric), e.g. path `/api/cron/llm-spend-alert`, daily.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { sendOpsAlert } from '@/lib/ops-alert';
import { alertFor, evaluateSpendAlert, readErrorsSince, readUsageSince, BASELINE_DAYS } from '@/lib/llm/spend-alert';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(request: NextRequest) {
  if (!hasValidCronSecret(request)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
  const db = createClient(url, key);

  const dryRun = request.nextUrl.searchParams.get('dry_run') === '1';
  const now = new Date();
  const since = new Date(now.getTime() - (BASELINE_DAYS + 1) * DAY_MS);

  const usage = await readUsageSince((beforeId, limit) => {
    let q = db.from('llm_usage_log').select('id, tool, provider, job, cost_usd, created_at').order('id', { ascending: false }).limit(limit);
    if (beforeId != null) q = q.lt('id', beforeId);
    return q;
  }, since);
  const errors = await readErrorsSince((offset, limit) =>
    db.from('tool_errors')
      .select('tool_name, ai_provider, ai_model, error_message, request_params, created_at')
      .gte('created_at', since.toISOString())
      .or('ai_provider.not.is.null,ai_model.not.is.null')
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1),
  );

  const report = evaluateSpendAlert(usage, errors, now);
  const alert = alertFor(report);
  let sent: { ok: boolean; error?: string } | null = null;
  if (alert && !dryRun) sent = await sendOpsAlert(alert);

  return NextResponse.json({ success: true, dry_run: dryRun, alert: alert?.subject ?? null, sent, report });
}

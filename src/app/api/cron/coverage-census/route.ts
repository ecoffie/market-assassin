/**
 * Cron: daily forecast bureau census (Phase 2 of docs/PLAN-data-coverage-loop.md).
 *
 * Snapshots `source_agency × bureau × count` from agency_forecasts into data_coverage_census. Measurement only —
 * it writes no forecast data, so it is not a data collector. Auth: the dispatcher's `Authorization: Bearer
 * $CRON_SECRET` (+ `x-cron-dispatch: 1`), never `x-vercel-cron` (the decision-makers lesson: the first fire 401'd).
 *
 * BLOCKED until (Eric): the 20261213_data_coverage_gaps.sql migration is applied with --only, and a cron_jobs row
 * exists — see the PR for the exact row. Before the migration, the insert fails and the run reports 'error'.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { reportCronOutcome } from '@/lib/cron-self-report';
import { countForecastBureaus } from '@/lib/coverage/bureau-census';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const JOB_NAME = 'coverage-census';

export async function GET(request: NextRequest) {
  if (!hasValidCronSecret(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: 'Supabase not configured' }, { status: 500 });
  const sb = createClient(url, key, { auth: { persistSession: false } });
  const dry = request.nextUrl.searchParams.get('dry') === '1';

  try {
    const census = await countForecastBureaus((afterId, limit) => {
      let q = sb.from('agency_forecasts').select('id,source_agency,bureau').order('id', { ascending: true }).limit(limit);
      if (afterId) q = q.gt('id', afterId);
      return q as unknown as PromiseLike<{ data: Array<{ id: string; source_agency: string | null; bureau: string | null }> | null; error: { message: string } | null }>;
    });
    const takenAt = new Date().toISOString();
    if (dry) {
      return NextResponse.json({ success: true, dry: true, taken_at: takenAt, total: census.total, pages: census.pages, groups: census.rows.length, top: census.rows.slice(0, 20) });
    }
    const { error } = await sb.from('data_coverage_census').insert(
      census.rows.map((r) => ({ taken_at: takenAt, domain: 'forecast', source_agency: r.source_agency, bureau: r.bureau, rows: r.rows })),
    );
    if (error) throw new Error(`census insert failed: ${error.message}`);
    // 90-day retention for the demand log (docs/PLAN-data-coverage-loop.md §5b). A failed purge never voids the
    // snapshot just written; it is reported as a partial run so it is seen.
    const purge = await sb.rpc('purge_coverage_gaps', { p_days: 90 });
    if (purge.error) {
      console.error(`[${JOB_NAME}] purge failed:`, purge.error.message);
      await reportCronOutcome(JOB_NAME, 'partial', `snapshot ok; purge failed: ${purge.error.message}`);
      return NextResponse.json({ success: true, taken_at: takenAt, total: census.total, groups: census.rows.length, purged: null, purge_error: purge.error.message });
    }
    await reportCronOutcome(JOB_NAME, 'success');
    return NextResponse.json({ success: true, taken_at: takenAt, total: census.total, groups: census.rows.length, purged: purge.data ?? null });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[${JOB_NAME}]`, msg);
    await reportCronOutcome(JOB_NAME, 'error', msg);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

/**
 * /api/cron/enrich-recompete-detail
 *
 * The LONG-TERM fix for MINDY-007's psc_code / psc_description / description NULLs.
 * The recompete sync's source (spending_by_award SEARCH) returns those NULL even when
 * requested; the per-award DETAIL endpoint has them. This cron drains
 * recompete_opportunities rows where detail_checked_at IS NULL, filling the three fields
 * from that endpoint via the SHARED resolveRecompeteDetail (src/lib/recompete/detail-enrich.ts
 * — same code the one-time local drain uses, so they never drift).
 *
 * WHY A CRON, not a one-shot bulk run: USASpending's detail endpoint THROTTLES a sustained
 * burst (~1000 requests → dropped connections). A one-time drain trips it and stalls. A cron
 * doing a SMALL batch per tick never trips it, self-heals (a failed row stays NULL → retried
 * next tick), AND covers rows the hourly sync ADDS going forward — permanently, no babysitting.
 * This is the "correct in the long term" path (Eric, 2026-07-30).
 *
 * PACING: serial fetch (concurrency 1) + a delay between requests, BATCH_SIZE rows per tick,
 * under a soft wall-clock budget. The dispatcher ticks ~hourly, so at BATCH_SIZE=40 it fills
 * ~40 rows/hr steady-state — slow, but it's a background heal, and value-DESC ordering means
 * the visible/high-value contracts fill first. `remaining` reports how many are left.
 *
 * FAIL-LOUD: resolveRecompeteDetail THROWS on a transient failure → we DON'T stamp that row
 * (it retries next tick). A successful-but-empty fetch IS stamped (honest empty). An errored
 * fetch is never stamped as done.
 *
 *   ?mode=preview                 -> counts only, no fetches/writes (default-safe)
 *   ?mode=execute                 -> drain one batch
 *   ?limit=N                      -> rows this tick (default 40)
 *   ?delayMs=N                    -> pause between serial fetches (default 700 — throttle-safe)
 *   ?budgetMs=N                   -> wall-clock budget (default 240000, under the 300s cap)
 *   ?stats=1&password=<ADMIN>     -> read-only coverage view
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { kv } from '@vercel/kv';
import { reportCronOutcome } from '@/lib/cron-self-report';
import {
  resolveRecompeteDetail, DetailFetchError, DetailUnresolvedError, enrichOutcome, afterCursorFilter, type WalkCursor,
} from '@/lib/recompete/detail-enrich';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function sb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** cron_jobs.job_name. The dispatcher fire-and-forgets this long job (records `dispatched` at ~12s with a
 *  null http_status), so the route must report its own terminal outcome or every run reads "unconfirmed". */
const JOB = 'enrich-recompete-detail';

/**
 * Walk cursor (Codex on #3471). A shared PIID the incumbent cannot pick stays NULL (unresolved), so it stays in the
 * queue. Without a cursor every tick re-claimed the same first `limit` rows by value: once unresolved rows filled a
 * batch, nothing below them was ever reached. The cursor is the last row a tick visited; the next tick claims the rows
 * after it in the same order (value DESC NULLS LAST, contract_id ASC) and wraps to the top when it reaches the end, so
 * every row is visited once per lap and unresolved rows are retried each lap. A KV failure starts at the top.
 */
const CURSOR_KEY = 'cron:enrich-recompete-detail:cursor';
async function readCursor(): Promise<WalkCursor | null> {
  try {
    const c = await kv.get<WalkCursor>(CURSOR_KEY);
    return c && typeof c.id === 'string' && (c.v === null || typeof c.v === 'number') ? c : null;
  } catch (err) {
    console.warn('[enrich-recompete-detail] cursor read failed, starting at the top:', err);
    return null;
  }
}


export async function GET(request: NextRequest) {
  // Server-side authorization FIRST, before any read, write or send. Only the CRON_SECRET bearer the
  // dispatcher sends runs this job; a caller-set header never does.
  const auth = await authorizeCronRequest(request, { isTest: false });
  if (!auth.ok) return auth.response;
  const startedAt = Date.now();
  const supabase = sb();
  const p = request.nextUrl.searchParams;

  // ── Read-only coverage view ──
  if (p.get('stats') === '1') {
    if (p.get('password') !== process.env.ADMIN_PASSWORD) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const base = () => supabase.from('recompete_opportunities').select('contract_id', { count: 'exact', head: true }).is('quality_flag', null);
    const totalRes = await base();
    const stampedRes = await base().not('detail_checked_at', 'is', null);
    const pscRes = await base().not('psc_code', 'is', null);
    const descRes = await base().not('description', 'is', null);
    if (totalRes.error) return NextResponse.json({ error: totalRes.error.message }, { status: 500 });
    const total = totalRes.count ?? 0;
    return NextResponse.json({
      success: true,
      total,
      stamped: stampedRes.count ?? 0,
      psc_code_populated: pscRes.count ?? 0,
      description_populated: descRes.count ?? 0,
      remaining: total - (stampedRes.count ?? 0),
    });
  }

  const mode = p.get('mode') || 'preview';
  const limit = Math.max(1, Math.min(500, parseInt(p.get('limit') || '40', 10)));
  const delayMs = Math.max(0, parseInt(p.get('delayMs') || '700', 10));
  const budgetMs = Math.max(10_000, parseInt(p.get('budgetMs') || '240000', 10));

  // How many rows still need enrichment (the work queue).
  const remainingRes = await supabase
    .from('recompete_opportunities')
    .select('contract_id', { count: 'exact', head: true })
    .is('quality_flag', null)
    .is('detail_checked_at', null);
  if (remainingRes.error) {
    if (mode === 'execute') await reportCronOutcome(JOB, 'error', `count failed: ${remainingRes.error.message}`.slice(0, 300));
    return NextResponse.json({ error: `count failed: ${remainingRes.error.message}` }, { status: 500 });
  }
  const remaining = remainingRes.count ?? 0;

  if (mode !== 'execute') {
    return NextResponse.json({ success: true, mode: 'preview', remaining, wouldProcess: Math.min(limit, remaining) });
  }

  // Claim a batch — value DESC so the visible/high-value contracts fill first — after the walk cursor.
  const cursor = await readCursor();
  let claim = supabase
    .from('recompete_opportunities')
    .select('contract_id, incumbent_uei, incumbent_name, potential_total_value')
    .is('quality_flag', null)
    .is('detail_checked_at', null);
  if (cursor) claim = claim.or(afterCursorFilter(cursor));
  const { data: rows, error } = await claim
    .order('potential_total_value', { ascending: false, nullsFirst: false })
    .order('contract_id', { ascending: true })
    .limit(limit);
  if (error) {
    await reportCronOutcome(JOB, 'error', `claim failed: ${error.message}`.slice(0, 300));
    return NextResponse.json({ error: `claim failed: ${error.message}` }, { status: 500 });
  }
  const batch = (rows || []) as {
    contract_id: string; incumbent_uei: string | null; incumbent_name: string | null; potential_total_value: number | null;
  }[];
  let lastVisited: WalkCursor | null = null;
  let stoppedEarly = false;

  let stamped = 0, withPsc = 0, withDesc = 0, empty = 0, failed = 0, unresolved = 0, attempted = 0;
  // SERIAL: one request at a time + delay. The throttle trips on parallel/burst load,
  // so concurrency > 1 is deliberately NOT offered here.
  for (const r of batch) {
    if (Date.now() - startedAt > budgetMs) { stoppedEarly = true; break; } // soft budget — never get platform-killed
    if (delayMs > 0) await sleep(delayMs);
    lastVisited = { v: r.potential_total_value ?? null, id: r.contract_id };
    attempted++;
    try {
      // #3465: a raw task-order PIID can name many awards; the row's incumbent picks the right one.
      // Narrowing applies only when the PIID names several awards (detail-enrich resolves unnarrowed first).
      const uei = r.incumbent_uei?.trim() || null;
      const f = await resolveRecompeteDetail(r.contract_id, { narrowing: { recipientUei: uei, recipient: uei ? null : r.incumbent_name } });
      const { error: upErr } = await supabase
        .from('recompete_opportunities')
        .update({
          psc_code: f.psc_code,
          psc_description: f.psc_description,
          description: f.description,
          detail_checked_at: new Date().toISOString(),
        })
        .eq('contract_id', r.contract_id);
      if (upErr) throw upErr;
      stamped++;
      if (f.psc_code) withPsc++;
      if (f.description) withDesc++;
      if (!f.psc_code && !f.description && !f.psc_description) empty++;
    } catch (e) {
      // A shared PIID the incumbent could not pick is not a failure: it stays NULL but must not push the job to error.
      if (e instanceof DetailUnresolvedError) { attempted--; unresolved++; continue; }
      failed++;
      // Transient (DetailFetchError) or an update error → LEAVE detail_checked_at NULL
      // so the next tick retries. Never stamp an errored fetch as done.
      if (!(e instanceof DetailFetchError)) {
        console.error(`[enrich-recompete-detail] ${r.contract_id}: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  // Advance the cursor past the rows this tick visited. A short claim that was walked to its end reached the end of the
  // queue: wrap to the top. A tick stopped by the budget resumes after the last row it visited.
  const nextCursor = !stoppedEarly && batch.length < limit ? null : lastVisited ?? cursor;
  try {
    await kv.set(CURSOR_KEY, nextCursor);
  } catch (err) {
    console.warn('[enrich-recompete-detail] cursor write failed:', err);
  }

  const outcome = enrichOutcome({ attempted, stamped, failed });
  await reportCronOutcome(
    JOB,
    outcome,
    outcome === 'success' ? undefined : `${failed} of ${attempted} rows failed (stamped ${stamped})`,
  );

  return NextResponse.json({
    success: true,
    mode: 'execute',
    outcome,
    processed: stamped,
    withPsc,
    withDesc,
    genuinelyEmpty: empty,
    failed,
    unresolved,
    cursor: nextCursor,
    remaining: Math.max(0, remaining - stamped),
    elapsedMs: Date.now() - startedAt,
  });
}

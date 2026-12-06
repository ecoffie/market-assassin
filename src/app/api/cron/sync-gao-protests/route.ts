/**
 * GET /api/cron/sync-gao-protests — newly published GAO bid protest decisions, one gao.gov request per run.
 *
 * Logic and politeness rules: src/lib/gao-protests/collector.ts (robots.txt first and fail closed,
 * Crawl-delay ≥ 420 s between requests, feed once a day, then one decision page per run).
 * Auth: the CRON_SECRET bearer only (what /api/cron/dispatch sends).
 * ?mode=plan reports what the next run would do without requesting anything or writing.
 *
 * NOT SCHEDULED. It needs migrations 20261204_gao_protest_decisions.sql and
 * 20261205_gao_protest_collector_state.sql applied, then a cron_jobs row (both need Eric's approval).
 * Until then it answers 503 and makes no request to gao.gov.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { reportCronOutcome } from '@/lib/cron-self-report';
import { EMPTY_STATE, planStep, runCollectorStep, type CollectorState, type CollectorStore } from '@/lib/gao-protests/collector';
import type { DecisionRecord } from '@/lib/gao-protests/dataset';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const JOB = 'sync-gao-protests';
const STATE_TABLE = 'gao_protest_collector_state';
const DECISIONS_TABLE = 'gao_protest_decisions';

export async function GET(request: NextRequest) {
  if (!hasValidCronSecret(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: 'database not configured' }, { status: 500 });
  const sb = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

  // Both tables must exist before any request to gao.gov: a fetched page with nowhere to go is wasted politeness.
  const [stateRead, decisionsProbe] = await Promise.all([
    sb.from(STATE_TABLE).select('state').eq('id', 'default').maybeSingle(),
    sb.from(DECISIONS_TABLE).select('id').range(0, 0),
  ]);
  if (stateRead.error || decisionsProbe.error) {
    const why = `tables not ready: ${stateRead.error?.message ?? ''} ${decisionsProbe.error?.message ?? ''}`.trim();
    await reportCronOutcome(JOB, 'error', why);
    return NextResponse.json({ ok: false, error: why }, { status: 503 });
  }
  const prev: CollectorState = { ...EMPTY_STATE, ...((stateRead.data?.state as Partial<CollectorState> | undefined) ?? {}) };
  const now = new Date();

  if (new URL(request.url).searchParams.get('mode') === 'plan') {
    return NextResponse.json({ ok: true, mode: 'plan', next: planStep(prev, now.getTime()), queue: prev.queue.length, clocks: {
      last_poll: prev.last_poll, last_successful_check: prev.last_successful_check, last_data_advance: prev.last_data_advance,
    }, last_error: prev.last_error });
  }

  const store: CollectorStore = {
    async existingBNumbers(bNumbers) {
      if (!bNumbers.length) return new Set();
      // Any stored row (seed or collector) listing one of these B-numbers. truncation-ok: bounded by the feed's items.
      const { data, error } = await sb.from(DECISIONS_TABLE).select('b_numbers').overlaps('b_numbers', bNumbers).range(0, 999);
      if (error) throw new Error(`existing B-number lookup failed: ${error.message}`);
      const want = new Set(bNumbers);
      const found = new Set<string>();
      for (const r of (data ?? []) as Array<{ b_numbers: string[] | null }>) for (const b of r.b_numbers ?? []) {
        const k = b.trim().toUpperCase();
        if (want.has(k)) found.add(k);
      }
      return found;
    },
    async upsertDecision(record: DecisionRecord) {
      const { error } = await sb.from(DECISIONS_TABLE).upsert({ ...record, loaded_at: now.toISOString() }, { onConflict: 'id' });
      if (error) throw new Error(`upsert failed: ${error.message}`);
    },
  };

  const result = await runCollectorStep(prev, { fetch, store, now });
  const save = await sb.from(STATE_TABLE).upsert({ id: 'default', state: result.state, updated_at: now.toISOString() }, { onConflict: 'id' });
  if (save.error) {
    // The request may have been made; without saved state the next run could repeat it too soon. Say so loudly.
    await reportCronOutcome(JOB, 'error', `state save failed after ${result.action}: ${save.error.message}`);
    return NextResponse.json({ ok: false, action: result.action, error: `state save failed: ${save.error.message}` }, { status: 500 });
  }

  // 'wait' and 'idle' are healthy no-request runs; 'blocked' and fetch failures are errors.
  const outcome = result.outcome === 'error' ? 'error' : 'success';
  await reportCronOutcome(JOB, outcome, outcome === 'error' ? result.detail : undefined);
  return NextResponse.json(
    { ok: result.outcome !== 'error', action: result.action, outcome: result.outcome, detail: result.detail, stored: result.stored ?? null, queue: result.state.queue.length },
    { status: result.outcome === 'error' ? 502 : 200 },
  );
}

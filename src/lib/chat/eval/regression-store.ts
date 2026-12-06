/**
 * Supabase-backed RegressionStore (tables from 20261129_ask_mindy_regression_runs.sql, service role only).
 * A write that fails throws: the cron route reports the run as failed rather than pretending a prompt was graded.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RegressionResult, RegressionRun, RegressionStore } from './regression-run';

type Db = Pick<SupabaseClient, 'from'>;
const RUNS = 'ask_mindy_regression_runs';
const RESULTS = 'ask_mindy_regression_results';

const toRun = (r: Record<string, unknown>): RegressionRun => ({ run_id: String(r.run_id), started_at: String(r.started_at), completed_at: (r.finished_at as string | null) ?? null });
const toResult = (r: Record<string, unknown>): RegressionResult => ({
  run_id: String(r.run_id), set: r.prompt_set as RegressionResult['set'], prompt_id: String(r.prompt_id),
  pass: (r.pass as boolean | null) ?? null, failed_checks: (r.failed_checks as string[] | null) ?? [], error: (r.error as string | null) ?? null,
  answer_excerpt: String(r.answer_excerpt ?? ''), engine: (r.engine as RegressionResult['engine']) ?? null, ms: Number(r.ms ?? 0),
});

export function supabaseRegressionStore(db: Db, opts: { host: string; promptCount: number }): RegressionStore {
  const must = <T>(res: { data: T; error: { message: string } | null }, what: string): T => {
    if (res.error) throw new Error(`${what}: ${res.error.message}`);
    return res.data;
  };
  return {
    async openRun() {
      const rows = must(await db.from(RUNS).select('*').eq('status', 'running').order('started_at', { ascending: false }).limit(1), 'open run') as Record<string, unknown>[] | null;
      return rows?.[0] ? toRun(rows[0]) : null;
    },
    async startRun(runId, startedAt) {
      must(await db.from(RUNS).insert({ run_id: runId, status: 'running', host: opts.host, prompt_count: opts.promptCount, started_at: startedAt, last_progress_at: startedAt }), 'start run');
      return { run_id: runId, started_at: startedAt, completed_at: null };
    },
    async results(runId) {
      const rows = must(await db.from(RESULTS).select('*').eq('run_id', runId).order('id'), 'results') as Record<string, unknown>[] | null;
      return (rows ?? []).map(toResult);
    },
    async saveResult(r) {
      must(await db.from(RESULTS).upsert({
        run_id: r.run_id, prompt_set: r.set, prompt_id: r.prompt_id, pass: r.pass, failed_checks: r.failed_checks, error: r.error,
        answer_excerpt: r.answer_excerpt, engine: r.engine, ms: Math.round(r.ms),
      }, { onConflict: 'run_id,prompt_set,prompt_id' }), 'save result');
      must(await db.from(RUNS).update({ last_progress_at: new Date().toISOString() }).eq('run_id', r.run_id), 'progress');
    },
    async completeRun(runId, completedAt) {
      must(await db.from(RUNS).update({ status: 'completed', finished_at: completedAt }).eq('run_id', runId), 'complete run');
    },
    async latestRun() {
      const rows = must(await db.from(RUNS).select('*').order('started_at', { ascending: false }).limit(1), 'latest run') as Record<string, unknown>[] | null;
      return rows?.[0] ? toRun(rows[0]) : null;
    },
    async abandonRun(runId, at) {
      // 'failed' (the table's CHECK allows running / completed / failed): never resumed, never diffed.
      must(await db.from(RUNS).update({ status: 'failed', finished_at: at }).eq('run_id', runId).eq('status', 'running'), 'abandon run');
    },
    async lastCompletedRun(beforeRunId) {
      const rows = must(await db.from(RUNS).select('*').eq('status', 'completed').neq('run_id', beforeRunId).order('finished_at', { ascending: false }).limit(1), 'last run') as Record<string, unknown>[] | null;
      return rows?.[0] ? toRun(rows[0]) : null;
    },
  };
}

/** After a completed run: store its counts and report, and whether an alert went out. */
export async function recordRunSummary(db: Db, runId: string, s: { pass: number; fail: number; ungraded: number; regressions: number; alerted: boolean; report: string }): Promise<void> {
  const { error } = await db.from(RUNS).update({ pass_count: s.pass, fail_count: s.fail, ungraded_count: s.ungraded, regression_count: s.regressions, alerted: s.alerted, report: s.report }).eq('run_id', runId);
  if (error) throw new Error(`run summary: ${error.message}`);
}

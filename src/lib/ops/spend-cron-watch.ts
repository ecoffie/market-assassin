/**
 * G5: the daily AI-spend + cron-health watch. Loads the inputs (read-only) and composes the two pure evaluators
 * (src/lib/llm/spend-watch.ts, src/lib/cron/cron-health.ts) into one result and one digest. Shared by the route
 * (/api/cron/spend-cron-watch) and the read-only replay (scripts/replay-spend-cron-alarms.ts), so the replay proves
 * exactly what the route would decide.
 *
 * Reads page at 999 rows, under PostgREST's 1,000-row response cap. A failed page, or a page with neither data nor
 * an error, makes that input UNKNOWN; an unknown input is reported, never treated as zero spend or a healthy job.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { aggregateByDay, addDays, describeSpendBreach, evaluateSpendDay, HISTORY_DAYS, utcDay, type SpendDayResult, type UsageRow } from '@/lib/llm/spend-watch';
import { describeCronBreach, evaluateCronHealth, RESUMABLE_JOBS, type CronJobRow, type CronRunRow, type JobHealth, type ResumableRunRow } from '@/lib/cron/cron-health';

export const PAGE_ROWS = 999;
/** Hard stop for one input (999 x 400 ≈ 400K rows); hitting it makes the input UNKNOWN rather than silently partial. */
export const MAX_PAGES = 400;

export type Loaded<T> = { rows: T[]; error: null } | { rows: null; error: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function drain<T>(makeQuery: () => any, pageRows = PAGE_ROWS, maxPages = MAX_PAGES): Promise<Loaded<T>> {
  const rows: T[] = [];
  for (let page = 0; page < maxPages; page++) {
    const from = page * pageRows;
    const { data, error } = await makeQuery().range(from, from + pageRows - 1);
    if (error) return { rows: null, error: error.message || String(error) };
    if (!Array.isArray(data)) return { rows: null, error: `page at ${from} returned no data and no error` };
    rows.push(...(data as T[]));
    if (data.length < pageRows) return { rows, error: null };
  }
  return { rows: null, error: `stopped at the ${maxPages}-page limit; the set is larger than this read allows` };
}

export type SpendCronInputs = {
  usage: Loaded<UsageRow>;
  jobs: Loaded<CronJobRow>;
  runs: Loaded<CronRunRow>;
  resumable: Record<string, ResumableRunRow[] | { error: string }>;
};

/**
 * Read everything for review days [firstDay, lastDay] (UTC). Usage starts HISTORY_DAYS earlier so every review day
 * has its trailing window; cron runs and resumable runs cover exactly the review days.
 */
export async function loadSpendCronInputs(sb: SupabaseClient, firstDay: string, lastDayExclusive: string): Promise<SpendCronInputs> {
  const usageFrom = `${addDays(firstDay, -HISTORY_DAYS)}T00:00:00Z`;
  const from = `${firstDay}T00:00:00Z`;
  const to = `${lastDayExclusive}T00:00:00Z`;
  const [usage, jobs, runs] = await Promise.all([
    drain<UsageRow>(() => sb.from('llm_usage_log').select('id, created_at, provider, tool, model, cost_usd')
      .gte('created_at', usageFrom).lt('created_at', to).order('id', { ascending: true })),
    drain<CronJobRow>(() => sb.from('cron_jobs').select('job_name, cron_expr, enabled').order('job_name', { ascending: true })),
    drain<CronRunRow>(() => sb.from('cron_job_runs').select('id, job_name, started_at, finished_at, status, http_status')
      .gte('started_at', from).lt('started_at', to).order('id', { ascending: true })),
  ]);
  const resumable: SpendCronInputs['resumable'] = {};
  for (const [job, { table }] of Object.entries(RESUMABLE_JOBS)) {
    const r = await drain<ResumableRunRow>(() => sb.from(table).select('run_id, started_at, finished_at, status')
      .gte('started_at', from).lt('started_at', to).order('run_id', { ascending: true }));
    resumable[job] = r.error === null ? r.rows : { error: r.error };
  }
  return { usage, jobs, runs, resumable };
}

export type SpendCronDay = {
  day: string;
  spend: SpendDayResult;
  /** null when cron_jobs or cron_job_runs could not be read (cronUnknown says why). */
  cron: JobHealth[] | null;
  cronUnknown: string | null;
  alerts: string[];
};

/** Evaluate one UTC day. `to` caps the window for a day still in progress (the route passes now). */
export function evaluateSpendCronDay(inputs: SpendCronInputs, day: string, opts: { to?: Date; dailyUsd?: number | null } = {}): SpendCronDay {
  const byDay = inputs.usage.error === null ? aggregateByDay(inputs.usage.rows) : new Map();
  const spend = evaluateSpendDay(byDay, day, {
    complete: inputs.usage.error === null,
    reason: inputs.usage.error === null ? undefined : `llm_usage_log: ${inputs.usage.error}`,
    dailyUsd: opts.dailyUsd,
  });
  let cron: JobHealth[] | null = null;
  let cronUnknown: string | null = null;
  if (inputs.jobs.error !== null) cronUnknown = `cron_jobs: ${inputs.jobs.error}`;
  else if (inputs.runs.error !== null) cronUnknown = `cron_job_runs: ${inputs.runs.error}`;
  else {
    const from = new Date(`${day}T00:00:00Z`);
    const end = new Date(`${addDays(day, 1)}T00:00:00Z`);
    const to = opts.to && opts.to < end ? opts.to : end;
    cron = evaluateCronHealth({ jobs: inputs.jobs.rows, runs: inputs.runs.rows, from, to, resumableRuns: inputs.resumable });
  }
  const alerts = [
    ...(spend.kind === 'measured' ? spend.breaches.map(describeSpendBreach) : []),
    ...(cron ?? []).flatMap((j) => j.breaches.map(describeCronBreach)),
  ];
  return { day, spend, cron, cronUnknown, alerts };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The once-a-day digest: spend, every breach, and every UNKNOWN (never folded into "ok"). */
export function renderDigest(d: SpendCronDay): { subject: string; html: string } {
  const lines: string[] = [];
  if (d.spend.kind === 'unknown') lines.push(`AI spend: UNKNOWN (${d.spend.reason})`);
  else {
    lines.push(`AI spend ${d.day}: $${d.spend.total.toFixed(2)} over ${d.spend.rows} calls` +
      `${d.spend.unpriced ? `, ${d.spend.unpriced} unpriced` : ''}; ceiling ${d.spend.ceiling === null ? 'none (no history)' : `$${d.spend.ceiling.toFixed(2)}`}`);
    if (d.spend.topModels.length) lines.push(`Top models: ${d.spend.topModels.map((m) => `${m.model} $${m.usd.toFixed(2)}`).join(', ')}`);
  }
  if (d.cronUnknown) lines.push(`Cron health: UNKNOWN (${d.cronUnknown})`);
  else if (d.cron) {
    const breached = d.cron.filter((j) => j.breaches.length).length;
    const unknown = d.cron.filter((j) => j.unknown.length);
    lines.push(`Cron health: ${d.cron.length} enabled jobs, ${breached} with a breach, ${unknown.length} unknown`);
    for (const j of unknown) lines.push(`  unknown: ${j.job}: ${j.unknown.join('; ')}`);
  }
  for (const a of d.alerts) lines.push(`BREACH: ${a}`);
  const subject = `Spend + cron digest ${d.day}: ${d.alerts.length} breach(es)`;
  return { subject, html: `<b>${esc(subject)}</b><br>${lines.map(esc).join('<br>')}` };
}

export const todayUtc = (now: Date) => utcDay(now);

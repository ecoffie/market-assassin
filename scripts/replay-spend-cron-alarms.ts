/**
 * READ-ONLY replay of the G5 spend + cron alarms over the last N days (default 7).
 *
 *   npx tsx --env-file=.env.local scripts/replay-spend-cron-alarms.ts [--days 7] [--json out.json]
 *
 * Nothing is written and nothing is sent. It loads llm_usage_log, cron_jobs, cron_job_runs and each resumable job's
 * run table once (src/lib/ops/spend-cron-watch.ts, the route's own loader), then evaluates every UTC day with the
 * route's own evaluator and prints every alert that day WOULD have fired, plus every UNKNOWN.
 *
 * It also prints the default spend ceiling (2x the median daily total of the 7 days before today) so Eric can set
 * SPEND_DAILY_USD_OVERRIDE (src/lib/ops/spend-cron-config.ts) if he prefers a fixed number.
 *
 * Eval check (exit 1 when it fails): the 2026-12-05 ask-mindy-regression storm is flagged
 * (restart_not_resume or over_firing for ask-mindy-regression on 2026-12-05), when that day is in the window.
 * Output names jobs, providers, tools and models only (no emails, no prompts).
 */
import { createClient } from '@supabase/supabase-js';
import { writeFileSync } from 'node:fs';
import { addDays, aggregateByDay, defaultDailyCeiling, historyFor, utcDay } from '@/lib/llm/spend-watch';
import { evaluateSpendCronDay, loadSpendCronInputs } from '@/lib/ops/spend-cron-watch';

const args = process.argv.slice(2);
const argOf = (f: string, d: string | null) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const DAYS = Number(argOf('--days', '7'));
const JSON_OUT = argOf('--json', null);
const STORM_DAY = '2026-12-05';
const STORM_JOB = 'ask-mindy-regression';

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

(async () => {
  const now = new Date();
  const today = utcDay(now);
  const first = addDays(today, -(DAYS - 1));
  const inputs = await loadSpendCronInputs(db, first, addDays(today, 1));
  console.log(`read: llm_usage_log ${inputs.usage.error ?? `${inputs.usage.rows.length} rows`} · cron_jobs ${inputs.jobs.error ?? inputs.jobs.rows.length}` +
    ` · cron_job_runs ${inputs.runs.error ?? inputs.runs.rows.length} · resumable ${Object.entries(inputs.resumable)
      .map(([k, v]) => `${k}=${Array.isArray(v) ? v.length : `UNKNOWN (${v.error})`}`).join(', ')}`);

  const ceiling = inputs.usage.error === null ? defaultDailyCeiling(historyFor(aggregateByDay(inputs.usage.rows), today)) : null;
  console.log(`default spend ceiling (2x median of the 7 days before ${today}): ${ceiling === null ? 'none' : `$${ceiling.toFixed(2)}`}\n`);

  const days = [];
  for (let d = first; d <= today; d = addDays(d, 1)) {
    const r = evaluateSpendCronDay(inputs, d, { to: d === today ? now : undefined });
    days.push(r);
    const spend = r.spend.kind === 'unknown' ? `UNKNOWN (${r.spend.reason})`
      : `$${r.spend.total.toFixed(2)} (${r.spend.rows} calls${r.spend.unpriced ? `, ${r.spend.unpriced} unpriced` : ''}; ceiling ${r.spend.ceiling ?? 'none'})`;
    const unknownJobs = (r.cron ?? []).filter((j) => j.unknown.length);
    console.log(`${d}${d === today ? ' (partial)' : ''}  spend ${spend}  ·  ${r.alerts.length} alert(s)` +
      `${r.cronUnknown ? `  ·  cron UNKNOWN (${r.cronUnknown})` : ''}${unknownJobs.length ? `  ·  ${unknownJobs.length} job(s) unknown` : ''}`);
    for (const a of r.alerts) console.log(`    ✗ ${a}`);
    for (const j of unknownJobs) console.log(`    ? ${j.job}: ${j.unknown.join('; ')}`);
    const storm = (r.cron ?? []).find((j) => j.job === STORM_JOB);
    if (storm) console.log(`    · ${STORM_JOB}: ${storm.actual} fires vs ${storm.expected ?? '?'} scheduled; runs ${JSON.stringify(storm.resumable)}`);
  }

  const stormDay = days.find((d) => d.day === STORM_DAY);
  let fail = false;
  if (stormDay) {
    const hit = (stormDay.cron ?? []).some((j) => j.job === STORM_JOB && j.breaches.some((b) => b.kind === 'restart_not_resume' || b.kind === 'over_firing'));
    console.log(`\neval: ${STORM_DAY} ${STORM_JOB} storm ${hit ? 'FLAGGED ✓' : 'NOT flagged ✗'}`);
    fail = !hit;
  } else console.log(`\neval: ${STORM_DAY} is outside the window; storm check not run`);
  const total = days.reduce((n, d) => n + d.alerts.length, 0);
  console.log(`alerts across ${days.length} day(s): ${total}`);

  if (JSON_OUT) {
    writeFileSync(JSON_OUT, JSON.stringify({ ranAt: now.toISOString(), ceiling, days: days.map((d) => ({
      day: d.day, spend: d.spend, alerts: d.alerts, cronUnknown: d.cronUnknown,
      jobs: (d.cron ?? []).map((j) => ({ job: j.job, expected: j.expected, actual: j.actual, failed: j.failed, nullHttp: j.nullHttp, resumable: j.resumable, unknown: j.unknown, breaches: j.breaches })),
    })) }, null, 2));
    console.log(`written: ${JSON_OUT}`);
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

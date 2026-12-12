/**
 * /api/cron/ask-mindy-regression — the scheduled Ask Mindy regression (Agent 4 / Eric, 2026-11-29).
 *
 * Runs the 35-prompt competition suite and the Claude + MCP baseline B-prompts against Ask Mindy as a dedicated TEST
 * account (never Eric's, never demo@), grades each answer against its own tool evidence, stores the results, and when
 * a run completes diffs it against the last completed run and posts an ops alert (Slack, sendOpsAlert) on any regression.
 *
 * - Auth: the dispatcher's CRON_SECRET bearer, checked before anything else.
 * - Not configured (ASK_MINDY_REGRESSION_EMAIL / _TOKEN unset) = a no-op 200. Nothing runs until Eric approves the
 *   account, its token and the cron_jobs row.
 * - A run spans several fires (batch-resume): each fire works for ~10 minutes, then stops; the open run continues on the
 *   next fire. A run with no progress for 24 h is marked failed so it never blocks the next one.
 * - Nightly cadence (2026-12-05): the cron window fires every 10 minutes from 02:00 to 04:59 UTC so a long run can
 *   resume. A NEW run starts only if the latest run started 20 h ago or more; otherwise the fire does nothing. Before
 *   this, ungraded turns finished fast, every fire completed a whole run and the next fire started another, with an
 *   alert every 10 minutes.
 * - Alerts: a regression, or a mostly-ungraded run that is new or changed. A run identical to the last one sends
 *   nothing. A run whose turns arrive without tool evidence is abandoned after 3 turns and sends ONE "can't grade"
 *   alert per UTC day instead of a 43-line report.
 * - Long job: the dispatcher records `dispatched` with no HTTP status and stops listening, so every exit self-reports
 *   through reportCronOutcome (job `ask-mindy-regression`).
 * - Evidence: the test account must be listed in ASK_MINDY_TRACE_ACCOUNTS, or every turn is graded without evidence
 *   (the report says how many turns arrived with none).
 * No passwords or codes: the token is a long-lived MI auth token minted by the provision script.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { sendOpsAlert } from '@/lib/ops-alert';
import { shouldSendAlert, fingerprint } from '@/lib/ops-alert-dedup';
import { runBatch, regressionPrompts, regressionReport, alertDecision, type RegressionPrompt } from '@/lib/chat/eval/regression-run';
import { reportCronOutcome } from '@/lib/cron-self-report';
import { supabaseRegressionStore, recordRunSummary } from '@/lib/chat/eval/regression-store';
import { askChat, tokenExpiryWarning, normalizeRegressionToken } from '@/lib/chat/eval/chat-client';
import { RESEARCH_DEADLINE_MS } from '@/lib/ask-mindy/research-mode';
import type { CompetitionPrompt } from '@/lib/chat/eval/competition-grade';
import type { BenchmarkPrompt } from '@/lib/chat/eval/benchmark-run';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 800;

/** Work budget per fire: leaves headroom under maxDuration for the last turn, the diff and the email. */
const BUDGET_MS = 600_000;
const STALE_MS = 24 * 60 * 60 * 1000;
export const CRON_JOB_NAME = 'ask-mindy-regression';
/** A new run starts only when the latest one started at least this long ago (nightly, inside a 3-hour window). */
export const MIN_RUN_INTERVAL_MS = 20 * 60 * 60 * 1000;
/** Abandon a run whose first N turns all arrive without tool evidence. */
export const NO_EVIDENCE_PROBE = 3;
export const CANNOT_GRADE_ALERT_KEY = 'ask-mindy-regression-cannot-grade';
const CANNOT_GRADE_SUBJECT = "Ask Mindy regression can't grade: test account not in ASK_MINDY_TRACE_ACCOUNTS";
const CANNOT_GRADE_HTML = 'The scheduled Ask Mindy regression ran, but its turns arrived without tool evidence, so no answer could be graded. The test account (ASK_MINDY_REGRESSION_EMAIL) is not listed in ASK_MINDY_TRACE_ACCOUNTS on this deployment. Add it there; until then the run stops after 3 turns and this alert repeats once per UTC day.';
export const PROVIDER_QUOTA_ALERT_KEY = 'ask-mindy-regression-provider-quota';
const PROVIDER_QUOTA_SUBJECT = 'Ask Mindy regression stopped: model provider credit exhausted';
const PROVIDER_QUOTA_HTML = 'The scheduled Ask Mindy regression stopped on its first turn because the model provider refused the request for billing (credit balance too low). Customer research turns fail the same way until credit is added. The run was abandoned so no false regressions are recorded; the next nightly run starts clean once credit is back. This alert repeats at most once per UTC day.';
/**
 * Hard limit for one fire: maxDuration minus headroom for the last save, the diff and the alert (2026-11-30). A research
 * turn can run 720 s (RESEARCH_DEADLINE_MS), longer than askChat's 240 s default, so the long baseline prompts timed out
 * every fire; each turn now gets the time actually left, capped at the research deadline plus a margin.
 */
export const HARD_DEADLINE_MS = maxDuration * 1000 - 45_000;
export function turnTimeoutMs(timeLeftMs: number): number {
  return Math.max(30_000, Math.min(RESEARCH_DEADLINE_MS + 30_000, timeLeftMs - 15_000));
}

function loadPrompts(): { prompts: RegressionPrompt[]; attachmentsFor: (p: RegressionPrompt) => Array<{ name: string; text: string }> } {
  const root = process.cwd();
  const comp = JSON.parse(readFileSync(join(root, 'tests/fixtures/ask-mindy-competition.json'), 'utf8')) as { prompts: CompetitionPrompt[] };
  const base = JSON.parse(readFileSync(join(root, 'tests/fixtures/claude-mcp-baseline/prompts.json'), 'utf8')) as { prompts: BenchmarkPrompt[] };
  return {
    prompts: regressionPrompts(comp.prompts, base.prompts),
    attachmentsFor: (p) => (p.baseline?.attachments ?? []).map((f) => ({ name: f.split('/').pop() ?? f, text: readFileSync(join(root, 'tests/fixtures/claude-mcp-baseline', f), 'utf8') })),
  };
}

export const SKIP_ALERT_KEY = 'ask-mindy-regression-skipped';
const SKIP_MESSAGES: Record<'not_configured' | 'token_malformed', string> = {
  not_configured: 'ASK_MINDY_REGRESSION_EMAIL or ASK_MINDY_REGRESSION_TOKEN is not set, so the scheduled Ask Mindy regression did not run.',
  token_malformed: 'ASK_MINDY_REGRESSION_TOKEN is not a token even after removing whitespace, a literal \\n and quotes, so the scheduled Ask Mindy regression did not run. Re-mint it with scripts/provision-regression-account.ts and set it without a trailing newline.',
};

/**
 * A skipped fire is never silent (Release Bay, 2026-11-30: "a regression check that quietly stops running is exactly
 * what we don't want"). One ops alert per UTC day per reason: the fingerprint carries the date, so the dedupe gate
 * re-opens daily, and sendOpsAlert commits the dedupe state only after Slack accepts the post (a failed post retries).
 */
async function skipFire(reason: 'not_configured' | 'token_malformed'): Promise<NextResponse> {
  let alerted = false;
  try {
    const db = getWriteClient();
    const fp = fingerprint([reason, new Date().toISOString().slice(0, 10)]);
    const gate = await shouldSendAlert(db, SKIP_ALERT_KEY, fp);
    if (gate.send) {
      alerted = (await sendOpsAlert({
        subject: `Ask Mindy regression skipped: ${reason}`,
        html: SKIP_MESSAGES[reason],
        dedupe: { key: SKIP_ALERT_KEY, fingerprint: fp },
      }).catch(() => ({ ok: false }))).ok;
    }
  } catch (e) {
    console.error('[ask-mindy-regression] skip alert failed:', e instanceof Error ? e.message : e);
  }
  await reportCronOutcome(CRON_JOB_NAME, 'partial', `skipped: ${reason}`);
  return NextResponse.json({ ok: true, skipped: reason, alerted });
}

/** One "credit exhausted" alert per UTC day (same dedupe as the can't-grade alert). */
async function providerQuotaAlert(db: ReturnType<typeof getWriteClient>): Promise<boolean> {
  try {
    const fp = fingerprint(['provider_quota', new Date().toISOString().slice(0, 10)]);
    const gate = await shouldSendAlert(db, PROVIDER_QUOTA_ALERT_KEY, fp);
    if (!gate.send) return false;
    return (await sendOpsAlert({ subject: PROVIDER_QUOTA_SUBJECT, html: PROVIDER_QUOTA_HTML, dedupe: { key: PROVIDER_QUOTA_ALERT_KEY, fingerprint: fp } }).catch(() => ({ ok: false }))).ok;
  } catch (e) {
    console.error('[ask-mindy-regression] provider-quota alert failed:', e instanceof Error ? e.message : e);
    return false;
  }
}

/** One "can't grade" alert per UTC day (the fingerprint carries the date; dedupe commits only after Slack accepts). */
async function cannotGradeAlert(db: ReturnType<typeof getWriteClient>): Promise<boolean> {
  try {
    const fp = fingerprint(['cannot_grade', new Date().toISOString().slice(0, 10)]);
    const gate = await shouldSendAlert(db, CANNOT_GRADE_ALERT_KEY, fp);
    if (!gate.send) return false;
    return (await sendOpsAlert({ subject: CANNOT_GRADE_SUBJECT, html: CANNOT_GRADE_HTML, dedupe: { key: CANNOT_GRADE_ALERT_KEY, fingerprint: fp } }).catch(() => ({ ok: false }))).ok;
  } catch (e) {
    console.error('[ask-mindy-regression] cannot-grade alert failed:', e instanceof Error ? e.message : e);
    return false;
  }
}

async function handle(request: NextRequest) {
  if (!hasValidCronSecret(request)) return new NextResponse(null, { status: 401 });

  const email = (process.env.ASK_MINDY_REGRESSION_EMAIL || '').trim().toLowerCase();
  // Hardening (2026-11-30): also strips a literal \n / quotes that a hand-set env value can carry, which .trim() keeps.
  const norm = normalizeRegressionToken(process.env.ASK_MINDY_REGRESSION_TOKEN);
  const token = norm.token;
  const host = (process.env.ASK_MINDY_REGRESSION_HOST || 'https://getmindy.ai').replace(/\/+$/, '');
  if (!email || !token) return skipFire('not_configured');
  // Not token-shaped even after cleaning: skip the fire (no 43 doomed requests), like an unset token (Reviewer A on #2803).
  if (!norm.valid) return skipFire('token_malformed');

  const db = getWriteClient();
  const { prompts, attachmentsFor } = loadPrompts();
  // A run that stopped making progress is closed as failed, so it never blocks the next one.
  const staleBefore = new Date(Date.now() - STALE_MS).toISOString();
  const stale = await db.from('ask_mindy_regression_runs').update({ status: 'failed', finished_at: new Date().toISOString() }).eq('status', 'running').lt('last_progress_at', staleBefore);
  if (stale.error) {
    await reportCronOutcome(CRON_JOB_NAME, 'error', `regression table: ${stale.error.message}`);
    return NextResponse.json({ ok: false, error: `regression table: ${stale.error.message}` }, { status: 503 });
  }

  const store = supabaseRegressionStore(db, { host, promptCount: prompts.length });
  let noEvidence = 0;
  try {
    const out = await runBatch({
      store, prompts, now: () => Date.now(), newRunId: () => `amr-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`,
      budgetMs: BUDGET_MS, hardDeadlineMs: HARD_DEADLINE_MS, profileTrade: process.env.ASK_MINDY_REGRESSION_PROFILE_TRADE || null, requireEvidence: true,
      minRunIntervalMs: MIN_RUN_INTERVAL_MS, noEvidenceProbe: NO_EVIDENCE_PROBE,
      ask: async (p, history, sessionId, limits) => {
        const t0 = Date.now();
        const timeoutMs = turnTimeoutMs(limits?.timeLeftMs ?? HARD_DEADLINE_MS);
        const turn = await askChat({ host, email, token, message: p.prompt, sessionId: sessionId ?? randomUUID(), history, surface: p.surface, attachments: attachmentsFor(p), timeoutMs });
        if (!turn.error && !turn.evidence.length) noEvidence++;
        return { answer: turn.answer, evidence: turn.evidence, actions: turn.actions, engine: turn.engine, error: turn.error, ms: Date.now() - t0, sessionId: turn.sessionId };
      },
    });
    if (out.skipped === 'recent_run') {
      await reportCronOutcome(CRON_JOB_NAME, 'success', `skipped: last run ${out.run_id} started under 20 h ago`);
      return NextResponse.json({ ok: true, skipped: 'recent_run', last_run_id: out.run_id });
    }
    if (out.provider_quota) {
      const alerted = await providerQuotaAlert(db);
      await reportCronOutcome(CRON_JOB_NAME, 'error', `run ${out.run_id} abandoned: model provider credit exhausted`);
      return NextResponse.json({ ok: false, run_id: out.run_id, provider_quota: true, ran: out.ran.length, alerted });
    }
    if (out.cannot_grade) {
      const alerted = await cannotGradeAlert(db);
      await reportCronOutcome(CRON_JOB_NAME, 'partial', `run ${out.run_id} abandoned: turns arrive without tool evidence (test account not in ASK_MINDY_TRACE_ACCOUNTS)`);
      return NextResponse.json({ ok: true, run_id: out.run_id, cannot_grade: true, ran: out.ran.length, alerted });
    }
    if (!out.completed || !out.diff) {
      await reportCronOutcome(CRON_JOB_NAME, 'continuing', `run ${out.run_id}: ${out.ran.length} ran, ${out.remaining} remaining`);
      return NextResponse.json({ ok: true, run_id: out.run_id, ran: out.ran.length, remaining: out.remaining, turns_without_evidence: noEvidence });
    }
    const report = regressionReport(out.diff, { run_id: out.run_id, host, completed_at: new Date().toISOString() });
    const decision = alertDecision(out.diff);
    let alerted = false;
    if (decision === 'cannot_grade') {
      alerted = await cannotGradeAlert(db);
    } else if (decision !== 'none') {
      // Internal ops alerts go to Slack (sendOpsAlert), not email (Eric, 2026-07-01).
      alerted = (await sendOpsAlert({
        subject: `Ask Mindy regression: ${out.diff.regressions.length} prompt(s) regressed (${out.run_id})`,
        html: report.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>'),
      }).catch(() => ({ ok: false }))).ok;
    }
    // Warn before the token lapses (once per completed run, i.e. nightly), not after every prompt fails.
    const tokenWarning = tokenExpiryWarning(token, new Date());
    if (tokenWarning) await sendOpsAlert({ subject: 'Ask Mindy regression: token needs re-minting', html: tokenWarning }).catch(() => undefined);
    await recordRunSummary(db, out.run_id, { pass: out.diff.counts.pass, fail: out.diff.counts.fail, ungraded: out.diff.counts.ungraded, regressions: out.diff.regressions.length, alerted, report });
    await reportCronOutcome(CRON_JOB_NAME, 'success');
    return NextResponse.json({ ok: true, run_id: out.run_id, completed: true, regressions: out.diff.regressions.length, alert: decision, alerted, counts: out.diff.counts, ...(tokenWarning ? { token_warning: true } : {}) });
  } catch (e) {
    console.error('[ask-mindy-regression] run failed:', e instanceof Error ? e.message : e);
    await reportCronOutcome(CRON_JOB_NAME, 'error', `regression run failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500));
    return NextResponse.json({ ok: false, error: 'regression run failed; see logs' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) { return handle(request); }
export async function POST(request: NextRequest) { return handle(request); }

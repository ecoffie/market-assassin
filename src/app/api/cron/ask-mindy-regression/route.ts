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
import { runBatch, regressionPrompts, regressionReport, shouldAlert, type RegressionPrompt } from '@/lib/chat/eval/regression-run';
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
  return NextResponse.json({ ok: true, skipped: reason, alerted });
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
  if (stale.error) return NextResponse.json({ ok: false, error: `regression table: ${stale.error.message}` }, { status: 503 });

  const store = supabaseRegressionStore(db, { host, promptCount: prompts.length });
  let noEvidence = 0;
  try {
    const out = await runBatch({
      store, prompts, now: () => Date.now(), newRunId: () => `amr-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`,
      budgetMs: BUDGET_MS, hardDeadlineMs: HARD_DEADLINE_MS, profileTrade: process.env.ASK_MINDY_REGRESSION_PROFILE_TRADE || null, requireEvidence: true,
      ask: async (p, history, sessionId, limits) => {
        const t0 = Date.now();
        const timeoutMs = turnTimeoutMs(limits?.timeLeftMs ?? HARD_DEADLINE_MS);
        const turn = await askChat({ host, email, token, message: p.prompt, sessionId: sessionId ?? randomUUID(), history, surface: p.surface, attachments: attachmentsFor(p), timeoutMs });
        if (!turn.error && !turn.evidence.length) noEvidence++;
        return { answer: turn.answer, evidence: turn.evidence, actions: turn.actions, engine: turn.engine, error: turn.error, ms: Date.now() - t0, sessionId: turn.sessionId };
      },
    });
    if (!out.completed || !out.diff) {
      return NextResponse.json({ ok: true, run_id: out.run_id, ran: out.ran.length, remaining: out.remaining, turns_without_evidence: noEvidence });
    }
    const report = regressionReport(out.diff, { run_id: out.run_id, host, completed_at: new Date().toISOString() });
    const alert = shouldAlert(out.diff);
    let alerted = false;
    if (alert) {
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
    return NextResponse.json({ ok: true, run_id: out.run_id, completed: true, regressions: out.diff.regressions.length, alerted, counts: out.diff.counts, ...(tokenWarning ? { token_warning: true } : {}) });
  } catch (e) {
    console.error('[ask-mindy-regression] run failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, error: 'regression run failed; see logs' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) { return handle(request); }
export async function POST(request: NextRequest) { return handle(request); }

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
import { runBatch, regressionPrompts, regressionReport, shouldAlert, type RegressionPrompt } from '@/lib/chat/eval/regression-run';
import { supabaseRegressionStore, recordRunSummary } from '@/lib/chat/eval/regression-store';
import { askChat, tokenExpiryWarning, normalizeRegressionToken, isAuthFailure } from '@/lib/chat/eval/chat-client';
import type { CompetitionPrompt } from '@/lib/chat/eval/competition-grade';
import type { BenchmarkPrompt } from '@/lib/chat/eval/benchmark-run';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 800;

/** Work budget per fire: leaves headroom under maxDuration for the last turn, the diff and the email. */
const BUDGET_MS = 600_000;
const STALE_MS = 24 * 60 * 60 * 1000;

function loadPrompts(): { prompts: RegressionPrompt[]; attachmentsFor: (p: RegressionPrompt) => Array<{ name: string; text: string }> } {
  const root = process.cwd();
  const comp = JSON.parse(readFileSync(join(root, 'tests/fixtures/ask-mindy-competition.json'), 'utf8')) as { prompts: CompetitionPrompt[] };
  const base = JSON.parse(readFileSync(join(root, 'tests/fixtures/claude-mcp-baseline/prompts.json'), 'utf8')) as { prompts: BenchmarkPrompt[] };
  return {
    prompts: regressionPrompts(comp.prompts, base.prompts),
    attachmentsFor: (p) => (p.baseline?.attachments ?? []).map((f) => ({ name: f.split('/').pop() ?? f, text: readFileSync(join(root, 'tests/fixtures/claude-mcp-baseline', f), 'utf8') })),
  };
}

async function handle(request: NextRequest) {
  if (!hasValidCronSecret(request)) return new NextResponse(null, { status: 401 });

  const email = (process.env.ASK_MINDY_REGRESSION_EMAIL || '').trim().toLowerCase();
  const rawToken = process.env.ASK_MINDY_REGRESSION_TOKEN || '';
  const { token, valid: tokenValid } = normalizeRegressionToken(rawToken);
  const host = (process.env.ASK_MINDY_REGRESSION_HOST || 'https://getmindy.ai').replace(/\/+$/, '');
  if (!email || !rawToken.trim()) return NextResponse.json({ ok: true, skipped: 'not_configured' });
  // A token that is not token-shaped even after cleaning is a config error: say so, never send it (2026-11-30).
  if (!tokenValid) {
    const alerted = (await sendOpsAlert({
      subject: 'Ask Mindy regression: the token env var is malformed',
      html: 'ASK_MINDY_REGRESSION_TOKEN is not a token after removing whitespace, literal \\n and quotes. Nothing was run. Re-mint with scripts/provision-regression-account.ts and set the value without a trailing newline.',
    }).catch(() => ({ ok: false }))).ok;
    return NextResponse.json({ ok: false, error: 'token_malformed', alerted }, { status: 500 });
  }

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
      budgetMs: BUDGET_MS, profileTrade: process.env.ASK_MINDY_REGRESSION_PROFILE_TRADE || null, requireEvidence: true,
      // A 401/403 says the TOKEN failed, not the answer: stop the fire and alert, never store a silent "not graded" run.
      stopOn: (a) => (isAuthFailure(a.error) ? 'auth_failed' : null),
      ask: async (p, history, sessionId) => {
        const t0 = Date.now();
        const turn = await askChat({ host, email, token, message: p.prompt, sessionId: sessionId ?? randomUUID(), history, surface: p.surface, attachments: attachmentsFor(p) });
        if (!turn.error && !turn.evidence.length) noEvidence++;
        return { answer: turn.answer, evidence: turn.evidence, actions: turn.actions, engine: turn.engine, error: turn.error, ms: Date.now() - t0, sessionId: turn.sessionId };
      },
    });
    if (out.stopped === 'auth_failed') {
      const alerted = (await sendOpsAlert({
        subject: `Ask Mindy regression: authentication failed (${out.run_id})`,
        html: `The chat route refused the regression account (HTTP 401/403), so nothing was graded this fire. Check ASK_MINDY_REGRESSION_TOKEN (stray characters, expiry; ${tokenExpiryWarning(token, new Date()) ?? 'expiry looks fine'}) and that the account still has Ask Mindy access. The prompt that hit it was not stored and runs again next fire.`,
      }).catch(() => ({ ok: false }))).ok;
      return NextResponse.json({ ok: false, error: 'auth_failed', run_id: out.run_id, ran: out.ran.length, alerted }, { status: 502 });
    }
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

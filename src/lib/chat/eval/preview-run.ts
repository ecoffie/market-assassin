/**
 * Run the regression prompt set against a PR's PREVIEW deployment on demand (Agent 4 / Eric, 2026-11-29: Ask Mindy PRs
 * get preview-tested without Eric's browser or the Mac executor). Same prompts, grading and evidence rule as the
 * scheduled run (regression-run.ts); results stay in memory and come back as a summary the caller writes to JSON.
 *
 * The test account's token is sent ONLY to a Mindy host: https://getmindy.ai, or a Vercel preview of this project
 * (market-assassin-*.vercel.app). Any other host is refused before a request is made.
 */
import { randomUUID } from 'node:crypto';
import { runBatch, type RegressionPrompt, type RegressionResult, type RegressionRun, type RegressionStore } from './regression-run';
import { askChat } from './chat-client';

/** Hosts the regression token may be sent to. */
export function allowedPreviewHost(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  if (u.port) return false;
  // Previews are pinned to this team's suffix: any Vercel user can deploy "market-assassin-evil.vercel.app", only this
  // team gets "-eric-coffies-projects.vercel.app" hosts (Reviewer A, #2733).
  return h === 'getmindy.ai' || h === 'www.getmindy.ai' || /^market-assassin-[a-z0-9-]+-eric-coffies-projects\.vercel\.app$/.test(h);
}

export function memoryStore(): RegressionStore & { rows: RegressionResult[] } {
  const runs: RegressionRun[] = [];
  const rows: RegressionResult[] = [];
  return {
    rows,
    async openRun() { return runs.find((r) => !r.completed_at) ?? null; },
    async startRun(run_id, started_at) { const r = { run_id, started_at, completed_at: null }; runs.push(r); return r; },
    async results(id) { return rows.filter((r) => r.run_id === id); },
    async saveResult(r) { rows.push(r); },
    async completeRun(id, at) { const r = runs.find((x) => x.run_id === id); if (r) r.completed_at = at; },
    async lastCompletedRun() { return null; },
  };
}

export interface PreviewSummary {
  host: string;
  at: string;
  prompts: number;
  pass: number;
  fail: number;
  ungraded: number;
  /** True only when every prompt passed (an ungraded prompt is not a pass). */
  passed: boolean;
  results: Array<Pick<RegressionResult, 'set' | 'prompt_id' | 'pass' | 'failed_checks' | 'error' | 'engine' | 'ms'>>;
}

export async function runPreview(opts: {
  host: string;
  email: string;
  token: string;
  prompts: RegressionPrompt[];
  attachmentsFor?: (p: RegressionPrompt) => Array<{ name: string; text: string }>;
  bypassSecret?: string | null;
  profileTrade?: string | null;
  ask?: typeof askChat;
  now?: () => number;
}): Promise<PreviewSummary> {
  if (!allowedPreviewHost(opts.host)) throw new Error(`refusing to send the regression token to ${opts.host}: only https://getmindy.ai or this team's market-assassin-*-eric-coffies-projects.vercel.app preview`);
  const host = new URL(opts.host).origin;
  const store = memoryStore();
  const ask = opts.ask ?? askChat;
  const extraHeaders = opts.bypassSecret ? { 'x-vercel-protection-bypass': opts.bypassSecret } : undefined;
  await runBatch({
    store, prompts: opts.prompts, now: opts.now ?? (() => Date.now()), newRunId: () => `preview-${randomUUID().slice(0, 8)}`,
    budgetMs: Number.MAX_SAFE_INTEGER, requireEvidence: true, profileTrade: opts.profileTrade ?? null,
    ask: async (p, history, sessionId) => {
      const t0 = Date.now();
      const turn = await ask({ host, email: opts.email, token: opts.token, message: p.prompt, sessionId: sessionId ?? randomUUID(), history, surface: p.surface, attachments: opts.attachmentsFor?.(p) ?? [], extraHeaders });
      return { answer: turn.answer, evidence: turn.evidence, actions: turn.actions, engine: turn.engine, error: turn.error, ms: Date.now() - t0, sessionId: turn.sessionId };
    },
  });
  const results = store.rows.map(({ set, prompt_id, pass, failed_checks, error, engine, ms }) => ({ set, prompt_id, pass, failed_checks, error, engine, ms }));
  const pass = results.filter((r) => r.pass === true).length;
  const fail = results.filter((r) => r.pass === false).length;
  const ungraded = results.filter((r) => r.pass === null).length;
  return { host, at: new Date().toISOString(), prompts: results.length, pass, fail, ungraded, passed: results.length > 0 && pass === results.length, results };
}

/** A short markdown table for the PR. */
export function previewTable(s: PreviewSummary): string {
  const lines = [`Preview regression on ${s.host}: ${s.pass} pass, ${s.fail} fail, ${s.ungraded} not graded, of ${s.prompts}.`, '', '| Prompt | Result | Detail |', '|---|---|---|'];
  for (const r of s.results) lines.push(`| ${r.set}/${r.prompt_id} | ${r.pass === true ? 'pass' : r.pass === false ? '**fail**' : 'not graded'} | ${(r.error ?? r.failed_checks.join('; ') ?? '').replace(/\|/g, '\\|') || '–'} |`);
  return lines.join('\n');
}

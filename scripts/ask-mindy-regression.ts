#!/usr/bin/env -S npx tsx
/**
 * Run the Ask Mindy regression prompt set against a PR's PREVIEW deployment (or production) on demand, as the
 * dedicated regression test account. Same prompts, grading and evidence rule as the scheduled run (#2708).
 *
 *   npx tsx scripts/ask-mindy-regression.ts --pr <number>            (the PR's own Vercel deployment)
 *   npx tsx scripts/ask-mindy-regression.ts --preview <https://market-assassin-…vercel.app> --sha <commit> \
 *     [--prompts competition|baseline|all] [--only C1,B2] [--out <summary.json>] [--md <table.md>]
 *
 * Env (from .env.local, never printed): ASK_MINDY_REGRESSION_EMAIL, ASK_MINDY_REGRESSION_TOKEN; optional
 * VERCEL_AUTOMATION_BYPASS_SECRET (sent as x-vercel-protection-bypass to a protected preview) and
 * ASK_MINDY_REGRESSION_PROFILE_TRADE. The preview needs ASK_MINDY_TRACE_EVENTS=true (or the account in
 * ASK_MINDY_TRACE_ACCOUNTS): without tool evidence every prompt is "not graded", never a pass.
 * Exit 0 only when every prompt passed. The token goes only to getmindy.ai or to a preview host that this repo's GitHub
 * deployment record names for the PR / commit (checked before any chat request), and redirects are never followed (a redirect would carry the token and the bypass header to its target).
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { regressionPrompts, type RegressionPrompt } from '../src/lib/chat/eval/regression-run';
import { normalizeRegressionToken, isAuthFailure } from '../src/lib/chat/eval/chat-client';
import { runPreview, previewTable, allowedPreviewHost, githubGet, prHeadSha, repoDeploymentHosts, type GithubGet } from '../src/lib/chat/eval/preview-run';
import type { CompetitionPrompt } from '../src/lib/chat/eval/competition-grade';
import type { BenchmarkPrompt } from '../src/lib/chat/eval/benchmark-run';


/** The prompt set to run: competition, baseline (B-prompts) or all; --only narrows it (parents of follow-ups included). */
export function selectPrompts(all: RegressionPrompt[], set: string, only: string[] | null): RegressionPrompt[] {
  const bySet = set === 'all' ? all : all.filter((p) => p.set === set);
  if (!only?.length) return bySet;
  const want = new Set(only);
  for (const p of bySet) if (want.has(p.id) && p.follow_up_of) want.add(p.follow_up_of);
  return bySet.filter((p) => want.has(p.id));
}

export interface CliIo {
  log: (s: string) => void;
  error: (s: string) => void;
  write: (path: string, text: string) => void;
  run?: typeof runPreview;
  gh?: GithubGet;
}

/** The CLI, testable: returns the exit code. Never prints the token (a runtime test feeds a canary through every path). */
export async function cli(argv: string[], env: Record<string, string | undefined>, io: CliIo): Promise<number> {
  const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i > -1 ? argv[i + 1] : undefined; };
  const gh = io.gh ?? githubGet(env);
  const prArg = arg('pr');
  let sha = arg('sha') ?? null;
  let host = arg('preview') ?? '';
  try {
    if (prArg) {
      if (!/^\d+$/.test(prArg)) { io.error('✗ --pr must be a PR number'); return 2; }
      sha = await prHeadSha(Number(prArg), gh);
    }
    // --pr with no --preview: use the Vercel deployment GitHub records for the PR's head commit.
    if (!host && sha) {
      const hosts = [...(await repoDeploymentHosts(sha, gh))].sort();
      if (!hosts.length) { io.error(`✗ no successful Vercel deployment recorded for ${sha.slice(0, 12)} yet`); return 2; }
      host = `https://${hosts[0]}`;
    }
  } catch (e) {
    io.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  if (host.includes('.vercel.app') && !sha) { io.error('✗ a preview host needs --pr <number> or --sha <commit> so it can be checked against this repo\'s deployments'); return 2; }
  if (!allowedPreviewHost(host)) { io.error(`✗ --preview must be https://getmindy.ai or a market-assassin-*-eric-coffies-projects.vercel.app URL (got "${host}")`); return 2; }
  const email = (env.ASK_MINDY_REGRESSION_EMAIL || '').trim();
  const norm = normalizeRegressionToken(env.ASK_MINDY_REGRESSION_TOKEN);
  const token = norm.token;
  if (env.ASK_MINDY_REGRESSION_TOKEN && !norm.valid) { io.error('✗ ASK_MINDY_REGRESSION_TOKEN is malformed (not a token after removing whitespace, literal \\n and quotes)'); return 2; }
  if (!email || !token) { io.error('✗ ASK_MINDY_REGRESSION_EMAIL / ASK_MINDY_REGRESSION_TOKEN not set (.env.local)'); return 2; }
  const set = arg('prompts') ?? 'all';
  if (!['competition', 'baseline', 'all'].includes(set)) { io.error('✗ --prompts must be competition, baseline or all'); return 2; }
  const root = process.cwd();
  const comp = JSON.parse(readFileSync(join(root, 'tests/fixtures/ask-mindy-competition.json'), 'utf8')) as { prompts: CompetitionPrompt[] };
  const base = JSON.parse(readFileSync(join(root, 'tests/fixtures/claude-mcp-baseline/prompts.json'), 'utf8')) as { prompts: BenchmarkPrompt[] };
  const prompts = selectPrompts(regressionPrompts(comp.prompts, base.prompts), set, arg('only')?.split(',').map((s) => s.trim()).filter(Boolean) ?? null);
  const origin = new URL(host).origin;
  io.log(`Running ${prompts.length} prompt(s) against ${origin} as ${email.replace(/^(.).*@/, '$1…@')} …`);
  let summary;
  try {
    summary = await (io.run ?? runPreview)({
      host: origin, email, token, prompts,
      ...(sha ? { deployment: { sha, gh } } : {}),
      attachmentsFor: (p) => (p.baseline?.attachments ?? []).map((f) => ({ name: f.split('/').pop() ?? f, text: readFileSync(join(root, 'tests/fixtures/claude-mcp-baseline', f), 'utf8') })),
      bypassSecret: env.VERCEL_AUTOMATION_BYPASS_SECRET || null,
      profileTrade: env.ASK_MINDY_REGRESSION_PROFILE_TRADE || null,
    });
  } catch (e) {
    // Belt and braces: scrub the token and bypass secret from any error text before it is printed.
    let msg = e instanceof Error ? e.message : String(e);
    for (const secret of [token, env.VERCEL_AUTOMATION_BYPASS_SECRET].filter((x): x is string => !!x)) msg = msg.split(secret).join('[redacted]');
    io.error(`✗ ${msg}`);
    return 2;
  }
  if (summary.results.some((r) => isAuthFailure(r.error))) {
    io.error('✗ authentication failed (HTTP 401/403): the chat route refused the regression account. Check ASK_MINDY_REGRESSION_TOKEN (stray characters, expiry) and the account\'s access.');
    return 2;
  }
  const table = previewTable(summary);
  io.log(`\n${table}`);
  const out = arg('out');
  if (out) io.write(out, `${JSON.stringify(summary, null, 2)}\n`);
  const md = arg('md');
  if (md) io.write(md, `${table}\n`);
  return summary.passed ? 0 : 1;
}

if (process.argv[1]?.endsWith('ask-mindy-regression.ts')) {
  cli(process.argv, process.env, { log: (s) => console.log(s), error: (s) => console.error(s), write: (p, t) => writeFileSync(p, t) })
    .then((code) => process.exit(code), () => { console.error('✗ unexpected failure'); process.exit(2); });
}

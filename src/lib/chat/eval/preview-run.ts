/**
 * Run the regression prompt set against a PR's PREVIEW deployment on demand (Agent 4 / Eric, 2026-11-29: Ask Mindy PRs
 * get preview-tested without Eric's browser or the Mac executor). Same prompts, grading and evidence rule as the
 * scheduled run (regression-run.ts); results stay in memory and come back as a summary the caller writes to JSON.
 *
 * The test account's token is sent ONLY to a Mindy host: https://getmindy.ai, or a Vercel preview that this repo's own
 * GitHub deployment record names for the given commit (repoDeploymentHosts). Any other host is refused before a chat
 * request is made. Branch-alias hosts (market-assassin-git-<branch>-…) are not in deployment records: use --pr.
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

/** GET a GitHub REST path (e.g. "/repos/o/r/deployments?sha=..") and return the parsed JSON. Injected for tests. */
export type GithubGet = (path: string) => Promise<unknown>;

const REPO = 'ecoffie/market-assassin';

/** The default GitHub reader: public REST API, with GITHUB_TOKEN / GH_TOKEN when set (rate limit only). */
export function githubGet(env: Record<string, string | undefined> = process.env): GithubGet {
  return async (path) => {
    const token = env.GITHUB_TOKEN || env.GH_TOKEN;
    const res = await fetch(`https://api.github.com${path}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'ask-mindy-regression', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      redirect: 'manual',
    });
    if (!res.ok) throw new Error(`GitHub ${path.split('?')[0]}: HTTP ${res.status}${res.status === 403 && !token ? ' (rate limited without a token: set GITHUB_TOKEN or GH_TOKEN)' : ''}`);
    return res.json();
  };
}

const isVercelHost = (h: string) => h.endsWith('.vercel.app');

/**
 * The preview hosts Vercel deployed for one commit of THIS repo: GitHub deployment statuses created by vercel[bot]
 * with state success. This is the ownership check (Release Bay on #2733): a host passes only when this repo's own
 * deployment record names it, so no assumption about who can register a Vercel project name is needed.
 */
export async function repoDeploymentHosts(sha: string, gh: GithubGet): Promise<Set<string>> {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error(`not a commit sha: ${sha}`);
  const hosts = new Set<string>();
  const deployments = (await gh(`/repos/${REPO}/deployments?sha=${sha}&per_page=20`)) as Array<{ id: number; creator?: { login?: string } }>;
  for (const d of Array.isArray(deployments) ? deployments : []) {
    if (d.creator?.login !== 'vercel[bot]') continue;
    const statuses = (await gh(`/repos/${REPO}/deployments/${d.id}/statuses?per_page=20`)) as Array<{ state?: string; environment_url?: string; creator?: { login?: string } }>;
    for (const st of Array.isArray(statuses) ? statuses : []) {
      if (st.state !== 'success' || st.creator?.login !== 'vercel[bot]' || !st.environment_url) continue;
      try { hosts.add(new URL(st.environment_url).hostname.toLowerCase()); } catch { /* malformed url: not proof */ }
    }
  }
  return hosts;
}

/**
 * True when `sha` is the head of at least one branch of THIS repo. If the team's Vercel ever builds a fork PR, vercel[bot]
 * records that deployment here too, so a deployment record alone does not prove the code is ours (Reviewer A on #2748).
 */
export async function isRepoBranchHead(sha: string, gh: GithubGet): Promise<boolean> {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return false;
  const branches = (await gh(`/repos/${REPO}/commits/${sha}/branches-where-head`)) as Array<{ name?: string }>;
  return Array.isArray(branches) && branches.some((b) => typeof b?.name === 'string' && b.name.length > 0);
}

/** A PR's head commit (for --pr). */
export async function prHeadSha(pr: number, gh: GithubGet): Promise<string> {
  const p = (await gh(`/repos/${REPO}/pulls/${pr}`)) as { head?: { sha?: string; repo?: { full_name?: string } } };
  if (p.head?.repo?.full_name !== REPO || !p.head.sha) throw new Error(`PR ${pr}: head is not a branch of ${REPO}`);
  return p.head.sha;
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
    async latestRun() { return runs.at(-1) ?? null; },
    async abandonRun(id, at) { const r = runs.find((x) => x.run_id === id); if (r) r.completed_at = at; },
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
  /** Required for a *.vercel.app host: the commit whose Vercel deployment this host must be (ownership check). */
  deployment?: { sha: string; gh?: GithubGet };
}): Promise<PreviewSummary> {
  if (!allowedPreviewHost(opts.host)) throw new Error(`refusing to send the regression token to ${opts.host}: only https://getmindy.ai or this team's market-assassin-*-eric-coffies-projects.vercel.app preview`);
  const host = new URL(opts.host).origin;
  const hostname = new URL(opts.host).hostname.toLowerCase();
  if (isVercelHost(hostname)) {
    if (!opts.deployment?.sha) throw new Error(`refusing to send the regression token to ${hostname}: a preview host needs --pr or --sha so it can be checked against this repo's deployments`);
    const gh = opts.deployment.gh ?? githubGet();
    if (!(await isRepoBranchHead(opts.deployment.sha, gh))) throw new Error(`refusing to send the regression token to ${hostname}: ${opts.deployment.sha.slice(0, 12)} is not the head of a branch of ${REPO} (a fork commit, or the branch has moved on: use the PR's current head)`);
    const owned = await repoDeploymentHosts(opts.deployment.sha, gh);
    if (!owned.has(hostname)) throw new Error(`refusing to send the regression token to ${hostname}: it is not a Vercel deployment of ${REPO} at ${opts.deployment.sha.slice(0, 12)} (found: ${[...owned].join(', ') || 'none'})`);
  }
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

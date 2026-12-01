/**
 * Post the `merge-gate` check for the PR in this GitHub event.
 * Deterministic. Skips the write when the newest merge-gate check on that SHA already says the same thing,
 * so the check_suite event caused by posting the check does not loop.
 *
 *   GH_APP_ID / GH_APP_SLUG     the GitHub App that must have created orbital/owner-approval
 *   CODEX_REVIEWER_LOGIN        GitHub login of the Codex bot. Empty uses chatgpt-codex-connector[bot].
 */
import { readFileSync } from 'node:fs';
import { installationToken } from '../../src/lib/orbital/github-app';
import { MERGE_GATE_CHECK, OWNER_APPROVAL_CHECK, actionsCheckRuns, evaluateMergeGate, type OwnerCheck, type PullReview } from '../../src/lib/release/merge-gate';
import { newestVerify } from '../../src/lib/release/train';
import type { ChangedFile } from '../../src/lib/release/risk-tier';

const REPO = process.env.GITHUB_REPOSITORY || 'ecoffie/market-assassin';

async function gh<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.github.com/${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'mindy-merge-gate',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

function eventTarget(eventName: string, event: Record<string, unknown>): { pr: number; sha: string } | null {
  if (eventName === 'workflow_dispatch') {
    const n = Number((event.inputs as { pr?: string } | undefined)?.pr);
    if (Number.isInteger(n) && n > 0) return { pr: n, sha: '' };
  }
  if (eventName === 'issue_comment') {
    const issue = event.issue as { number?: number; pull_request?: unknown } | undefined;
    const comment = event.comment as { user?: { type?: string } } | undefined;
    if (issue?.pull_request && issue.number && comment?.user?.type === 'Bot') return { pr: issue.number, sha: '' };
  }
  const pr = event.pull_request as { number?: number; head?: { sha?: string } } | undefined;
  if (eventName === 'pull_request_target' && pr?.number && pr.head?.sha) return { pr: pr.number, sha: pr.head.sha };
  const run = event.workflow_run as { head_sha?: string; pull_requests?: Array<{ number: number }> } | undefined;
  if (eventName === 'workflow_run' && run?.head_sha && run.pull_requests?.[0]) return { pr: run.pull_requests[0].number, sha: run.head_sha };
  const cr = event.check_run as { head_sha?: string; pull_requests?: Array<{ number: number }> } | undefined;
  if (eventName === 'check_run' && cr?.head_sha && cr.pull_requests?.[0]) return { pr: cr.pull_requests[0].number, sha: cr.head_sha };
  const cs = event.check_suite as { head_sha?: string; pull_requests?: Array<{ number: number }> } | undefined;
  if (eventName === 'check_suite' && cs?.head_sha && cs.pull_requests?.[0]) return { pr: cs.pull_requests[0].number, sha: cs.head_sha };
  return null;
}

async function filesOf(token: string, pr: number): Promise<ChangedFile[]> {
  const out: ChangedFile[] = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await gh<Array<{ filename: string; status: string; patch?: string }>>(token, 'GET', `repos/${REPO}/pulls/${pr}/files?per_page=100&page=${page}`);
    out.push(...batch.map((f) => ({ filename: f.filename, status: f.status, patch: f.patch })));
    if (batch.length < 100) break;
  }
  return out;
}

async function checkRunsOf(token: string, sha: string): Promise<Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; head_sha: string; app: { id: number; slug: string } | null; output?: { summary?: string | null } }>> {
  const out: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; head_sha: string; app: { id: number; slug: string } | null; output?: { summary?: string | null } }> = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh<{ check_runs: typeof out }>(token, 'GET', `repos/${REPO}/commits/${sha}/check-runs?per_page=100&page=${page}`);
    out.push(...batch.check_runs);
    if (batch.check_runs.length < 100) break;
  }
  return out;
}

interface GhActor { login: string; type?: string | null }
interface GhVia { slug?: string | null }

async function reviewsOf(token: string, pr: number): Promise<PullReview[]> {
  const out: PullReview[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh<Array<{ user: GhActor | null; state: string; commit_id: string | null; submitted_at: string | null; body?: string | null; performed_via_github_app?: GhVia | null }>>(token, 'GET', `repos/${REPO}/pulls/${pr}/reviews?per_page=100&page=${page}`);
    out.push(...batch.filter((r) => r.user && r.submitted_at).map((r) => ({
      login: r.user!.login,
      state: r.state,
      commitId: r.commit_id,
      submittedAt: r.submitted_at!,
      body: r.body ?? '',
      userType: r.user!.type ?? null,
      appSlug: r.performed_via_github_app?.slug ?? null,
    })));
    if (batch.length < 100) break;
  }
  for (let page = 1; page <= 10; page++) {
    const batch = await gh<Array<{ user: GhActor | null; body?: string | null; created_at?: string; updated_at?: string; performed_via_github_app?: GhVia | null }>>(token, 'GET', `repos/${REPO}/issues/${pr}/comments?per_page=100&page=${page}`);
    out.push(...batch.filter((c) => c.user && (c.updated_at || c.created_at)).map((c) => ({
      login: c.user!.login,
      state: 'COMMENTED',
      commitId: null,
      submittedAt: c.updated_at || c.created_at!,
      body: c.body ?? '',
      userType: c.user!.type ?? null,
      appSlug: c.performed_via_github_app?.slug ?? null,
    })));
    if (batch.length < 100) break;
  }
  return out;
}

async function main(): Promise<number> {
  let token: string;
  try { token = await installationToken(); }
  catch (e) { console.error(`GitHub App token unavailable, so no merge-gate check was posted: ${(e as Error).message}`); return 1; }
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH || '/dev/null', 'utf8')) as Record<string, unknown>;
  let target = eventTarget(eventName, event);
  if (!target) {
    const sha = (event.check_run as { head_sha?: string } | undefined)?.head_sha
      || (event.check_suite as { head_sha?: string } | undefined)?.head_sha
      || (event.workflow_run as { head_sha?: string } | undefined)?.head_sha;
    if (sha) {
      const prs = await gh<Array<{ number: number; state?: string }>>(token, 'GET', `repos/${REPO}/commits/${sha}/pulls`);
      const open = prs.find((p) => p.state === 'open');
      if (open) target = { pr: open.number, sha };
    }
  }
  if (!target) { console.log('no open pull request on this event; nothing to check'); return 0; }

  const pull = await gh<{ state: string; merged: boolean; head: { sha: string }; labels: Array<{ name: string }> }>(token, 'GET', `repos/${REPO}/pulls/${target.pr}`);
  if (pull.merged || pull.state !== 'open') { console.log(`#${target.pr} is not open; not posting merge-gate`); return 0; }
  const headSha = pull.head.sha;
  const [files, reviews, runs] = await Promise.all([
    filesOf(token, target.pr),
    reviewsOf(token, target.pr),
    checkRunsOf(token, headSha),
  ]);
  const ownerRun = runs.filter((r) => r.name === OWNER_APPROVAL_CHECK).sort((a, b) => (Date.parse(b.started_at ?? '') || 0) - (Date.parse(a.started_at ?? '') || 0) || b.id - a.id)[0];
  const owner: OwnerCheck | null = ownerRun ? { name: ownerRun.name, sha: ownerRun.head_sha, conclusion: ownerRun.conclusion, status: ownerRun.status, appId: ownerRun.app?.id ?? null, appSlug: ownerRun.app?.slug ?? null } : null;
  const actionsRuns = actionsCheckRuns(runs);
  const result = evaluateMergeGate({
    files,
    labels: pull.labels.map((l) => l.name),
    headSha,
    verify: newestVerify(actionsRuns),
    owner,
    appId: process.env.GH_APP_ID || null,
    appSlug: process.env.GH_APP_SLUG || null,
    reviews,
    codexLogin: process.env.CODEX_REVIEWER_LOGIN || null,
  });
  const conclusion = result.pass ? 'success' : 'failure';
  const appId = process.env.GH_APP_ID || '';
  const appSlug = process.env.GH_APP_SLUG || '';
  const existing = runs.filter((r) => r.name === MERGE_GATE_CHECK && ((appId && String(r.app?.id) === appId) || (appSlug && r.app?.slug === appSlug))).sort((a, b) => b.id - a.id)[0];
  const code = result.pass ? 0 : 1;
  if (existing && existing.conclusion === conclusion && (existing.output?.summary ?? '') === result.summary) {
    console.log(`merge-gate already ${conclusion} on ${headSha.slice(0, 9)}; not posting again`);
    return code;
  }
  await gh(token, 'POST', `repos/${REPO}/check-runs`, {
    name: MERGE_GATE_CHECK,
    head_sha: headSha,
    status: 'completed',
    conclusion,
    completed_at: new Date().toISOString(),
    output: { title: result.pass ? `merge-gate passed (${result.tier})` : `merge-gate failed (${result.tier})`, summary: result.summary },
  });
  console.log(`merge-gate ${conclusion} on ${headSha} (#${target.pr}): ${result.summary}`);
  return code;
}

main().then((code) => process.exit(code)).catch((e) => { console.error((e as Error).message); process.exit(1); });

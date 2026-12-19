/**
 * Shared production helpers for release scripts (prod-check, rotate-key). Read-only: GitHub GETs and unauthenticated
 * GETs to Mindy hosts.
 *
 * servingDeployment(): which GitHub Production deployment getmindy.ai is serving RIGHT NOW. Vercel writes the serving
 * deployment id (data-dpl-id) into every page; we match it to the deployment whose own URL serves the same id. A
 * build that merely succeeded doesn't count, and a promote or rollback is caught.
 */
import { execFileSync } from 'node:child_process';
import { DEFAULT_BASE, extractDeploymentId, isFirewallResponse, type ObservedResponse } from '../../../src/lib/release/prod-check';

export const REPO = process.env.PROD_CHECK_REPO || 'ecoffie/market-assassin';
const UA = 'mindy-release-scripts/1 (read-only)';
const REQUEST_TIMEOUT_MS = 20_000;
// gh api payloads far exceed execFileSync's 1 MiB default maxBuffer: the recursive main tree is
// ~3.8 MB (2026-12-15: 3,778,743 bytes / 14,300 entries) and a large PR's files list (with patch
// text) crosses the default too. Both killed the child (spawnSync gh ENOBUFS), so the weekly
// open-PR triage workflow failed on every scheduled run. 16 MiB matches train.ts's own gh reads.
const GH_API_MAX_BUFFER = 16 * 1024 * 1024;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function gh<T>(path: string): Promise<T> {
  // Prefer the gh CLI (it carries the runner's auth); fall back to the REST API (token if set, else anonymous).
  try {
    return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: GH_API_MAX_BUFFER })) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`gh api ${path} failed: ${String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]}`);
  }
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': UA, ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function get(url: string, method: 'GET' | 'HEAD' = 'GET'): Promise<ObservedResponse> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method, redirect: 'manual', signal: ctl.signal, headers: { 'user-agent': UA, 'cache-control': 'no-cache' } });
    const body = method === 'HEAD' ? '' : await res.text();
    return { url, status: res.status, location: res.headers.get('location'), body, mitigated: res.headers.get('x-vercel-mitigated') };
  } finally {
    clearTimeout(t);
  }
}

/** GET, retrying while Vercel's firewall answers instead of the app (5 s, 15 s, 30 s). The last response is returned. */
export const FIREWALL_BACKOFF_MS = [5_000, 15_000, 30_000];
export async function getSettled(url: string, method: 'GET' | 'HEAD' = 'GET'): Promise<ObservedResponse> {
  let res = await get(url, method);
  for (const wait of FIREWALL_BACKOFF_MS) {
    if (!isFirewallResponse(res)) break;
    await sleep(wait);
    res = await get(url, method);
  }
  return res;
}

interface Deployment { id: number; sha: string; environment: string; created_at: string }
interface DeploymentStatus { state: string; environment_url?: string }

export type Serving = { sha: string; dpl: string; createdAt: string } | { sha: null; reason: string; firewall?: boolean };

/** The GitHub Production deployment getmindy.ai serves right now, or why it cannot be established. */
export async function servingDeployment(): Promise<Serving> {
  const liveRes = await getSettled(`${DEFAULT_BASE}/trust`);
  if (isFirewallResponse(liveRes)) return { sha: null, reason: `Vercel firewall challenged ${DEFAULT_BASE}/trust (x-vercel-mitigated: ${liveRes.mitigated ?? 'set'})`, firewall: true };
  const live = extractDeploymentId(liveRes.body);
  if (!live) return { sha: null, reason: 'getmindy.ai served no data-dpl-id' };
  const deps = await gh<Deployment[]>(`repos/${REPO}/deployments?environment=Production&per_page=15`);
  for (const d of deps) {
    const [st] = await gh<DeploymentStatus[]>(`repos/${REPO}/deployments/${d.id}/statuses?per_page=1`);
    if (st?.state !== 'success' || !st.environment_url) continue;
    try {
      const dpl = extractDeploymentId((await getSettled(new URL('/trust', st.environment_url).toString())).body);
      if (dpl === live) return { sha: d.sha, dpl, createdAt: d.created_at };
    } catch { /* that deployment URL did not answer; try the next */ }
  }
  return { sha: null, reason: `no recent GitHub Production deployment serves ${live}` };
}

export async function containsCommit(servingCommit: string, mergeSha: string): Promise<boolean> {
  if (servingCommit === mergeSha) return true;
  const cmp = await gh<{ status: string }>(`repos/${REPO}/compare/${mergeSha}...${servingCommit}`);
  return cmp.status === 'ahead' || cmp.status === 'identical';
}

/**
 * Run a merged PR's declared production checks (the fenced `prod-check` block in its body).
 *
 *   npx tsx scripts/release/prod-check.ts <pr-number> [--timeout-min 20] [--no-wait] [--checks-file <path>]
 *
 * --checks-file reads the checks from a file (fenced block or bare lines) instead of the PR body; for trying checks
 * against an already-merged PR.
 *
 * 1. Reads the PR: it must be merged; its merge commit is the SHA to look for.
 * 2. Waits until PRODUCTION SERVES that commit (CLAUDE.md: "the serving SHA contains the merge"), not merely until
 *    a build succeeded. The serving deployment is identified by the data-dpl-id Vercel writes into getmindy.ai's
 *    HTML, matched to the GitHub "Production" deployment whose own URL serves the same id. Then GitHub's compare
 *    API says whether that deployment's commit contains the merge. A rollback or promote is therefore caught.
 * 3. Runs each check (GET/HEAD, no auth, Mindy hosts only, redirects followed only where the check says so).
 *
 * Exit codes: 0 all checks passed · 1 a check failed · 2 could not run or could not verify (no block, parse error,
 * PR not merged, production does not contain the merge within the timeout, serving deployment not identifiable, or
 * Vercel's firewall kept answering a check: x-vercel-mitigated, retried 3 times, reported as unverified, not failed).
 *
 * GitHub access: the `gh` CLI if installed, else the REST API with GITHUB_TOKEN / GH_TOKEN, else anonymous (public repo).
 * Read-only: it never writes to GitHub, Vercel or the app.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_BASE, evaluateStep, extractDeploymentId, isFirewallResponse, parseProdChecks, resolveTarget,
  type Check, type ObservedResponse,
} from '../../src/lib/release/prod-check';

const REPO = process.env.PROD_CHECK_REPO || 'ecoffie/market-assassin';
const UA = 'mindy-prod-check/1 (+release runner; read-only)';
const REQUEST_TIMEOUT_MS = 20_000;

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : fallback;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function gh<T>(path: string): Promise<T> {
  // Prefer the gh CLI (it carries the runner's auth); fall back to the REST API (token if set, else anonymous).
  try {
    return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) as T;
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

async function get(url: string, method: 'GET' | 'HEAD' = 'GET'): Promise<ObservedResponse> {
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
const FIREWALL_BACKOFF_MS = [5_000, 15_000, 30_000];
async function getSettled(url: string, method: 'GET' | 'HEAD' = 'GET'): Promise<ObservedResponse> {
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

/** The commit production is serving right now, or null when it cannot be established. */
async function servingSha(): Promise<{ sha: string; dpl: string } | { sha: null; reason: string }> {
  const live = extractDeploymentId((await getSettled(`${DEFAULT_BASE}/trust`)).body);
  if (!live) return { sha: null, reason: 'getmindy.ai served no data-dpl-id' };
  const deps = await gh<Deployment[]>(`repos/${REPO}/deployments?environment=Production&per_page=15`);
  for (const d of deps) {
    const [st] = await gh<DeploymentStatus[]>(`repos/${REPO}/deployments/${d.id}/statuses?per_page=1`);
    if (st?.state !== 'success' || !st.environment_url) continue;
    try {
      const dpl = extractDeploymentId((await getSettled(new URL('/trust', st.environment_url).toString())).body);
      if (dpl === live) return { sha: d.sha, dpl };
    } catch { /* that deployment URL did not answer; try the next */ }
  }
  return { sha: null, reason: `no recent GitHub Production deployment serves ${live}` };
}

async function contains(servingCommit: string, mergeSha: string): Promise<boolean> {
  if (servingCommit === mergeSha) return true;
  const cmp = await gh<{ status: string }>(`repos/${REPO}/compare/${mergeSha}...${servingCommit}`);
  return cmp.status === 'ahead' || cmp.status === 'identical';
}

/** fails: the app answered wrongly. unverified: the firewall kept answering, so nothing was learned about the page. */
async function runCheck(c: Check): Promise<{ fails: string[]; unverified: string | null }> {
  let url = c.url;
  for (let i = 0; i < c.steps.length; i++) {
    const step = c.steps[i]!;
    let res: ObservedResponse;
    try {
      res = await getSettled(url, c.method);
    } catch (e) {
      return { fails: [], unverified: `request to ${url} failed: ${(e as Error).name === 'AbortError' ? 'timed out' : (e as Error).message}` };
    }
    if (isFirewallResponse(res)) return { fails: [], unverified: `Vercel firewall answered ${res.status} (x-vercel-mitigated: ${res.mitigated}) after ${FIREWALL_BACKOFF_MS.length + 1} tries` };
    const fails = evaluateStep(step, res).map((f) => (c.steps.length > 1 ? `step ${i + 1} (${url}): ${f}` : f));
    if (fails.length) return { fails, unverified: null };
    if (i < c.steps.length - 1) {
      const next = res.location ? resolveTarget(new URL(res.location, url).toString()) : null;
      if (!next) return { fails: [`step ${i + 1}: redirect to ${res.location ?? '(none)'} is not a Mindy https URL; not followed`], unverified: null };
      url = next;
    }
  }
  return { fails: [], unverified: null };
}

async function main(): Promise<number> {
  const pr = Number(process.argv[2]);
  if (!Number.isInteger(pr) || pr <= 0) {
    console.error('usage: npx tsx scripts/release/prod-check.ts <pr-number> [--timeout-min 20] [--no-wait] [--checks-file <path>]');
    return 2;
  }
  const timeoutMin = Number(arg('--timeout-min', '20'));
  const wait = !process.argv.includes('--no-wait');

  const p = await gh<{ number: number; title: string; merged: boolean; merge_commit_sha: string | null; body: string | null }>(`repos/${REPO}/pulls/${pr}`);
  const checksFile = arg('--checks-file');
  let source = p.body;
  if (checksFile) {
    const raw = readFileSync(checksFile, 'utf8');
    source = raw.includes('```prod-check') ? raw : '```prod-check\n' + raw + '\n```';
  }
  const parsed = parseProdChecks(source);
  console.log(`PR #${p.number}: ${p.title}`);
  if (!parsed.hasBlock) { console.error('✗ no ```prod-check block in the PR body'); return 2; }
  if (parsed.errors.length) { parsed.errors.forEach((e) => console.error(`✗ ${e}`)); return 2; }
  if (!parsed.checks.length) { console.error('✗ the prod-check block has no checks'); return 2; }
  if (!p.merged || !p.merge_commit_sha) { console.error('✗ PR is not merged; nothing to check in production'); return 2; }
  const mergeSha = p.merge_commit_sha;

  const deadline = Date.now() + timeoutMin * 60_000;
  for (;;) {
    const s = await servingSha();
    if (s.sha && (await contains(s.sha, mergeSha))) {
      console.log(`✓ production serves ${s.sha.slice(0, 9)} (${s.dpl}), which contains merge ${mergeSha.slice(0, 9)}`);
      break;
    }
    const why = 'reason' in s ? s.reason : `production serves ${s.sha.slice(0, 9)}, which does not contain merge ${mergeSha.slice(0, 9)} yet`;
    if (!wait || Date.now() > deadline) { console.error(`✗ ${why}`); return 2; }
    console.log(`… ${why}; checking again in 30 s`);
    await sleep(30_000);
  }

  let failed = 0;
  let unverified = 0;
  for (const c of parsed.checks) {
    const r = await runCheck(c);
    if (r.fails.length) {
      failed++;
      console.log(`✗ ${c.source}`);
      r.fails.forEach((f) => console.log(`    ${f}`));
    } else if (r.unverified) {
      unverified++;
      console.log(`? ${c.source}`);
      console.log(`    unverified: ${r.unverified}`);
    } else {
      console.log(`✓ ${c.source}`);
    }
  }
  const n = parsed.checks.length;
  if (failed) { console.log(`\n${failed} of ${n} production checks failed${unverified ? `, ${unverified} unverified` : ''}`); return 1; }
  if (unverified) { console.log(`\n${unverified} of ${n} production checks could not be verified (not failures)`); return 2; }
  console.log(`\nAll ${n} production checks passed`);
  return 0;
}

main().then((code) => process.exit(code), (e) => { console.error(`✗ ${(e as Error).message}`); process.exit(2); });

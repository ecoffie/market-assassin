/**
 * GitHub App calls for owner approval. The private key stays in the server env (GH_APP_PRIVATE_KEY) and is never logged.
 * No webhook: Orbital creates the check run and the PR comment with an installation token.
 */

import { createSign } from 'node:crypto';
import { OWNER_APPROVAL_CHECK } from '@/lib/release/merge-gate';
import { newestVerify } from '@/lib/release/train';

const REPO = process.env.ORBITAL_GITHUB_REPO || 'ecoffie/market-assassin';

export function githubAppConfigured(): boolean {
  return !!(process.env.GH_APP_ID && process.env.GH_APP_PRIVATE_KEY && process.env.GH_APP_INSTALLATION_ID);
}

/** RS256 JWT for the GitHub App. `iat` is 60s in the past: GitHub rejects a clock that is slightly ahead. */
export function githubAppJwt(appId: string, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iat: nowSec - 60, exp: nowSec + 9 * 60, iss: appId })).toString('base64url');
  const data = `${header}.${payload}`;
  const sign = createSign('RSA-SHA256');
  sign.update(data);
  const sig = sign.sign(privateKeyPem).toString('base64url');
  return `${data}.${sig}`;
}

function privateKey(): string {
  return (process.env.GH_APP_PRIVATE_KEY ?? '').replace(/\\n/g, '\n');
}

async function gh(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`https://api.github.com/${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'mindy-orbital-owner',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

export async function installationToken(): Promise<string> {
  const appId = process.env.GH_APP_ID;
  const installation = process.env.GH_APP_INSTALLATION_ID;
  const key = privateKey();
  if (!appId || !installation || !key) throw new Error('GitHub App env is not set (GH_APP_ID, GH_APP_PRIVATE_KEY, GH_APP_INSTALLATION_ID)');
  const jwt = githubAppJwt(appId, key);
  const res = await gh(jwt, 'POST', `app/installations/${installation}/access_tokens`);
  const token = (res.json as { token?: string }).token;
  if (!res.status.toString().startsWith('2') || !token) throw new Error(`GitHub installation token HTTP ${res.status}`);
  return token;
}

export interface PullHead { headSha: string; verify: 'success' | 'failure' | 'pending' | 'missing' }

/** The PR's current head and the newest `verify` conclusion on it. */
export async function loadPullForApproval(pr: number): Promise<PullHead> {
  const token = await installationToken();
  const pull = await gh(token, 'GET', `repos/${REPO}/pulls/${pr}`);
  if (pull.status !== 200) throw new Error(`PR #${pr} HTTP ${pull.status}`);
  const headSha = (pull.json as { head?: { sha?: string } }).head?.sha;
  if (!headSha) throw new Error(`PR #${pr} has no head SHA`);
  const runs = await gh(token, 'GET', `repos/${REPO}/commits/${headSha}/check-runs?check_name=verify&per_page=50`);
  if (runs.status !== 200) throw new Error(`verify checks HTTP ${runs.status}`);
  const checkRuns = ((runs.json as { check_runs?: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; app?: { id?: number; slug?: string } | null }> }).check_runs ?? [])
    .filter((r) => r.app?.slug === 'github-actions' || r.app?.id === 15368);
  return { headSha, verify: newestVerify(checkRuns) };
}

export type OwnerCheckResult = { ok: true; checkId: number } | { ok: false; error: string };

/**
 * Check run `orbital/owner-approval` on `headSha`, plus the PR comment.
 * Approve: "Owner approval by Eric via Orbital for <sha>". Decline: the note, or a decline line.
 */
export async function recordOwnerDecision(input: { pr: number; headSha: string; decision: 'approve' | 'decline'; note?: string | null }): Promise<OwnerCheckResult> {
  let token: string;
  try { token = await installationToken(); } catch (e) { return { ok: false, error: (e as Error).message }; }
  const approved = input.decision === 'approve';
  const summary = approved
    ? `Owner approval by Eric via Orbital for ${input.headSha}`
    : (input.note?.trim() || `Owner declined ${input.headSha} via Orbital`);
  const check = await gh(token, 'POST', `repos/${REPO}/check-runs`, {
    name: OWNER_APPROVAL_CHECK,
    head_sha: input.headSha,
    status: 'completed',
    conclusion: approved ? 'success' : 'failure',
    completed_at: new Date().toISOString(),
    output: { title: approved ? 'Owner approved' : 'Owner declined', summary },
  });
  const checkId = (check.json as { id?: number }).id;
  if (check.status !== 201 || !checkId) return { ok: false, error: `check run HTTP ${check.status}` };
  // check_run does not fire when the head SHA already has GitHub Actions checks, and the
  // issue_comment trigger only accepts Codex. Dispatch the trusted workflow on main.
  // That endpoint answers 204 with an empty body. Requiring 201 makes a recorded decision a 502.
  const dispatched = await gh(token, 'POST', `repos/${REPO}/actions/workflows/merge-gate.yml/dispatches`, {
    ref: 'main',
    inputs: { pr: String(input.pr) },
  });
  // The comment is the human record. The check is the decision. A 403 here (the App can
  // write checks without being allowed to comment) must not turn the approval into a 502.
  try { await gh(token, 'POST', `repos/${REPO}/issues/${input.pr}/comments`, { body: summary }); } catch { /* recorded on the check */ }
  if (dispatched.status !== 204 && dispatched.status !== 200) {
    return { ok: false, error: `check run ${checkId} was created, but merge-gate dispatch returned HTTP ${dispatched.status}` };
  }
  return { ok: true, checkId };
}

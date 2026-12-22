/**
 * Post the `merge-gate` check for the PR in this GitHub event.
 * Deterministic. Skips the write when the newest merge-gate check on that SHA already says the same thing,
 * so the check_suite event caused by posting the check does not loop.
 *
 *   GH_APP_ID / GH_APP_SLUG     the GitHub App that posts `merge-gate` (and whose existing check is compared before a re-post)
 *   The Codex reviewer is pinned to chatgpt-codex-connector[bot]. A repo variable cannot change it.
 *   HIGH needs PASS verdicts from two model families (src/lib/release/merge-gate.ts); Eric's "merge N" stays in chat.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installationToken } from '../../src/lib/orbital/github-app';
import { readCodexThread } from '../../src/lib/release/codex-thread';
import { evaluateHardGates, type HardGateDeps } from '../../src/lib/release/hard-gates';
import { compareIsAncestor } from '../../src/lib/release/proof-gate';
import { noticePathsFromRegistry, type NoticeRegistry } from '../../src/lib/release/notice-gate';
import { evaluateAndPublish, type GateCheckRun, type GatePull } from '../../src/lib/release/merge-gate-publish';
import type { ChangedFile } from '../../src/lib/release/risk-tier';

/** Mirrors the issue_comment `if` in .github/workflows/merge-gate.yml: only these accounts' comments carry a verdict. */
const VERDICT_COMMENTERS = ['chatgpt-codex-connector[bot]', 'cursor[bot]', 'ecoffie'];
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

const encodePath = (path: string): string => path.split('/').map(encodeURIComponent).join('/');

/**
 * The PR's files at ONE sha, read through the API. The job runs main's code and never checks the PR out: a file of the PR is
 * data here, never something that runs. A 404 is `null` (the file is not there); any other failure throws so the hard gate
 * reports it instead of passing.
 */
function hardGateDeps(token: string, sha: string): HardGateDeps {
  const raw = async (path: string): Promise<Response> => fetch(`https://api.github.com/repos/${REPO}/contents/${encodePath(path)}?ref=${sha}`, {
    headers: { accept: 'application/vnd.github.raw+json', authorization: `Bearer ${token}`, 'user-agent': 'mindy-merge-gate' },
  });
  return {
    async readFile(path) {
      const res = await raw(path);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GitHub contents ${path}: HTTP ${res.status}`);
      return res.text();
    },
    async listDir(path) {
      const res = await fetch(`https://api.github.com/repos/${REPO}/contents/${encodePath(path)}?ref=${sha}`, {
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'mindy-merge-gate' },
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GitHub contents ${path}: HTTP ${res.status}`);
      const listing = (await res.json()) as unknown;
      if (!Array.isArray(listing)) throw new Error(`GitHub contents ${path}: not a directory`);
      return (listing as Array<{ name: string; type: string }>).filter((e) => e.type === 'file').map((e) => e.name);
    },
    async changedBetween(older, head) {
      const names: string[] = [];
      for (let page = 1; page <= 30; page++) {
        const res = await fetch(`https://api.github.com/repos/${REPO}/compare/${older}...${head}?per_page=100&page=${page}`, {
          headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'mindy-merge-gate' },
        });
        if (res.status === 404 || res.status === 422) return null;
        if (!res.ok) throw new Error(`GitHub compare ${older.slice(0, 9)}...${head.slice(0, 9)}: HTTP ${res.status}`);
        const cmp = (await res.json()) as { status?: string; files?: Array<{ filename: string }> };
        // Only an `older` that is an ancestor of the head has a meaningful diff: `behind` returns no files and `diverged`
        // only the merge-base diff, and either would read as "nothing else changed".
        if (!compareIsAncestor(cmp.status)) return null;
        const files = cmp.files ?? [];
        names.push(...files.map((f) => f.filename));
        if (files.length < 100) return names;
      }
      throw new Error(`GitHub compare ${older.slice(0, 9)}...${head.slice(0, 9)}: more than 3000 changed files`);
    },
  };
}

/** Main's checkout, not the PR's: the registry is the path authority for notice-verify (Principle 11). */
function noticePaths(): string[] {
  const registry = JSON.parse(readFileSync(join(process.cwd(), 'scripts/ma-skill-registry.json'), 'utf8')) as NoticeRegistry;
  return noticePathsFromRegistry(registry);
}

function eventTarget(eventName: string, event: Record<string, unknown>): { pr: number; sha: string } | null {
  if (eventName === 'workflow_dispatch') {
    const n = Number((event.inputs as { pr?: string } | undefined)?.pr);
    if (Number.isInteger(n) && n > 0) return { pr: n, sha: '' };
  }
  if (eventName === 'issue_comment') {
    const issue = event.issue as { number?: number; pull_request?: unknown } | undefined;
    const comment = event.comment as { user?: { login?: string } } | undefined;
    if (issue?.pull_request && issue.number && comment?.user?.login && VERDICT_COMMENTERS.includes(comment.user.login)) return { pr: issue.number, sha: '' };
  }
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
    const batch = await gh<Array<{ filename: string; status: string; patch?: string; additions?: number; previous_filename?: string }>>(token, 'GET', `repos/${REPO}/pulls/${pr}/files?per_page=100&page=${page}`);
    out.push(...batch.map((f) => ({ filename: f.filename, status: f.status, patch: f.patch, additions: f.additions, ...(f.previous_filename ? { previous_filename: f.previous_filename } : {}) })));
    if (batch.length < 100) break;
  }
  return out;
}

async function checkRunsOf(token: string, sha: string): Promise<GateCheckRun[]> {
  const out: GateCheckRun[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh<{ check_runs: typeof out }>(token, 'GET', `repos/${REPO}/commits/${sha}/check-runs?per_page=100&page=${page}`);
    out.push(...batch.check_runs);
    if (batch.check_runs.length < 100) break;
  }
  return out;
}

async function commitMessagesOf(token: string, pr: number): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await gh<Array<{ commit: { message: string } }>>(token, 'GET', `repos/${REPO}/pulls/${pr}/commits?per_page=100&page=${page}`);
    out.push(...batch.map((c) => c.commit.message));
    if (batch.length < 100) break;
  }
  return out;
}

function reviewsOf(token: string, pr: number) {
  return readCodexThread(token, REPO, pr);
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

  const appId = process.env.GH_APP_ID || null;
  const appSlug = process.env.GH_APP_SLUG || null;
  const outcome = await evaluateAndPublish(target.pr, {
    getPull: (pr) => gh<GatePull>(token, 'GET', `repos/${REPO}/pulls/${pr}`),
    files: (pr) => filesOf(token, pr),
    reviews: (pr) => reviewsOf(token, pr),
    commitMessages: (pr) => commitMessagesOf(token, pr),
    checkRuns: (sha) => checkRunsOf(token, sha),
    hardGates: async (pr, ctx) => {
      let paths: string[];
      try { paths = noticePaths(); }
      catch (e) { return [`Notice: the notice-verify path registry could not be read (${(e as Error).message}); unknown is never a pass`]; }
      return evaluateHardGates(
        { prNumber: pr, headSha: ctx.headSha, body: ctx.body, files: ctx.files, noticePaths: paths, noticeFixtureDir: 'src/lib/chat/eval/notice-verify-fixtures' },
        hardGateDeps(token, ctx.headSha),
      );
    },
    postCheck: async (body) => { await gh(token, 'POST', `repos/${REPO}/check-runs`, body); },
    appId,
    appSlug,
  });
  if (outcome.kind === 'not_open') { console.log(`#${target.pr} is not open; not posting merge-gate`); return 0; }
  if (outcome.kind === 'unchanged') {
    console.log(`merge-gate already ${outcome.conclusion} on ${outcome.headSha.slice(0, 9)}; not posting again`);
    return outcome.code;
  }
  console.log(`merge-gate ${outcome.conclusion} on ${outcome.headSha} (#${target.pr}): ${outcome.summary}`);
  return outcome.code;
}

main().then((code) => process.exit(code)).catch((e) => { console.error((e as Error).message); process.exit(1); });

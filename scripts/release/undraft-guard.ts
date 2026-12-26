/**
 * Undraft guard CLI (src/lib/release/undraft-guard.ts).
 *
 *   npx tsx scripts/release/undraft-guard.ts <pr>            the workflow: wait for running checks, return a PR with a
 *                                                            required check that is not green to draft, exit 1 when it did
 *   npx tsx scripts/release/undraft-guard.ts --check <pr>    read-only: exit 10 and print why when the head is not green (3: could not tell;
 *                                                            10, not 1, because npx and node use 1 for a missing module)
 *                                                            (the Cursor hook .cursor/hooks/guard-undraft.sh runs this
 *                                                            before `gh pr ready`)
 *
 * Reads the required checks from docs/ops/main-ruleset.json in the checkout it runs from (main, in the workflow).
 * Token: GH_TOKEN or GITHUB_TOKEN, else `gh auth token`. Needs pull-requests: write to convert and comment.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requiredChecksFromRuleset, runUndraftGuard, undraftDecision, type UndraftPull, type UndraftRun } from '../../src/lib/release/undraft-guard';

/** `--check` exit code for "may not leave draft". Not 1: `npx tsx` itself exits 1 when tsx or a module is missing, and the hook must tell the two apart. */
const STAYS_IN_DRAFT = 10;
const REPO = process.env.GITHUB_REPOSITORY || 'ecoffie/market-assassin';

function token(): string {
  const t = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (t) return t;
  return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
}

async function api<T>(tok: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path.startsWith('https://') ? path : `https://api.github.com/${path}`, {
    method,
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${tok}`, 'user-agent': 'mindy-undraft-guard', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function runsOf(tok: string, sha: string): Promise<UndraftRun[]> {
  const out: UndraftRun[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await api<{ check_runs: UndraftRun[] }>(tok, 'GET', `repos/${REPO}/commits/${sha}/check-runs?per_page=100&page=${page}`);
    out.push(...batch.check_runs);
    if (batch.check_runs.length < 100) break;
  }
  return out;
}

function requiredChecks() {
  return requiredChecksFromRuleset(JSON.parse(readFileSync(join(process.cwd(), 'docs/ops/main-ruleset.json'), 'utf8')));
}

async function main(argv: string[]): Promise<number> {
  const check = argv.includes('--check');
  const pr = Number(argv.filter((a) => !a.startsWith('--'))[0] ?? process.env.PR);
  if (!Number.isInteger(pr) || pr <= 0) { console.error('usage: undraft-guard.ts [--check] <pr number>'); return 2; }
  const tok = token();
  const getPull = () => api<UndraftPull>(tok, 'GET', `repos/${REPO}/pulls/${pr}`);

  if (check) {
    const pull = await getPull();
    if (!pull.draft) { console.log(`#${pr} is already ready for review`); return 0; }
    // A draft is checked as if it were ready: this is the answer to "may it leave draft now?".
    const asReady = undraftDecision({ isDraft: false, headSha: pull.head.sha, required: requiredChecks(), runs: await runsOf(tok, pull.head.sha) });
    if (asReady.action === 'none') { console.log(`#${pr}: every required check is green on ${pull.head.sha.slice(0, 9)}; it may leave draft`); return 0; }
    console.error(`#${pr} must stay in draft at ${pull.head.sha.slice(0, 9)}: ${asReady.reasons.join('; ')}`);
    return STAYS_IN_DRAFT;
  }

  const outcome = await runUndraftGuard({
    getPull,
    checkRuns: (sha) => runsOf(tok, sha),
    required: requiredChecks(),
    convertToDraft: async (nodeId) => {
      const res = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'user-agent': 'mindy-undraft-guard' },
        body: JSON.stringify({ query: 'mutation($id:ID!){convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{isDraft}}}', variables: { id: nodeId } }),
      });
      const json = (await res.json()) as { errors?: unknown[]; data?: { convertPullRequestToDraft?: { pullRequest?: { isDraft?: boolean } } } };
      if (!res.ok || json.errors?.length || json.data?.convertPullRequestToDraft?.pullRequest?.isDraft !== true) throw new Error(`could not convert #${pr} back to draft (HTTP ${res.status}): ${JSON.stringify(json.errors ?? json).slice(0, 300)}`);
    },
    comment: async (body) => { await api(tok, 'POST', `repos/${REPO}/issues/${pr}/comments`, { body }); },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    maxWaitMs: 15 * 60_000,
    pollMs: 30_000,
    log: (line) => console.log(`#${pr}: ${line}`),
  });
  return outcome === 'returned_to_draft' ? 1 : 0;
}

// --check: 10 means "stays in draft". The workflow: 1 means it was returned to draft; 3 is an operational failure, which the workflow also fails on.
main(process.argv.slice(2)).then((code) => process.exit(code)).catch((e) => { console.error((e as Error).message); process.exit(3); });

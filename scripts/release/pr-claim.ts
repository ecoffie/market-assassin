/**
 * Answer the unanswered `/claim`, `/release` and `/claim-status` comments on one PR (src/lib/release/pr-claim.ts).
 * Run only by .github/workflows/pr-claim.yml, one run at a time per PR. Comment bodies are untrusted input: they are
 * read from the GitHub API and parsed strictly, never interpolated into a shell.
 *
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER.
 */
import { CLAIM_BOT, answeredIds, decideClaim, parseClaimCommand, recordFromComment, renderReply, type ClaimRecord } from '../../src/lib/release/pr-claim';

/** Only people with write access may claim; on a public repo anyone else can comment. */
export const ALLOWED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
/** Builder bots that post as an app, not a collaborator (Cursor cloud agents). */
export const ALLOWED_BOTS = new Set(['cursor[bot]']);

export interface ClaimComment { id: number; login: string; userType: string | null; association: string; body: string }

export interface ClaimDeps {
  headSha(pr: number): Promise<{ sha: string; open: boolean }>;
  /** Every issue comment on the PR, oldest first. A failed or partial read must throw, never return fewer. */
  comments(pr: number): Promise<ClaimComment[]>;
  post(pr: number, body: string): Promise<void>;
  now(): Date;
}

const allowed = (c: ClaimComment) => ALLOWED_ASSOCIATIONS.has(c.association) || (ALLOWED_BOTS.has(c.login) && c.userType === 'Bot');

/**
 * Answer EVERY unanswered claim command on the PR, oldest first, not just the comment that triggered this run.
 * GitHub's concurrency group keeps one running and one pending run, and a newer pending run cancels the older pending
 * one, so a run can be dropped; the next run answers its comment. Runs are serialized, so each command is decided
 * against every record written before it, including the ones this run just wrote.
 */
export async function handlePendingClaims(pr: number, deps: ClaimDeps): Promise<string[]> {
  const all = await deps.comments(pr);
  const done = answeredIds(all);
  const pending = all.filter((c) => c.login !== CLAIM_BOT && allowed(c) && !done.has(c.id) && parseClaimCommand(c.body) !== null);
  if (!pending.length) return [];
  const head = await deps.headSha(pr);
  const records: ClaimRecord[] = all.map(recordFromComment).filter((r): r is ClaimRecord => r !== null);
  const outcomes: string[] = [];
  for (const c of pending) {
    const parsed = parseClaimCommand(c.body)!;
    if ('error' in parsed) {
      await deps.post(pr, renderReply(c.id, `${parsed.error}.`, null));
      outcomes.push('error');
      continue;
    }
    if (!head.open) {
      await deps.post(pr, renderReply(c.id, 'this pull request is not open, so it cannot be claimed.', null));
      outcomes.push('not open');
      continue;
    }
    const decision = decideClaim(records, parsed, pr, head.sha, deps.now());
    await deps.post(pr, renderReply(c.id, decision.message, decision.record));
    if (decision.record) records.push(decision.record);
    outcomes.push(decision.outcome);
  }
  return outcomes;
}

async function gh(token: string, path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`https://api.github.com/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'mindy-pr-claim', ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: HTTP ${res.status}`);
  return res.json();
}

async function main(): Promise<void> {
  const token = process.env.GITHUB_TOKEN ?? '';
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const pr = Number(process.env.PR_NUMBER);
  if (!token || !repo || !Number.isInteger(pr) || pr <= 0) throw new Error('GITHUB_TOKEN, GITHUB_REPOSITORY and PR_NUMBER are required');
  const deps: ClaimDeps = {
    async headSha(n) {
      const p = await gh(token, `repos/${repo}/pulls/${n}`) as { head: { sha: string }; state: string };
      return { sha: p.head.sha, open: p.state === 'open' };
    },
    async comments(n) {
      const out: ClaimComment[] = [];
      for (let page = 1; ; page++) {
        const batch = await gh(token, `repos/${repo}/issues/${n}/comments?per_page=100&page=${page}`) as Array<{ id: number; user: { login: string; type: string } | null; author_association: string; body: string | null }>;
        for (const c of batch) if (c.user) out.push({ id: c.id, login: c.user.login, userType: c.user.type, association: c.author_association, body: c.body ?? '' });
        if (batch.length < 100) return out;
        if (page >= 50) throw new Error('more than 5,000 comments: refusing to decide on a partial read');
      }
    },
    async post(n, b) {
      await gh(token, `repos/${repo}/issues/${n}/comments`, { method: 'POST', body: JSON.stringify({ body: b }), headers: { 'content-type': 'application/json' } });
    },
    now: () => new Date(),
  };
  console.log((await handlePendingClaims(pr, deps)).join(', ') || 'nothing to answer');
}

if (process.argv[1] && /pr-claim\.ts$/.test(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

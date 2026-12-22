/**
 * Handle one `/claim`, `/release` or `/claim-status` comment (src/lib/release/pr-claim.ts). Run only by
 * .github/workflows/pr-claim.yml, one comment at a time per PR. The comment body is untrusted input: it arrives through
 * an environment variable and is parsed strictly, never interpolated into a shell.
 *
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER, COMMENT_BODY, COMMENT_AUTHOR_ASSOCIATION, COMMENT_AUTHOR.
 */
import { decideClaim, parseClaimCommand, recordFromComment, renderRecord, type ClaimRecord } from '../../src/lib/release/pr-claim';

/** Only people with write access may claim; on a public repo anyone else can comment. */
export const ALLOWED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
/** Builder bots that post as an app, not a collaborator (Cursor cloud agents). */
export const ALLOWED_BOTS = new Set(['cursor[bot]']);

export interface ClaimDeps {
  headSha(pr: number): Promise<{ sha: string; open: boolean }>;
  /** Every issue comment on the PR, oldest first. A failed or partial read must throw, never return fewer. */
  comments(pr: number): Promise<Array<{ login: string; userType: string | null; body: string }>>;
  post(pr: number, body: string): Promise<void>;
  now(): Date;
}

export async function handleClaimComment(pr: number, body: string, association: string, author: string, deps: ClaimDeps): Promise<string> {
  const parsed = parseClaimCommand(body);
  if (parsed === null) return 'not a claim command';
  if (!ALLOWED_ASSOCIATIONS.has(association) && !ALLOWED_BOTS.has(author)) return `ignored: author ${author} (${association})`;
  if ('error' in parsed) {
    await deps.post(pr, `PR claim: ${parsed.error}.`);
    return parsed.error;
  }
  const head = await deps.headSha(pr);
  if (!head.open) {
    await deps.post(pr, 'PR claim: this pull request is not open, so it cannot be claimed.');
    return 'not open';
  }
  const records: ClaimRecord[] = (await deps.comments(pr)).map(recordFromComment).filter((r): r is ClaimRecord => r !== null);
  const decision = decideClaim(records, parsed, pr, head.sha, deps.now());
  await deps.post(pr, `PR claim: ${decision.message}${decision.record ? `\n\n${renderRecord(decision.record)}` : ''}`);
  return decision.outcome;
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
      const out: Array<{ login: string; userType: string | null; body: string }> = [];
      for (let page = 1; ; page++) {
        const batch = await gh(token, `repos/${repo}/issues/${n}/comments?per_page=100&page=${page}`) as Array<{ user: { login: string; type: string } | null; body: string | null }>;
        for (const c of batch) if (c.user) out.push({ login: c.user.login, userType: c.user.type, body: c.body ?? '' });
        if (batch.length < 100) return out;
        if (page >= 50) throw new Error('more than 5,000 comments: refusing to decide on a partial read');
      }
    },
    async post(n, b) {
      await gh(token, `repos/${repo}/issues/${n}/comments`, { method: 'POST', body: JSON.stringify({ body: b }), headers: { 'content-type': 'application/json' } });
    },
    now: () => new Date(),
  };
  console.log(await handleClaimComment(pr, process.env.COMMENT_BODY ?? '', process.env.COMMENT_AUTHOR_ASSOCIATION ?? '', process.env.COMMENT_AUTHOR ?? '', deps));
}

if (process.argv[1] && /pr-claim\.ts$/.test(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

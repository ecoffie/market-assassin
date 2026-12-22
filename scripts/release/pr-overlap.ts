/**
 * Competing-PR check for one PR (src/lib/release/pr-overlap.ts). Run only by .github/workflows/pr-overlap.yml.
 * Exits 1 when an open PR opened earlier touches any of the same files; it then comments with that PR's number and,
 * if this PR is not a draft, converts it back to one, so the second PR cannot be marked ready.
 * Every list is read in full or the run throws: a partial read could miss the earlier PR and pass.
 *
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER.
 */
import { OVERLAP_MARKER, findOverlaps, renderOverlapComment, type Overlap, type PrFiles } from '../../src/lib/release/pr-overlap';

/** Only this check's own comment is edited; a pasted marker in someone else's comment is ignored. */
export const OVERLAP_BOT = 'github-actions[bot]';

export interface PrSummary { number: number; createdAt: string; draft: boolean; title: string; nodeId: string; open: boolean }

export interface OverlapDeps {
  pr(n: number): Promise<PrSummary>;
  /** Every path in the PR's diff, renames under both paths. Throws rather than return a partial list. */
  files(n: number): Promise<string[]>;
  /** Every open PR in the repository. Throws rather than return a partial list. */
  openPrs(): Promise<PrSummary[]>;
  /** This check's existing comment on the PR, if any. */
  findComment(n: number): Promise<{ id: number } | null>;
  postComment(n: number, body: string): Promise<void>;
  editComment(id: number, body: string): Promise<void>;
  convertToDraft(nodeId: string): Promise<void>;
}

export interface OverlapResult { overlaps: Overlap[]; convertedToDraft: boolean; skipped?: string }

export async function checkOverlap(prNumber: number, deps: OverlapDeps): Promise<OverlapResult> {
  const self = await deps.pr(prNumber);
  if (!self.open) return { overlaps: [], convertedToDraft: false, skipped: 'not open' };
  const selfFiles: PrFiles = { ...self, files: await deps.files(prNumber) };
  const earlier = (await deps.openPrs()).filter((o) => o.number !== prNumber && Date.parse(o.createdAt) <= Date.parse(self.createdAt));
  const others: PrFiles[] = [];
  for (const o of earlier) others.push({ ...o, files: await deps.files(o.number) });
  const overlaps = findOverlaps(selfFiles, others);

  let convertedToDraft = false;
  if (overlaps.length && !self.draft) {
    await deps.convertToDraft(self.nodeId);
    convertedToDraft = true;
  }
  const existing = await deps.findComment(prNumber);
  // A clean PR that was never flagged gets no comment; a flagged one is told when it clears.
  if (overlaps.length || existing) {
    const body = renderOverlapComment(prNumber, overlaps, convertedToDraft);
    if (existing) await deps.editComment(existing.id, body);
    else await deps.postComment(prNumber, body);
  }
  return { overlaps, convertedToDraft };
}

async function gh(token: string, path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`https://api.github.com/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'mindy-pr-overlap', 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: HTTP ${res.status}`);
  return res.json();
}

type RawPr = { number: number; created_at: string; draft: boolean; title: string; node_id: string; state: string };
const summary = (p: RawPr): PrSummary => ({ number: p.number, createdAt: p.created_at, draft: p.draft, title: p.title, nodeId: p.node_id, open: p.state === 'open' });

export function githubDeps(token: string, repo: string): OverlapDeps {
  return {
    async pr(n) {
      return summary(await gh(token, `repos/${repo}/pulls/${n}`) as RawPr);
    },
    async files(n) {
      const out: string[] = [];
      // GitHub lists at most 3,000 files per PR (30 pages). A full 30th page may be truncated, so refuse it.
      for (let page = 1; page <= 30; page++) {
        const batch = await gh(token, `repos/${repo}/pulls/${n}/files?per_page=100&page=${page}`) as Array<{ filename: string; previous_filename?: string }>;
        for (const f of batch) {
          out.push(f.filename);
          if (f.previous_filename) out.push(f.previous_filename);
        }
        if (batch.length < 100) return out;
      }
      throw new Error(`#${n} lists 3,000 files, GitHub's cap: refusing to decide on a possibly partial list`);
    },
    async openPrs() {
      const out: PrSummary[] = [];
      for (let page = 1; ; page++) {
        const batch = await gh(token, `repos/${repo}/pulls?state=open&per_page=100&page=${page}`) as RawPr[];
        out.push(...batch.map(summary));
        if (batch.length < 100) return out;
        if (page >= 50) throw new Error('more than 5,000 open PRs: refusing to decide on a partial read');
      }
    },
    async findComment(n) {
      for (let page = 1; ; page++) {
        const batch = await gh(token, `repos/${repo}/issues/${n}/comments?per_page=100&page=${page}`) as Array<{ id: number; user: { login: string } | null; body: string | null }>;
        const mine = batch.find((c) => c.user?.login === OVERLAP_BOT && (c.body ?? '').startsWith(OVERLAP_MARKER));
        if (mine) return { id: mine.id };
        if (batch.length < 100) return null;
        if (page >= 50) throw new Error('more than 5,000 comments: refusing to decide on a partial read');
      }
    },
    async postComment(n, body) {
      await gh(token, `repos/${repo}/issues/${n}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
    },
    async editComment(id, body) {
      await gh(token, `repos/${repo}/issues/comments/${id}`, { method: 'PATCH', body: JSON.stringify({ body }) });
    },
    async convertToDraft(nodeId) {
      const res = await gh(token, 'graphql', {
        method: 'POST',
        body: JSON.stringify({
          query: 'mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }',
          variables: { id: nodeId },
        }),
      }) as { errors?: Array<{ message: string }>; data?: { convertPullRequestToDraft?: { pullRequest?: { isDraft?: boolean } } } };
      if (res.errors?.length || res.data?.convertPullRequestToDraft?.pullRequest?.isDraft !== true) {
        throw new Error(`convertPullRequestToDraft failed: ${res.errors?.map((e) => e.message).join('; ') ?? 'not a draft afterwards'}`);
      }
    },
  };
}

async function main(): Promise<void> {
  const token = process.env.GITHUB_TOKEN ?? '';
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const pr = Number(process.env.PR_NUMBER);
  if (!token || !repo || !Number.isInteger(pr) || pr <= 0) throw new Error('GITHUB_TOKEN, GITHUB_REPOSITORY and PR_NUMBER are required');
  const result = await checkOverlap(pr, githubDeps(token, repo));
  if (result.skipped) {
    console.log(`#${pr}: ${result.skipped}`);
    return;
  }
  if (!result.overlaps.length) {
    console.log(`#${pr}: no open PR opened earlier touches the same files`);
    return;
  }
  for (const o of result.overlaps) console.error(`#${pr} overlaps #${o.number}: ${o.shared.join(', ')}`);
  if (result.convertedToDraft) console.error(`#${pr} was converted back to a draft`);
  process.exit(1);
}

if (process.argv[1] && /pr-overlap\.ts$/.test(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

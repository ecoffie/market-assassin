/**
 * Deterministic open-PR triage. Writes a markdown report to stdout. No model calls.
 *   npx tsx scripts/release/triage-open-prs.ts
 *
 * Conflicting uses each PR's own mergeable field (the list endpoint omits it).
 * Superseded means every changed file's blob already matches main, or a removal is already gone,
 * or a rename's new path matches and the old path is gone, or a Fixes/Closes/Resolves issue is closed.
 * Blob identity comes from one recursive tree of main. An unreadable tree is unknown, not "not on main".
 */
import { classifyOpenPr, filesAlreadyOnMain, issueRefs, mergeableFromDetail, orderTriage, referencedIssueState, type MainBlob, type TriageClass, type TriageInput } from '../../src/lib/release/triage';
import { REPO, gh } from './lib/production';

interface Listed { number: number; title: string; draft: boolean; updated_at: string; body: string | null; head: { sha: string } }
interface Detail { mergeable: boolean | null }
interface Commit { commit: { committer: { date: string } | null } }
interface PrFile { filename: string; sha: string; status: string; previous_filename?: string }
interface GitTree { truncated?: boolean; tree?: Array<{ path: string; sha: string; type: string }> }
interface Issue { state: string; pull_request?: unknown }

const LABEL: Record<TriageClass, string> = {
  conflicting: 'Conflicting with main',
  stale: 'Head unchanged for more than 30 days',
  superseded: 'Superseded',
  draft: 'Draft',
  customer: 'Customer-facing, touched in the last 14 days (priority)',
};
const POOL = 4;

async function mapPool<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += POOL) out.push(...await Promise.all(items.slice(i, i + POOL).map(fn)));
  return out;
}

async function allFiles(n: number): Promise<PrFile[]> {
  const out: PrFile[] = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await gh<PrFile[]>(`repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

/** One recursive tree of main. null means the read failed or was truncated: every lookup is unknown. */
async function mainBlobs(): Promise<Map<string, string> | null> {
  try {
    const tree = await gh<GitTree>(`repos/${REPO}/git/trees/main?recursive=1`);
    if (tree.truncated || !tree.tree) {
      console.error('main tree is truncated or unreadable; file identity is unknown, not absent');
      return null;
    }
    const map = new Map<string, string>();
    for (const entry of tree.tree) if (entry.type === 'blob') map.set(entry.path, entry.sha);
    return map;
  } catch (e) {
    console.error(`main tree unreadable (${(e as Error).message}); file identity is unknown, not absent`);
    return null;
  }
}

function presence(tree: Map<string, string> | null, path: string): MainBlob {
  if (!tree) return 'unknown';
  return tree.has(path) ? tree.get(path)! : null;
}

async function one(listed: Listed, tree: Map<string, string> | null): Promise<TriageInput> {
  const [detail, commit, files] = await Promise.all([
    gh<Detail>(`repos/${REPO}/pulls/${listed.number}`),
    gh<Commit>(`repos/${REPO}/commits/${listed.head.sha}`),
    allFiles(listed.number),
  ]);
  const compared = files.map((f) => ({
    status: f.status,
    headSha: f.sha,
    mainSha: presence(tree, f.filename),
    previousSha: f.status === 'renamed' ? (f.previous_filename ? presence(tree, f.previous_filename) : 'unknown' as const) : undefined,
  }));
  const refs = issueRefs(listed.body);
  const looked = await mapPool(refs, async (n) => {
    try {
      const state = referencedIssueState(await gh<Issue>(`repos/${REPO}/issues/${n}`));
      return state === null ? null : { number: n, state };
    } catch { return { number: n, state: 'open' as const }; }   // unreadable counts as open: never superseded by a failed read
  });
  const issues = looked.filter((x): x is { number: number; state: 'open' | 'closed' } => x !== null);
  return {
    number: listed.number, title: listed.title, draft: listed.draft,
    headDate: commit.commit.committer?.date ?? listed.updated_at,
    updatedAt: listed.updated_at,
    mergeable: mergeableFromDetail(detail),
    files: files.map((f) => f.filename),
    identicalOnMain: filesAlreadyOnMain(compared),
    referencedIssues: issues,
  };
}

async function main(): Promise<number> {
  const pulls: Listed[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh<Listed[]>(`repos/${REPO}/pulls?state=open&per_page=50&page=${page}`);
    pulls.push(...batch);
    if (batch.length < 50) break;
  }
  const tree = await mainBlobs();
  const rows = orderTriage((await mapPool(pulls, (p) => one(p, tree))).map((p) => classifyOpenPr(p, Date.now())).filter((r) => r.classes.length));
  const lines = [`# Open PR triage`, ``, `Generated ${new Date().toISOString()}. ${rows.length} of ${pulls.length} open PRs matched a class.`, ``];
  for (const key of ['customer', 'conflicting', 'stale', 'superseded', 'draft'] as TriageClass[]) {
    const group = rows.filter((r) => r.classes.includes(key));
    lines.push(`## ${LABEL[key]} (${group.length})`, ``);
    if (!group.length) lines.push('None.', ``);
    else for (const r of group) lines.push(`- #${r.number} ${r.title} (${r.classes.join(', ')})`);
    lines.push('');
  }
  console.log(lines.join('\n'));
  return 0;
}

main().then((code) => process.exit(code), (e) => { console.error((e as Error).message); process.exit(1); });

/**
 * Deterministic open-PR triage. Writes a markdown report to stdout. No model calls.
 *   npx tsx scripts/release/triage-open-prs.ts
 */
import { classifyOpenPr, issueRefs, orderTriage, type TriageClass, type TriageInput } from '../../src/lib/release/triage';
import { REPO, gh } from './lib/production';

interface Pull {
  number: number; title: string; draft: boolean; updated_at: string; body: string | null;
  mergeable: boolean | null; head: { sha: string };
}
interface Commit { commit: { committer: { date: string } | null } }
interface Compare { files?: Array<{ filename: string }> }
interface Issue { state: string }

const LABEL: Record<TriageClass, string> = {
  conflicting: 'Conflicting with main',
  stale: 'Head unchanged for more than 30 days',
  superseded: 'Superseded',
  draft: 'Draft',
  customer: 'Customer-facing, touched in the last 14 days (priority)',
};

async function one(p: Pull): Promise<TriageInput> {
  const [commit, compare, files] = await Promise.all([
    gh<Commit>(`repos/${REPO}/commits/${p.head.sha}`),
    gh<Compare>(`repos/${REPO}/compare/main...${p.head.sha}`),
    gh<Array<{ filename: string }>>(`repos/${REPO}/pulls/${p.number}/files?per_page=100`),
  ]);
  const refs = issueRefs(p.body);
  const issues = await Promise.all(refs.map(async (n) => {
    try {
      const issue = await gh<Issue>(`repos/${REPO}/issues/${n}`);
      return { number: n, state: issue.state === 'closed' ? 'closed' as const : 'open' as const };
    } catch { return { number: n, state: 'open' as const }; }
  }));
  return {
    number: p.number, title: p.title, draft: p.draft,
    headDate: commit.commit.committer?.date ?? p.updated_at,
    updatedAt: p.updated_at,
    mergeable: p.mergeable,
    files: files.map((f) => f.filename),
    identicalOnMain: (compare.files ?? []).length === 0,
    referencedIssues: issues,
  };
}

async function main(): Promise<number> {
  const pulls: Pull[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh<Pull[]>(`repos/${REPO}/pulls?state=open&per_page=50&page=${page}`);
    pulls.push(...batch);
    if (batch.length < 50) break;
  }
  const rows = orderTriage((await Promise.all(pulls.map(one))).map((p) => classifyOpenPr(p, Date.now())).filter((r) => r.classes.length));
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

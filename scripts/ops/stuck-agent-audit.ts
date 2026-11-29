/**
 * Hourly stuck-agent audit: REPORT ONLY (logic: src/lib/ops/stuck-agents.ts; practice: docs/agents/pstack-practices.md,
 * adapted from pstack, MIT © 2026 Lauren Tan). Reads open PRs, their head commit time, mergeability and the `verify`
 * check run; classifies each by side effects; prints the report. Never comments, labels, pushes or merges.
 *
 *   npx tsx scripts/ops/stuck-agent-audit.ts [--json out.json]
 * Exit 0 always on a successful read (stuck PRs are a report, not a failure); 2 if GitHub could not be read.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { STUCK, auditReport, classifyPr, type OpenPr } from '../../src/lib/ops/stuck-agents';

const REPO = 'ecoffie/market-assassin';
const gh = <T>(path: string): T => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })) as T;

function main(): number {
  const prs: OpenPr[] = [];
  for (let page = 1; page <= 10; page++) {
    const list = gh<Array<{ number: number; title: string; draft: boolean; updated_at: string; head: { sha: string }; labels: Array<{ name: string }> }>>(`repos/${REPO}/pulls?state=open&per_page=100&page=${page}`);
    for (const p of list) {
      // > 14 days without any PR activity: parked. Count it without three more API calls.
      if (Date.now() - Date.parse(p.updated_at) > STUCK.parkedDays * 86_400_000) {
        prs.push({ number: p.number, title: p.title, draft: p.draft, headSha: p.head.sha, headPushedAt: p.updated_at, mergeable: null, verify: 'missing', verifyAt: null, labels: p.labels.map((l) => l.name) });
        continue;
      }
      const commit = gh<{ commit: { committer: { date: string } } }>(`repos/${REPO}/commits/${p.head.sha}`);
      const detail = gh<{ mergeable: boolean | null }>(`repos/${REPO}/pulls/${p.number}`);
      const runs = gh<{ check_runs: Array<{ name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null }> }>(`repos/${REPO}/commits/${p.head.sha}/check-runs?check_name=verify&per_page=20`).check_runs.filter((c) => c.name === 'verify');
      const ok = runs.find((c) => c.conclusion === 'success');
      const pending = runs.find((c) => c.status !== 'completed');
      const bad = runs.find((c) => ['failure', 'cancelled', 'timed_out'].includes(c.conclusion ?? ''));
      prs.push({
        number: p.number, title: p.title, draft: p.draft, headSha: p.head.sha, headPushedAt: commit.commit.committer.date, mergeable: detail.mergeable,
        verify: ok ? 'success' : pending ? 'pending' : bad ? 'failure' : 'missing',
        verifyAt: ok?.completed_at ?? pending?.started_at ?? bad?.completed_at ?? null,
        labels: p.labels.map((l) => l.name),
      });
    }
    if (list.length < 100) break;
  }
  const rows = prs.map((p) => classifyPr(p, Date.now()));
  console.log(auditReport(rows));
  const argv = process.argv.slice(2);
  if (argv.includes('--json')) writeFileSync(argv[argv.indexOf('--json') + 1]!, JSON.stringify({ at: new Date().toISOString(), rows }, null, 2));
  return 0;
}

try { process.exit(main()); } catch (e) { console.error(`✗ ${(e as Error).message.split('\n')[0]}`); process.exit(2); }

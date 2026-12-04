/**
 * Our process numbers from main's history (docs/benchmarks/process-benchmarks.md; logic in
 * src/lib/ops/process-benchmarks.ts). READ-ONLY: local `git log --first-parent origin/main` plus GitHub REST reads.
 *
 *   npx tsx scripts/ops/process-benchmarks.ts [--days 90] [--json out.json]
 *
 * A PR landing is a first-parent GitHub merge commit or a squash commit ending "(#N)". A shallow clone is deepened to
 * the window first. Reports merged PRs per day/week/month, production reverts (strict: first-parent subject starts "Revert"; broad: also
 * revert branches / Revert PR titles), fix-forwards within 7 days (a labelled best-effort heuristic), and PR
 * open→merged time (median, p90).
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fixForwards, leadTime, weekly, windowStats, type FirstParentCommit, type PrTimes } from '../../src/lib/ops/process-benchmarks';

const REPO = 'ecoffie/market-assassin';

function firstParent(sinceDays: number): FirstParentCommit[] {
  // A shallow clone silently truncates history: deepen to the window first, or the counts are fiction.
  const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString().slice(0, 10);
  const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).trim() === 'true';
  execFileSync('git', ['fetch', '-q', ...(shallow ? [`--shallow-since=${since}`] : []), 'origin', 'main'], { stdio: 'ignore' });
  const out = execFileSync('git', ['log', 'origin/main', '--first-parent', `--since=${sinceDays} days ago`, '--format=%H%x1f%cI%x1f%s%x1f%b%x1e'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return out.split('\x1e').map((r) => r.replace(/^\n/, '')).filter((r) => r.trim()).map((r) => {
    const [sha, date, subject, body] = r.split('\x1f');
    return { sha: sha!, date: date!, subject: subject ?? '', body: body ?? '' };
  });
}

function mergedPrs(sinceDays: number): PrTimes[] {
  const since = Date.now() - sinceDays * 86_400_000;
  const out: PrTimes[] = [];
  for (let page = 1; page <= 50; page++) {
    const list = JSON.parse(execFileSync('gh', ['api', `repos/${REPO}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) as Array<{ number: number; created_at: string; merged_at: string | null; updated_at: string }>;
    for (const p of list) if (p.merged_at && Date.parse(p.merged_at) >= since) out.push({ number: p.number, created_at: p.created_at, merged_at: p.merged_at });
    if (list.length < 100 || Date.parse(list[list.length - 1]!.updated_at) < since) break;
  }
  return out;
}

function main(): number {
  const argv = process.argv.slice(2);
  const days = argv.includes('--days') ? Number(argv[argv.indexOf('--days') + 1]) : 90;
  const now = Date.now();
  const commits = firstParent(days + 7);
  const windows = [1, 7, 30, days].map((d) => windowStats(commits, now, d));
  const weeks = weekly(commits, now, 8);
  const fixes = fixForwards(commits, now, 30);
  let lead: Record<string, ReturnType<typeof leadTime>> | { error: string };
  try { const prs = mergedPrs(30); lead = { '7d': leadTime(prs, now, 7), '30d': leadTime(prs, now, 30) }; } catch (e) { lead = { error: (e as Error).message.split('\n')[0]! }; }

  const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(2)}%`);
  console.log(`Process benchmarks from origin/main first-parent history (as of ${new Date(now).toISOString().slice(0, 16)}Z)\n`);
  console.log('window  merged PRs  per day  reverts (strict / broad)  revert rate');
  for (const w of windows) console.log(`${String(w.days).padStart(4)}d   ${String(w.merged_prs).padStart(9)}  ${String(w.per_day).padStart(7)}  ${String(w.reverts_strict).padStart(10)} / ${String(w.reverts).padEnd(12)}  ${pct(w.revert_rate)}`);
  console.log('\nweek of     merged  reverts');
  for (const w of weeks) console.log(`${w.week_of}  ${String(w.merged_prs).padStart(6)}  ${String(w.reverts).padStart(7)}`);
  console.log(`\nFix-forwards within 7 days, last 30 days (HEURISTIC: a fix/follow-up title naming a PR merged in the previous 7 days): ${fixes.length}`);
  for (const f of fixes.slice(0, 10)) console.log(`  #${f.fix_pr} fixes #${f.fixes_pr} (${f.hours_after} h later)`);
  if ('error' in lead) console.log(`\nPR open→merged: unavailable (${lead.error})`);
  else for (const [k, v] of Object.entries(lead)) console.log(`\nPR open→merged (${k}): n=${v.n}, median ${v.median_h ?? 'n/a'} h, p90 ${v.p90_h ?? 'n/a'} h`);

  if (argv.includes('--json')) writeFileSync(argv[argv.indexOf('--json') + 1]!, JSON.stringify({ at: new Date(now).toISOString(), windows, weeks, fix_forwards: fixes, lead_time: lead }, null, 2));
  return 0;
}

try { process.exit(main()); } catch (e) { console.error(`✗ ${(e as Error).message.split('\n')[0]}`); process.exit(2); }

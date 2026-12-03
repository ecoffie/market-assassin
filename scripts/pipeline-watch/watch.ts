/**
 * Pipeline watcher. Run on the owner's Mac by a scheduler (launchd or cron). Rules live in
 * src/lib/pipeline-watch/rules.ts (unit-tested); this file wires gh to them. No model is called, ever.
 *
 *   npx tsx scripts/pipeline-watch/watch.ts --dry     # print findings; post and write nothing
 *   npx tsx scripts/pipeline-watch/watch.ts           # nudge Max on stale PRs and refresh the "Pipeline watch" issue
 *
 * It runs as the signed-in `gh` user (the shared `ecoffie` identity), on purpose: Max's PR listeners ignore bot
 * comments, so a nudge posted by a GitHub Action would never wake him. Nothing stale means a handful of read calls
 * and no writes. Nudges are capped per run, per PR, and per (rule, PR, head).
 *
 * Exit codes: 0 ok · 1 a call failed · 2 setup problem.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  NO_WATCH_LABEL, SUMMARY_TITLE, THRESHOLDS, evaluate, formatNudge, formatSummary, laneOf, recentlyNudged, recordNudge, shouldNudge,
  type Finding, type NudgeState, type WatchComment, type WatchPr,
} from '../../src/lib/pipeline-watch/rules';

const REPO = process.env.PIPELINE_WATCH_REPO || 'ecoffie/market-assassin';
const STATE_DIR = join(homedir(), '.cache', 'pipeline-watch');
const STATE_FILE = join(STATE_DIR, 'nudges.json');
const LOCK_DIR = join(STATE_DIR, 'lock');
const SUMMARY_LABEL = 'pipeline-watch';
const DRY = process.argv.includes('--dry');

function log(msg: string): void { console.log(`[pipeline-watch ${new Date().toISOString()}] ${msg}`); }

function gh(args: string[], input?: string): string {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${String(err.stderr || err.message).split('\n')[0]}`);
  }
}

function getAll<T>(path: string, maxPages = 5): T[] {
  const out: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const chunk = JSON.parse(gh(['api', '-X', 'GET', path, '-f', 'per_page=100', '-f', `page=${page}`])) as T[];
    out.push(...chunk);
    if (chunk.length < 100) break;
  }
  return out;
}

function acquireLock(): boolean {
  mkdirSync(STATE_DIR, { recursive: true });
  try { mkdirSync(LOCK_DIR); } catch {
    const pidFile = join(LOCK_DIR, 'pid');
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : NaN;
    let alive = false;
    if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); alive = true; } catch { alive = false; } }
    if (alive) return false;
    rmSync(LOCK_DIR, { recursive: true, force: true });
    mkdirSync(LOCK_DIR);
  }
  writeFileSync(join(LOCK_DIR, 'pid'), String(process.pid));
  return true;
}

function readState(): NudgeState {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as NudgeState; } catch { return {}; }
}

interface RawPr { number: number; title: string; draft: boolean; head: { sha: string }; labels: Array<{ name: string }>; updated_at: string }
interface RawComment { id: number; created_at: string; updated_at?: string; user?: { login: string } | null; body: string | null }
interface RawIssue { number: number; title: string; body: string | null; updated_at: string; pull_request?: unknown }

function loadCandidates(now: Date): WatchPr[] {
  const cutoff = now.getTime() - THRESHOLDS.recentDays * 24 * 3_600_000;
  const prs = getAll<RawPr>(`repos/${REPO}/pulls?state=open`)
    .filter((p) => !p.draft && new Date(p.updated_at).getTime() >= cutoff && !p.labels.some((l) => l.name === NO_WATCH_LABEL));
  return prs.map((p) => {
    const comments = getAll<RawComment>(`repos/${REPO}/issues/${p.number}/comments`, 3).map((c): WatchComment => ({ id: c.id, createdAt: c.created_at, updatedAt: c.updated_at, author: c.user?.login, body: c.body ?? '' }));
    return { number: p.number, title: p.title, draft: p.draft, headSha: p.head.sha, labels: p.labels.map((l) => l.name), updatedAt: p.updated_at, comments };
  });
}

function stuckQueueJobs(now: Date): number[] {
  const issues = getAll<RawIssue>(`repos/${REPO}/issues?state=open&labels=codex-local-running`, 1);
  return issues.filter((i) => !i.pull_request && (now.getTime() - new Date(i.updated_at).getTime()) / 60_000 > 30).map((i) => i.number);
}

function refreshSummary(body: string): void {
  const hash = createHash('sha256').update(body.split('\n').slice(1).join('\n')).digest('hex').slice(0, 12);
  const full = `${body}\n\n<!-- watch-hash:${hash} -->`;
  try { gh(['api', `repos/${REPO}/labels`, '-f', `name=${SUMMARY_LABEL}`, '-f', 'color=ededed', '-f', 'description=Pipeline watcher summary']); } catch { /* exists */ }
  const open = getAll<RawIssue>(`repos/${REPO}/issues?state=open&labels=${SUMMARY_LABEL}`, 1).filter((i) => !i.pull_request && i.title === SUMMARY_TITLE);
  if (open.length === 0) {
    gh(['api', `repos/${REPO}/issues`, '-f', `title=${SUMMARY_TITLE}`, '-f', `labels[]=${SUMMARY_LABEL}`, '-F', 'body=@-'], full);
    log('created the rolling "Pipeline watch" issue');
    return;
  }
  const issue = open[0];
  if ((issue.body ?? '').includes(`watch-hash:${hash}`)) { log('summary unchanged; no write'); return; }
  gh(['api', '-X', 'PATCH', `repos/${REPO}/issues/${issue.number}`, '-F', 'body=@-'], full);
  log(`updated issue #${issue.number}`);
}

function main(): void {
  const now = new Date();
  if (!DRY && !acquireLock()) { log('another run is in progress; exiting'); return; }
  try {
    const prs = loadCandidates(now);
    const findings: Finding[] = prs.flatMap((p) => evaluate(p, now));
    const stuck = stuckQueueJobs(now);
    log(`${prs.length} PR(s) in view, ${findings.length} finding(s), ${stuck.length} stuck queue job(s)`);
    for (const f of findings) log(`  #${f.pr} ${f.rule} (${f.who}, ${Math.floor(f.ageHours)}h)${f.lane ? ` [${f.lane}]` : ''}`);
    if (DRY) { console.log('\n' + formatSummary(findings, now, stuck)); return; }

    let state = readState();
    let posted = 0;
    const byPr = new Map<number, Finding[]>();
    for (const f of findings) byPr.set(f.pr, [...(byPr.get(f.pr) ?? []), f]);
    for (const [n, fs] of byPr) {
      if (posted >= THRESHOLDS.maxNudgesPerRun) { log('nudge cap for this run reached'); break; }
      const pr = prs.find((p) => p.number === n)!;
      const due = fs.filter((f) => shouldNudge(f, state, now) && !recentlyNudged(pr, f, now));
      if (due.length === 0) continue;
      gh(['api', `repos/${REPO}/issues/${n}/comments`, '-F', 'body=@-'], formatNudge(due));
      for (const f of due) state = recordNudge(f, state, now);
      writeFileSync(STATE_FILE, JSON.stringify(state));
      posted++;
      log(`nudged Max on #${n} (${due.map((f) => f.rule).join(', ')}; lane ${laneOf(pr.labels) ?? 'none'})`);
    }
    refreshSummary(formatSummary(findings, now, stuck));
  } catch (e) {
    console.error(`[pipeline-watch] ${(e as Error).message}`);
    process.exitCode = 1;
  } finally {
    if (!DRY) rmSync(LOCK_DIR, { recursive: true, force: true });
  }
}

main();

/**
 * Codex Local pull queue. Run on the owner's Mac by a scheduler (launchd or cron). Rules live in
 * src/lib/codex-local/pull-queue.ts (unit-tested); this file wires gh, git and the Codex CLI to them.
 *
 *   npx tsx scripts/codex-local/pull-queue.ts --dry                 # show what would happen; writes nothing
 *   npx tsx scripts/codex-local/pull-queue.ts                       # run at most ONE job, then exit
 *   options: --repo-dir <path>   a checkout of the repo (default: current directory)
 *            --max-per-day <n>   daily cap (default 6)
 *
 * With no issue labelled `codex-local` it makes one gh call and exits: no model runs, nothing costs anything.
 * A job is an issue with the label, an allowed author, `Tier: LOW|MEDIUM` and `Mode: read-only`. The Codex CLI runs
 * in a READ-ONLY sandbox on a fresh detached worktree of origin/main (so no .env.local exists in it) with a minimal
 * environment. The script, not Codex, posts the result, after a secret scan.
 *
 * Codex runs with the queue's OWN Codex home (env CODEX_LOCAL_CODEX_HOME, no default), never ~/.codex: MCP servers run
 * outside the read-only sandbox, so the script refuses to start unless `codex mcp list --json` is empty for that home.
 *
 * Exit codes: 0 nothing to do or job finished · 1 a job failed · 2 setup problem, nothing ran.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_DAILY_CAP, DONE_LABEL, FAILED_LABEL, JOB_TIMEOUT_MS, QUEUE_LABEL, REFUSED_LABEL, RUNNING_LABEL,
  buildPrompt, collectSecretValues, configDeclaresMcpServers, dailyCapReached, formatResultComment, lockVerdict, mcpListVerdict,
  minimalEnv, parseAllowedAuthors, planRun, refusalComment, resolveQueueCodexHome, type QueueIssue,
} from '../../src/lib/codex-local/pull-queue';

const REPO = process.env.CODEX_LOCAL_REPO || 'ecoffie/market-assassin';
const STATE_DIR = join(homedir(), '.cache', 'codex-local-pull-queue');
const LOCK_DIR = join(STATE_DIR, 'lock');
const RUNS_FILE = join(STATE_DIR, 'runs.json');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const DRY = process.argv.includes('--dry');

function log(msg: string): void {
  console.log(`[codex-local ${new Date().toISOString()}] ${msg}`);
}

function gh(args: string[], input?: string): string {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${String(err.stderr || err.message).split('\n')[0]}`);
  }
}

function setupError(msg: string): never {
  console.error(`[codex-local] setup problem, nothing ran: ${msg}`);
  process.exit(2);
}

function checkCodexCli(): void {
  const r = spawnSync('codex', ['exec', '--help'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) setupError('the `codex` CLI is not installed or `codex exec --help` failed.');
  const help = `${r.stdout}\n${r.stderr}`;
  if (!/--sandbox/.test(help)) setupError('this Codex CLI has no `--sandbox` option, so a read-only run cannot be guaranteed.');
  if (!/--output-last-message/.test(help)) setupError('this Codex CLI has no `--output-last-message` option; update the CLI.');
}

/** The queue's dedicated Codex home, or a setup error. Never `~/.codex` (Reviewer A on #2928). */
function queueCodexHome(): string {
  const r = resolveQueueCodexHome(process.env);
  if (!r.ok) setupError(r.reason);
  if (!existsSync(join(r.home, 'auth.json'))) setupError(`${r.home} has no auth.json; sign the queue in once with: CODEX_HOME=${r.home} codex login`);
  return r.home;
}

/**
 * Why the queue must not run Codex from `cwd` with this Codex home, or null when no MCP server is configured. Two checks,
 * both fail closed: a text scan of the config files Codex can load (the home's config.toml and a project .codex/config.toml),
 * then `codex mcp list --json` in the exact environment and directory the job will use.
 */
function mcpServersProblem(codexHome: string, cwd: string): string | null {
  for (const f of [join(codexHome, 'config.toml'), join(cwd, '.codex', 'config.toml')]) {
    if (existsSync(f) && configDeclaresMcpServers(readFileSync(f, 'utf8'))) return `${f} mentions mcp_servers; MCP tools run outside the read-only sandbox, so the queue must have none.`;
  }
  const home = mkdtempSync(join(tmpdir(), 'codex-local-check-'));
  try {
    const r = spawnSync('codex', ['mcp', 'list', '--json'], { cwd, env: minimalEnv(process.env, home, codexHome), encoding: 'utf8', timeout: 60_000 });
    const v = mcpListVerdict({ status: r.error ? null : r.status, stdout: r.stdout ?? '' });
    return v.ok ? null : v.reason;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Every check that must pass before a job is claimed. Returns the queue's Codex home. */
function checkSetup(): string {
  checkCodexCli();
  const codexHome = queueCodexHome();
  const problem = mcpServersProblem(codexHome, tmpdir());
  if (problem) setupError(problem);
  return codexHome;
}

/**
 * Secret values this machine holds, read at run time: the repo's .env* files, both Codex logins (the queue's and the
 * everyday one) and the gh token. Used only to withhold output.
 */
function loadKnownSecrets(repoDir: string, codexHome: string): string[] {
  const read = (f: string): string => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
  const envText = ['.env.local', '.env', '.env.production.local', '.env.development.local'].map((f) => read(join(repoDir, f))).join('\n');
  let ghToken = '';
  try { ghToken = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* not signed in that way */ }
  const logins = [join(codexHome, 'auth.json'), join(homedir(), '.codex', 'auth.json')];
  if (process.env.CODEX_HOME) logins.push(join(process.env.CODEX_HOME, 'auth.json'));
  const values = new Set<string>();
  for (const f of logins) for (const v of collectSecretValues('', read(f))) values.add(v);
  for (const v of collectSecretValues(`${envText}\nGH_TOKEN=${ghToken}`, '{}')) values.add(v);
  return [...values];
}

function readLockPid(dir: string): number | null {
  try {
    const n = Number(readFileSync(join(dir, 'pid'), 'utf8'));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}

/**
 * mkdir is the atomic claim. An abandoned lock is taken over by RENAMING it aside and checking, by inode, that the
 * directory moved is the one judged abandoned. If another run replaced it in between, it is renamed back and this run
 * exits, so two runs that both judged the old lock stale can never both proceed (Reviewer A on #2928).
 */
function acquireLock(): boolean {
  mkdirSync(STATE_DIR, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(LOCK_DIR);
      writeFileSync(join(LOCK_DIR, 'pid'), String(process.pid));
      return true;
    } catch {
      let ino: number;
      let ageMs: number;
      try { const st = statSync(LOCK_DIR); ino = st.ino; ageMs = Date.now() - st.mtimeMs; } catch { continue; }   // vanished: retry the mkdir
      const pid = readLockPid(LOCK_DIR);
      let ownerAlive = false;
      if (pid !== null) { try { process.kill(pid, 0); ownerAlive = true; } catch { ownerAlive = false; } }
      if (lockVerdict({ pid, ownerAlive, ageMs }) === 'busy') return false;
      const aside = `${LOCK_DIR}.stale-${process.pid}-${Date.now()}`;
      try { renameSync(LOCK_DIR, aside); } catch { continue; }   // another run moved it first: retry the mkdir
      let movedIno = -1;
      try { movedIno = statSync(aside).ino; } catch { /* treat as a mismatch */ }
      if (movedIno !== ino) {
        try { renameSync(aside, LOCK_DIR); } catch { /* the owner will see its lock gone and exit at release */ }
        return false;
      }
      rmSync(aside, { recursive: true, force: true });   // the abandoned lock; the loop retries the mkdir once
    }
  }
  return false;
}

/** Remove the lock only if it is ours, so a late finisher never deletes another run's lock. */
function releaseLock(): void {
  try {
    if (Number(readFileSync(join(LOCK_DIR, 'pid'), 'utf8')) !== process.pid) return;
  } catch { return; }
  rmSync(LOCK_DIR, { recursive: true, force: true });
}

function readRuns(): string[] {
  try { return JSON.parse(readFileSync(RUNS_FILE, 'utf8')) as string[]; } catch { return []; }
}

function recordRun(): void {
  const runs = readRuns().slice(-200);
  runs.push(new Date().toISOString());
  writeFileSync(RUNS_FILE, JSON.stringify(runs));
}

interface RawIssue {
  number: number; title: string; body: string | null; state: string;
  labels: Array<{ name: string }>; user: { login: string } | null; pull_request?: unknown;
}

function listQueued(): QueueIssue[] {
  const out = gh(['api', '-X', 'GET', `repos/${REPO}/issues`, '-f', `labels=${QUEUE_LABEL}`, '-f', 'state=open', '-f', 'per_page=30']);
  return (JSON.parse(out) as RawIssue[]).map((i) => ({
    number: i.number, title: i.title, body: i.body, state: i.state,
    labels: i.labels.map((l) => l.name), authorLogin: i.user?.login ?? '', isPullRequest: i.pull_request !== undefined,
  }));
}

function ensureLabels(): void {
  const wanted: Array<[string, string, string]> = [
    [RUNNING_LABEL, 'fbca04', 'Codex Local pull queue: job running'],
    [DONE_LABEL, '0e8a16', 'Codex Local pull queue: job finished'],
    [FAILED_LABEL, 'd93f0b', 'Codex Local pull queue: job failed'],
    [REFUSED_LABEL, 'b60205', 'Codex Local pull queue: job refused by the rules'],
  ];
  for (const [name, color, description] of wanted) {
    try { gh(['api', `repos/${REPO}/labels`, '-f', `name=${name}`, '-f', `color=${color}`, '-f', `description=${description}`]); } catch { /* exists */ }
  }
}

function comment(n: number, body: string): void {
  gh(['api', `repos/${REPO}/issues/${n}/comments`, '-F', 'body=@-'], body);
}
function addLabel(n: number, name: string): void {
  gh(['api', `repos/${REPO}/issues/${n}/labels`, '-f', `labels[]=${name}`]);
}
function removeLabel(n: number, name: string): void {
  try { gh(['api', '-X', 'DELETE', `repos/${REPO}/issues/${n}/labels/${encodeURIComponent(name)}`]); } catch { /* already gone */ }
}

/** Everything that reads the queue, checks the cap, claims a job and runs it. Called ONLY while the lock is held (or in --dry). */
function runUnderLock(): void {
  const repoDir = resolve(arg('--repo-dir') || process.cwd());
  const cap = Number(arg('--max-per-day') || DEFAULT_DAILY_CAP);
  const allowed = parseAllowedAuthors(process.env.CODEX_LOCAL_ALLOWED_AUTHORS);

  if (DRY) { const home = checkSetup(); log(`DRY: setup OK (Codex CLI flags, queue Codex home ${home}, no MCP servers)`); }

  const issues = listQueued();
  if (issues.length === 0) { log('no issue labelled codex-local; nothing to do'); return; }

  const plan = planRun(issues, allowed);
  for (const r of plan.refusals) {
    log(`#${r.issue.number} refused: ${r.reason}`);
    if (!DRY) {
      ensureLabels();
      comment(r.issue.number, refusalComment(r.issue.number, r.reason));
      addLabel(r.issue.number, REFUSED_LABEL);
      removeLabel(r.issue.number, QUEUE_LABEL);
    }
  }
  if (!plan.next) { log('no runnable job'); return; }
  const { issue } = plan.next;

  if (dailyCapReached(readRuns(), new Date(), cap)) { log(`daily cap of ${cap} reached; leaving #${issue.number} queued`); return; }
  if (DRY) { log(`DRY: would run #${issue.number} (${plan.next.spec.tier}, ${plan.next.spec.mode}): ${issue.title}`); return; }

  const codexHome = checkSetup();   // refuses before the job is claimed: CLI flags, the queue's own Codex home, no MCP servers
  const startedAt = new Date();
  let worktree = '';
  let tempHome = '';
  let exit = 0;
  try {
    ensureLabels();
    addLabel(issue.number, RUNNING_LABEL);   // claim first, so a second scheduler tick cannot start the same job
    removeLabel(issue.number, QUEUE_LABEL);
    recordRun();

    execFileSync('git', ['-C', repoDir, 'fetch', '-q', 'origin', 'main'], { stdio: 'ignore' });
    worktree = mkdtempSync(join(tmpdir(), 'codex-local-wt-'));
    rmSync(worktree, { recursive: true, force: true });
    execFileSync('git', ['-C', repoDir, 'worktree', 'add', '--detach', worktree, 'origin/main'], { stdio: 'ignore' });

    const outFile = join(mkdtempSync(join(tmpdir(), 'codex-local-out-')), 'last-message.txt');
    tempHome = mkdtempSync(join(tmpdir(), 'codex-local-home-'));
    const mcpProblem = mcpServersProblem(codexHome, worktree);   // again, in the job's own directory (a project .codex/ config)
    if (mcpProblem) throw new Error(`refused before Codex ran: ${mcpProblem}`);
    const knownSecrets = loadKnownSecrets(repoDir, codexHome);
    const r = spawnSync('codex', ['exec', '--sandbox', 'read-only', '-C', worktree, '--output-last-message', outFile, buildPrompt(issue)], {
      env: minimalEnv(process.env, tempHome, codexHome), encoding: 'utf8', timeout: JOB_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024,
    });
    const finishedAt = new Date();
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    const output = existsSync(outFile) ? readFileSync(outFile, 'utf8') : '';
    if (timedOut) {
      comment(issue.number, formatResultComment({ issueNumber: issue.number, startedAt, finishedAt, output: '', outcome: 'timeout' }));
      addLabel(issue.number, FAILED_LABEL); exit = 1;
    } else if (r.status !== 0 || !output.trim()) {
      comment(issue.number, formatResultComment({ issueNumber: issue.number, startedAt, finishedAt, output: '', outcome: 'failed', failureNote: `codex exited with status ${r.status ?? 'none'} and ${output.trim() ? 'some' : 'no'} output` }));
      addLabel(issue.number, FAILED_LABEL); exit = 1;
    } else {
      comment(issue.number, formatResultComment({ issueNumber: issue.number, startedAt, finishedAt, output, outcome: 'done', knownSecrets }));
      addLabel(issue.number, DONE_LABEL);
    }
    removeLabel(issue.number, RUNNING_LABEL);
    log(`#${issue.number} ${exit === 0 ? 'done' : 'failed'} in ${Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000)}s`);
  } catch (e) {
    console.error(`[codex-local] #${issue.number} aborted: ${(e as Error).message}`);
    try { addLabel(issue.number, FAILED_LABEL); removeLabel(issue.number, RUNNING_LABEL); } catch { /* best effort */ }
    exit = 1;
  } finally {
    if (tempHome) rmSync(tempHome, { recursive: true, force: true });
    if (worktree) {
      try { execFileSync('git', ['-C', repoDir, 'worktree', 'remove', '--force', worktree], { stdio: 'ignore' }); } catch { rmSync(worktree, { recursive: true, force: true }); }
    }
  }
  process.exitCode = exit;
}

/**
 * The lock is taken BEFORE the queue is read, the cap checked and a job planned, so two overlapping runs cannot both
 * act on the same stale plan (Codex P2 on #2928). The plan and the cap are always evaluated under the lock.
 */
function main(): void {
  if (DRY) { runUnderLock(); return; }
  if (!acquireLock()) { log('another run is in progress; exiting'); return; }
  try {
    runUnderLock();
  } finally {
    releaseLock();
  }
}

main();

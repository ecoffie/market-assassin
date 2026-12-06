/**
 * Release train: merge an approved batch, wait for ONE production build that contains it, verify ONCE.
 * Rules and order live in src/lib/release/train.ts (unit-tested); this file wires GitHub, the production stamp and
 * HTTP to them.
 *
 *   npx tsx scripts/release/train.ts 2722:c35751110:MEDIUM 2725:745bd953e:LOW --dry                     # preflight only
 *   npx tsx scripts/release/train.ts 2722:c35751110:MEDIUM 2725:745bd953e:LOW --approved-by eric       # the release
 *
 * The batch is an explicit per-PR list (rule 15): each PR:SHA pin plus the TIER the independent reviewer declared at
 * that exact head. A missing or HIGH tier is refused, and so are high-risk paths, whatever the declared tier.
 *   options: --approved-by eric|reviewer   REQUIRED for a live run. eric = his "merge batch" (LOW + MEDIUM ride);
 *                                          reviewer = self-merge on a recorded independent APPROVED at each pinned head
 *                                          (approvals/<pr>.json on release-approvals: verdict APPROVED, same head,
 *                                          reviewer != author; LOW + MEDIUM; docs/agents/self-merge.json enabled; no
 *                                          revert-guard trip since). HIGH never rides a train.
 *            Run it ONLY from the release controller's session, never the authoring session: every session acts on
 *            GitHub as one account, so independence is enforced by who runs this, not by GitHub identity.
 *            --json <file>  write the machine-readable report
 *
 * Runs only on an approved batch (N:SHA pins from the release controller's chat). It never runs vercel
 * --prod/promote/rollback/redeploy and never merges a revert: on a failed check it STOPS and prepares draft revert PRs.
 * Exit codes: 0 verified / dry run · 1 a check failed · 2 aborted, nothing merged, or unverified.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newestVerify, runTrain, summary, type ApprovalRecord, type ApprovedBy, type DeclaredTier, type PrInfo, type TrainDeps } from '../../src/lib/release/train';
import type { ChangedFile, MainMerge, SelfMergeSwitch } from '../../src/lib/release/risk-tier';
import type { ObservedResponse } from '../../src/lib/release/prod-check';
import { REPO, getSettled, gh, sleep } from './lib/production';
import { commitParentsVia, mainTipVia, mergeAsync, parseGhInclude, trunkDriftFiles, type AsyncMergeHttpResult } from '../../src/lib/release/merge-async';

const UA = 'mindy-release-train/1';

function ghWrite(args: string[]): string {
  try {
    return execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string };
    let msg = err.stderr || err.message;
    try { msg = (JSON.parse(err.stdout || '{}') as { message?: string }).message || msg; } catch { /* keep stderr */ }
    throw new Error(String(msg).split('\n')[0]);
  }
}

/** gh api with the HTTP status (parser + rationale: parseGhInclude in src/lib/release/merge-async.ts). */
function ghStatus(args: string[]): AsyncMergeHttpResult {
  let out = '';
  try {
    out = execFileSync('gh', ['api', '-i', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, timeout: 60_000 });
  } catch (e) {
    out = String((e as { stdout?: string }).stdout || '');
    if (!out) throw new Error(String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]);
  }
  return parseGhInclude(out);
}

async function getPr(n: number): Promise<PrInfo> {
  const p = await gh<{ number: number; head: { sha: string; ref: string }; base: { ref: string }; mergeable: boolean | null; merged: boolean; body: string | null; labels: Array<{ name: string }>; merge_commit_sha: string | null }>(`repos/${REPO}/pulls/${n}`);
  return { number: p.number, headSha: p.head.sha, headRef: p.head.ref, baseRef: p.base.ref, mergeable: p.mergeable, merged: p.merged, body: p.body, labels: p.labels.map((l) => l.name), mergeCommitSha: p.merge_commit_sha };
}

async function verifyState(sha: string): Promise<'success' | 'failure' | 'pending' | 'missing'> {
  const r = await gh<{ check_runs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; app?: { id?: number } | null }> }>(`repos/${REPO}/commits/${sha}/check-runs?check_name=verify&per_page=50`);
  return newestVerify(r.check_runs);
}

async function changedFiles(n: number): Promise<ChangedFile[]> {
  const out: ChangedFile[] = [];
  for (let page = 1; page <= 30; page++) {
    const files = await gh<Array<{ filename: string; status: string; patch?: string; previous_filename?: string }>>(`repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`);
    out.push(...files.map((f) => ({ filename: f.filename, status: f.status, patch: f.patch, ...(f.previous_filename ? { previous_filename: f.previous_filename } : {}) })));
    if (files.length < 100) break;
  }
  return out;
}

/**
 * First-parent commits on origin/main since `sinceIso`, from local git (no API page cap), for the revert guard. All of
 * them, not only `--merges`: a squash revert has one parent. A shallow clone is deepened to the window first, or the
 * counts would silently undercount.
 */
async function recentMainMerges(sinceIso: string): Promise<MainMerge[]> {
  const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).trim() === 'true';
  execFileSync('git', ['fetch', '-q', ...(shallow ? [`--shallow-since=${sinceIso.slice(0, 10)}`] : []), 'origin', 'main'], { stdio: 'ignore' });
  const out = execFileSync('git', ['log', 'origin/main', '--first-parent', `--since=${sinceIso}`, '--format=%H%x1f%cI%x1f%B%x1e'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
    const [sha, date, message] = r.split('\x1f');
    return { sha: sha!, date: date!, message: (message ?? '').trim() };
  });
}

/**
 * Files main changed since its merge-base with the head (trunk drift), from LOCAL git. The compare API returned the
 * whole diff (commits + patches) through a 1 MB child-process buffer (ENOBUFS on a branch far behind main) and caps
 * its file list at 300, so it could also UNDER-report drift silently. git diff --name-only is complete. Any failure
 * throws; the train treats a throw as "drift unknown" and skips the PR, never as "no drift".
 */
async function mainFilesSince(headSha: string): Promise<string[]> {
  return trunkDriftFiles((a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: 120_000 }), REPO, headSha);
}

/** approvals/<pr>.json on the release-approvals branch (written only by the release controller), or null. */
async function approvalRecord(pr: number): Promise<ApprovalRecord | null> {
  try {
    const f = await gh<{ content: string }>(`repos/${REPO}/contents/approvals/${pr}.json?ref=release-approvals`);
    return JSON.parse(Buffer.from(f.content, 'base64').toString('utf8')) as ApprovalRecord;
  } catch (e) {
    if (/not found|404/i.test((e as Error).message)) return null;
    throw e;
  }
}

/** docs/agents/self-merge.json as main has it (null if missing). Changing it is a HIGH PR, so only Eric turns it on. */
async function selfMergeSwitch(ref: string): Promise<SelfMergeSwitch | null> {
  try {
    const f = await gh<{ content: string }>(`repos/${REPO}/contents/docs/agents/self-merge.json?ref=${encodeURIComponent(ref)}`);
    return JSON.parse(Buffer.from(f.content, 'base64').toString('utf8')) as SelfMergeSwitch;
  } catch (e) {
    if (/not found|404/i.test((e as Error).message)) return null;
    throw e;
  }
}

async function isAncestor(ancestor: string, descendant: string): Promise<boolean> {
  if (descendant.startsWith(ancestor) || ancestor.startsWith(descendant)) return true;
  const c = await gh<{ status: string }>(`repos/${REPO}/compare/${ancestor}...${descendant}`);
  return c.status === 'ahead' || c.status === 'identical';
}

async function servingSha(): Promise<string | null> {
  const res = await getSettled('https://getmindy.ai/opportunity-map');
  const m = /maps-account-build:([a-fA-F0-9]+)/.exec(res.body);
  return m ? m[1]!.toLowerCase() : null;
}

async function http(method: 'GET' | 'HEAD' | 'POST', url: string): Promise<ObservedResponse> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetch(url, {
      method,
      redirect: 'manual',
      signal: ctl.signal,
      headers: { 'user-agent': UA, 'cache-control': 'no-cache', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      body: method === 'POST' ? '{}' : undefined,
    });
    const body = method === 'HEAD' ? '' : await res.text();
    return { url, status: res.status, location: res.headers.get('location'), body, mitigated: res.headers.get('x-vercel-mitigated') };
  } finally {
    clearTimeout(t);
  }
}

/** Prepare (never merge) a draft revert PR: branch from main, `git revert -m 1 <merge>`, push through the gate. */
async function prepareRevert(n: number, mergeSha: string): Promise<number | null> {
  const dir = mkdtempSync(join(tmpdir(), `revert-${n}-`));
  const branch = `revert/pr-${n}-${mergeSha.slice(0, 7)}`;
  const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('fetch', '-q', 'origin', 'main');
    git('worktree', 'add', '-q', '-b', branch, dir, 'origin/main');
    execFileSync('git', ['-C', dir, 'revert', '-m', '1', '--no-edit', mergeSha], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, '-c', `core.hooksPath=${join(dir, '.githooks')}`, 'push', '-u', 'origin', branch], { stdio: 'inherit' });
    const created = JSON.parse(ghWrite([
      `repos/${REPO}/pulls`, '-X', 'POST', '-f', `title=Revert #${n} (release train failure)`, '-f', `head=${branch}`, '-f', 'base=main',
      '-F', 'draft=true', '-f', `body=Prepared by scripts/release/train.ts after a failed production check. NOT merged: a revert needs Eric's word in the release controller's chat.`,
    ])) as { number: number };
    return created.number;
  } catch (e) {
    console.error(`  could not prepare a revert for #${n}: ${(e as Error).message.split('\n')[0]}`);
    return null;
  } finally {
    try { git('worktree', 'remove', '--force', dir); } catch { rmSync(dir, { recursive: true, force: true }); }
  }
}

function parseItems(argv: string[]) {
  const PIN = /^\d+:[0-9a-fA-F]{7,40}(:(LOW|MEDIUM|HIGH))?$/i;
  const items = argv.filter((a) => PIN.test(a)).map((a) => {
    const [pr, sha, tier] = a.split(':');
    return { pr: Number(pr), sha: sha!.toLowerCase(), tier: tier ? (tier.toUpperCase() as DeclaredTier) : undefined };
  });
  const bad = argv.filter((a) => !a.startsWith('--') && !PIN.test(a) && !['--json', '--approved-by'].includes(argv[argv.indexOf(a) - 1] ?? ''));
  return { items, bad };
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const { items, bad } = parseItems(argv);
  if (!items.length || bad.length) {
    console.error('usage: train.ts <PR:SHA:TIER> [...] --approved-by eric|reviewer [--dry] [--json report.json]   (TIER = the reviewer\'s declared LOW|MEDIUM at that head)');
    if (bad.length) console.error(`  not PR:SHA: ${bad.join(' ')}`);
    return 2;
  }
  const dry = argv.includes('--dry');
  const jsonOut = argv.includes('--json') ? argv[argv.indexOf('--json') + 1] : undefined;
  const approvedRaw = argv.includes('--approved-by') ? argv[argv.indexOf('--approved-by') + 1] : undefined;
  if (approvedRaw !== undefined && approvedRaw !== 'eric' && approvedRaw !== 'reviewer') { console.error('--approved-by must be eric or reviewer'); return 2; }
  if (!dry && !approvedRaw) { console.error('a live train needs --approved-by eric|reviewer (who approved this batch)'); return 2; }
  const approvedBy: ApprovedBy = (approvedRaw as ApprovedBy | undefined) ?? 'reviewer';

  const deps: TrainDeps = {
    getPr, verifyState, changedFiles, recentMainMerges, mainFilesSince, selfMergeSwitch, approvalRecord, isAncestor, servingSha, http, prepareRevert,
    sleep: async (ms) => { await sleep(ms); },
    mainTip: async () => mainTipVia((a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024, timeout: 60_000 }), REPO),
    // Async merge API (REST 2026-03-10): the sync PUT .../merge refuses stacked PRs and merge-queue branches. Pinned to
    // the SHA; direct_merge only; polled to merged|failed. The read-back in runTrain stays the final authority.
    merge: async (n, sha) => {
      try {
        return await mergeAsync(n, sha, {
          put: async (pr, fields) => ghStatus([`repos/${REPO}/pulls/${pr}/merge-async`, '-X', 'PUT', ...Object.entries(fields).flatMap(([k, v]) => ['-f', `${k}=${v}`])]),
          get: async (pr, uuid) => ghStatus([`repos/${REPO}/pulls/${pr}/merge-async/${uuid}`]),
          readMerge: async (pr) => { const p = await getPr(pr); return { merged: p.merged, mergeCommitSha: p.mergeCommitSha ?? null }; },
          sleep: async (ms) => { await sleep(ms); },
          now: () => Date.now(),
        });
      } catch (e) {
        // the write may already have been accepted: unknown, so the train STOPS rather than starting another merge
        return { ok: false, unknown: true, reason: `merge adapter threw: ${(e as Error).message}` };
      }
    },
    commitParents: async (sha) => commitParentsVia((a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }), REPO, sha),
    retargetToMain: async (n) => { ghWrite([`repos/${REPO}/pulls/${n}`, '-X', 'PATCH', '-f', 'base=main']); },
    now: () => Date.now(),
    log: (l) => console.log(`  ${l}`),
  };

  console.log(`Release train (${dry ? 'dry run' : 'LIVE'}, approved by ${approvedBy}): ${items.map((i) => `#${i.pr}@${i.sha.slice(0, 9)}`).join(' ')}`);
  const report = await runTrain(items, deps, { dry, approvedBy });
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
  for (const p of report.preflight) console.log(`  preflight #${p.pr} [${p.tier ?? '?'}]: ${p.ok ? 'ok' : `REFUSED: ${p.reasons.join('; ')}`}`);
  for (const c of report.checks) console.log(`  ${c.state === 'pass' ? '✓' : c.state === 'fail' ? '✗' : '?'} ${c.pr ? `#${c.pr} ` : ''}${c.name}: ${c.detail}`);
  console.log(`\n${summary(report)}`);
  if (report.outcome === 'verified' || report.outcome === 'dry_run') return 0;
  return report.outcome === 'failed' ? 1 : 2;
}

main().then((c) => process.exit(c), (e) => { console.error(`✗ ${(e as Error).message}`); process.exit(2); });

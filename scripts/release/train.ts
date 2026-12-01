/**
 * Release train: merge an approved batch, wait for ONE production build that contains it, verify ONCE.
 * Rules and order live in src/lib/release/train.ts (unit-tested); this file wires GitHub, the production stamp and
 * HTTP to them.
 *
 *   npx tsx scripts/release/train.ts 2722:c35751110:MEDIUM 2725:745bd953e:LOW --dry                     # preflight only
 *   npx tsx scripts/release/train.ts 2722:c35751110:MEDIUM 2725:745bd953e:LOW --approved-by eric       # the release
 *
 * The batch is an explicit per-PR list (rule 15): each PR:SHA pin plus the TIER the independent reviewer declared at
 * that exact head. A missing tier is refused. HIGH and Eric-only release one at a time only when `merge-gate` is
 * success on that head (owner approval, and Codex for HIGH). A chat approval record is not evidence for those.
 *   options: --approved-by eric|reviewer   REQUIRED for a live run. eric = his "merge batch" (LOW + MEDIUM ride);
 *                                          reviewer = self-merge on a recorded independent APPROVED at each pinned head
 *                                          (approvals/<pr>.json on release-approvals: verdict APPROVED, same head,
 *                                          reviewer != author; LOW + MEDIUM; docs/agents/self-merge.json enabled; no
 *                                          revert-guard trip since). HIGH and Eric-only need merge-gate, not that record.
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
import { actionsCheckRuns, appCheckRuns } from '../../src/lib/release/merge-gate';
import { newestCheck, runTrain, summary, type ApprovalRecord, type ApprovedBy, type DeclaredTier, type PrInfo, type TrainDeps } from '../../src/lib/release/train';
import type { ChangedFile, MainMerge, SelfMergeSwitch } from '../../src/lib/release/risk-tier';
import type { ObservedResponse } from '../../src/lib/release/prod-check';
import { REPO, getSettled, gh, sleep } from './lib/production';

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

async function getPr(n: number): Promise<PrInfo> {
  const p = await gh<{ number: number; head: { sha: string; ref: string }; base: { ref: string }; mergeable: boolean | null; merged: boolean; body: string | null; labels: Array<{ name: string }>; merge_commit_sha: string | null }>(`repos/${REPO}/pulls/${n}`);
  return { number: p.number, headSha: p.head.sha, headRef: p.head.ref, baseRef: p.base.ref, mergeable: p.mergeable, merged: p.merged, body: p.body, labels: p.labels.map((l) => l.name), mergeCommitSha: p.merge_commit_sha };
}

async function listedChecks(sha: string, name: string): Promise<Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; app: { id: number; slug: string } | null }>> {
  const out: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; app: { id: number; slug: string } | null }> = [];
  for (let page = 1; page <= 10; page++) {
    const r = await gh<{ check_runs: typeof out }>(`repos/${REPO}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&per_page=100&page=${page}`);
    out.push(...r.check_runs);
    if (r.check_runs.length < 100) break;
  }
  return out;
}
async function verifyState(sha: string): Promise<'success' | 'failure' | 'pending' | 'missing'> {
  return newestCheck(actionsCheckRuns(await listedChecks(sha, 'verify')), 'verify');
}
async function mergeGateState(sha: string): Promise<'success' | 'failure' | 'pending' | 'missing'> {
  return newestCheck(appCheckRuns(await listedChecks(sha, 'merge-gate'), { appId: process.env.GH_APP_ID || null, appSlug: process.env.GH_APP_SLUG || null }), 'merge-gate');
}

async function changedFiles(n: number): Promise<ChangedFile[]> {
  const out: ChangedFile[] = [];
  for (let page = 1; page <= 30; page++) {
    const files = await gh<Array<{ filename: string; status: string; patch?: string }>>(`repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`);
    out.push(...files.map((f) => ({ filename: f.filename, status: f.status, patch: f.patch })));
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

/** Files main changed since its merge-base with the head (trunk drift). */
async function mainFilesSince(headSha: string): Promise<string[]> {
  const c = await gh<{ files?: Array<{ filename: string }> }>(`repos/${REPO}/compare/${headSha}...main`);
  return (c.files ?? []).map((f) => f.filename);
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
    getPr, verifyState, mergeGateState, changedFiles, recentMainMerges, mainFilesSince, selfMergeSwitch, approvalRecord, isAncestor, servingSha, http, prepareRevert,
    sleep: async (ms) => { await sleep(ms); },
    mainTip: async () => (await gh<{ sha: string }>(`repos/${REPO}/commits/main`)).sha,
    merge: async (n, sha) => {
      try {
        const r = JSON.parse(ghWrite([`repos/${REPO}/pulls/${n}/merge`, '-X', 'PUT', '-f', 'merge_method=merge', '-f', `sha=${sha}`])) as { merged?: boolean; sha?: string; message?: string };
        return r.merged && r.sha ? { ok: true, mergeSha: r.sha } : { ok: false, reason: r.message || 'not merged' };
      } catch (e) {
        return { ok: false, reason: (e as Error).message };
      }
    },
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

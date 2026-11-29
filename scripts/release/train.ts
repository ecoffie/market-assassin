/**
 * Release train: merge an approved batch, wait for ONE production build that contains it, verify ONCE.
 * Rules and order live in src/lib/release/train.ts (unit-tested); this file wires GitHub, the production stamp and
 * HTTP to them.
 *
 *   npx tsx scripts/release/train.ts 2722:c35751110:MEDIUM 2725:745bd953e:LOW --dry   # preflight only, merges nothing
 *   npx tsx scripts/release/train.ts 2722:c35751110:MEDIUM 2725:745bd953e:LOW         # the release
 *
 * The batch is Eric's explicit per-PR list (rule 15): each PR:SHA pin plus the TIER the independent reviewer declared
 * at that exact head. A missing or HIGH tier is refused, and so are high-risk paths, whatever the declared tier.
 *   options: --json <file>  write the machine-readable report
 *
 * Runs only on an approved batch (N:SHA pins from the release controller's chat). It never runs vercel
 * --prod/promote/rollback/redeploy and never merges a revert: on a failed check it STOPS and prepares draft revert PRs.
 * Exit codes: 0 verified / dry run · 1 a check failed · 2 aborted, nothing merged, or unverified.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newestVerify, runTrain, summary, type DeclaredTier, type PrInfo, type TrainDeps } from '../../src/lib/release/train';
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
  const p = await gh<{ number: number; head: { sha: string; ref: string }; base: { ref: string }; mergeable: boolean | null; merged: boolean; body: string | null; merge_commit_sha: string | null }>(`repos/${REPO}/pulls/${n}`);
  return { number: p.number, headSha: p.head.sha, headRef: p.head.ref, baseRef: p.base.ref, mergeable: p.mergeable, merged: p.merged, body: p.body, mergeCommitSha: p.merge_commit_sha };
}

async function verifyState(sha: string): Promise<'success' | 'failure' | 'pending' | 'missing'> {
  const r = await gh<{ check_runs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null }> }>(`repos/${REPO}/commits/${sha}/check-runs?check_name=verify&per_page=50`);
  return newestVerify(r.check_runs);
}

async function changedFiles(n: number): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= 30; page++) {
    const files = await gh<Array<{ filename: string }>>(`repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`);
    out.push(...files.map((f) => f.filename));
    if (files.length < 100) break;
  }
  return out;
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
  const bad = argv.filter((a) => !a.startsWith('--') && !PIN.test(a) && argv[argv.indexOf(a) - 1] !== '--json');
  return { items, bad };
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const { items, bad } = parseItems(argv);
  if (!items.length || bad.length) {
    console.error('usage: train.ts <PR:SHA:TIER> [...] [--dry] [--json report.json]   (TIER = the reviewer\'s declared LOW|MEDIUM at that head)');
    if (bad.length) console.error(`  not PR:SHA: ${bad.join(' ')}`);
    return 2;
  }
  const dry = argv.includes('--dry');
  const jsonOut = argv.includes('--json') ? argv[argv.indexOf('--json') + 1] : undefined;

  const deps: TrainDeps = {
    getPr, verifyState, changedFiles, isAncestor, servingSha, http, prepareRevert,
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

  console.log(`Release train (${dry ? 'dry run' : 'LIVE'}): ${items.map((i) => `#${i.pr}@${i.sha.slice(0, 9)}`).join(' ')}`);
  const report = await runTrain(items, deps, { dry });
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
  for (const p of report.preflight) console.log(`  preflight #${p.pr}: ${p.ok ? 'ok' : `REFUSED: ${p.reasons.join('; ')}`}`);
  for (const c of report.checks) console.log(`  ${c.state === 'pass' ? '✓' : c.state === 'fail' ? '✗' : '?'} ${c.pr ? `#${c.pr} ` : ''}${c.name}: ${c.detail}`);
  console.log(`\n${summary(report)}`);
  if (report.outcome === 'verified' || report.outcome === 'dry_run') return 0;
  return report.outcome === 'failed' ? 1 : 2;
}

main().then((c) => process.exit(c), (e) => { console.error(`✗ ${(e as Error).message}`); process.exit(2); });

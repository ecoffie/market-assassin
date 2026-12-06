/**
 * Run a merged PR's declared production checks (the fenced `prod-check` block in its body).
 *
 *   npx tsx scripts/release/prod-check.ts <pr-number> [--timeout-min 20] [--no-wait] [--checks-file <path>]
 *   npx tsx scripts/release/prod-check.ts --serves-main
 *
 * --serves-main does not read a PR. It fails when getmindy.ai is not serving a build that contains main's latest commit.
 *
 * --checks-file reads the checks from a file (fenced block or bare lines) instead of the PR body; for trying checks
 * against an already-merged PR.
 *
 * 1. Reads the PR: it must be merged; its merge commit is the SHA to look for.
 * 2. Waits until PRODUCTION SERVES that commit (CLAUDE.md: "the serving SHA contains the merge"), not merely until
 *    a build succeeded. The serving deployment is identified by the data-dpl-id Vercel writes into getmindy.ai's
 *    HTML, matched to the GitHub "Production" deployment whose own URL serves the same id. Then GitHub's compare
 *    API says whether that deployment's commit contains the merge. A rollback or promote is therefore caught.
 * 3. Runs each check (GET/HEAD, no auth, Mindy hosts only, redirects followed only where the check says so).
 *
 * Exit codes: 0 all checks passed · 1 a check failed · 2 could not run or could not verify (no block, parse error,
 * PR not merged, production does not contain the merge within the timeout, serving deployment not identifiable, or
 * Vercel's firewall kept answering a check: x-vercel-mitigated, retried 3 times, reported as unverified, not failed).
 *
 * GitHub access: the `gh` CLI if installed, else the REST API with GITHUB_TOKEN / GH_TOKEN, else anonymous (public repo).
 * Read-only: it never writes to GitHub, Vercel or the app.
 */
import { readFileSync } from 'node:fs';
import {
  evaluateStep, isFirewallResponse, parseProdChecks, resolveTarget,
  type Check, type ObservedResponse,
} from '../../src/lib/release/prod-check';
import { serveVerdict } from '../../src/lib/release/serves-main';
import { FIREWALL_BACKOFF_MS, REPO, containsCommit, getSettled, gh, servingDeployment, sleep } from './lib/production';
import { execFileSync } from 'node:child_process';
import { mainTipWithDateVia } from '../../src/lib/release/merge-async';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : fallback;
}

/** fails: the app answered wrongly. unverified: the firewall kept answering, so nothing was learned about the page. */
async function runCheck(c: Check): Promise<{ fails: string[]; unverified: string | null }> {
  let url = c.url;
  for (let i = 0; i < c.steps.length; i++) {
    const step = c.steps[i]!;
    let res: ObservedResponse;
    try {
      res = await getSettled(url, c.method);
    } catch (e) {
      return { fails: [], unverified: `request to ${url} failed: ${(e as Error).name === 'AbortError' ? 'timed out' : (e as Error).message}` };
    }
    if (isFirewallResponse(res)) return { fails: [], unverified: `Vercel firewall answered ${res.status} (x-vercel-mitigated: ${res.mitigated}) after ${FIREWALL_BACKOFF_MS.length + 1} tries` };
    const fails = evaluateStep(step, res).map((f) => (c.steps.length > 1 ? `step ${i + 1} (${url}): ${f}` : f));
    if (fails.length) return { fails, unverified: null };
    if (i < c.steps.length - 1) {
      const next = res.location ? resolveTarget(new URL(res.location, url).toString()) : null;
      if (!next) return { fails: [`step ${i + 1}: redirect to ${res.location ?? '(none)'} is not a Mindy https URL; not followed`], unverified: null };
      url = next;
    }
  }
  return { fails: [], unverified: null };
}

/**
 * Confirm getmindy.ai is serving a build that contains main's latest commit.
 * Exit 0 match. Exit 3 deferred (main is younger than 20 minutes and a deploy may still be building; the
 * workflow treats 3 as green). Exit 1 mismatch. Exit 2 unknown (the serving commit could not be read). Exit 4 firewall.
 * Unknown and firewall are not a mismatch.
 */
async function servesMain(): Promise<number> {
  // Only the SHA and committer date (a large merge at main's tip cannot overflow the CLI buffer). Without the gh CLI,
  // keep the shared REST fallback (fetch has no child-process buffer).
  let tip: { sha: string; commit: { committer: { date: string } | null } };
  try {
    tip = mainTipWithDateVia((a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024, timeout: 60_000 }), REPO);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    tip = await gh<{ sha: string; commit: { committer: { date: string } | null } }>(`repos/${REPO}/commits/main`);
  }
  let servingSha: string | null = null;
  let firewall = false;
  try {
    const serving = await servingDeployment();
    servingSha = serving.sha;
    if (serving.sha === null) {
      if (serving.firewall) {
        firewall = true;
        console.error(`? firewall: ${serving.reason}`);
      } else console.error(`? production serving commit unreadable: ${serving.reason}`);
    }
  } catch (e) {
    console.error(`? production serving commit unreadable: ${(e as Error).message}`);
  }
  const age = Date.now() - Date.parse(tip.commit.committer?.date ?? '');
  const contains = servingSha ? await containsCommit(servingSha, tip.sha) : false;
  const verdict = serveVerdict(servingSha, contains, age, firewall);
  if (verdict === 'firewall') return 4;
  if (verdict === 'unknown') return 2;
  if (verdict === 'deferred') {
    console.log(`… main ${tip.sha.slice(0, 9)} is under 20 minutes old and production does not contain it yet. Not a mismatch.`);
    return 3;
  }
  if (verdict === 'mismatch') {
    console.error(`✗ getmindy.ai serves ${servingSha} which does not contain main ${tip.sha}`);
    return 1;
  }
  console.log(`✓ getmindy.ai serves ${servingSha!.slice(0, 9)}, which contains main ${tip.sha.slice(0, 9)}`);
  return 0;
}

async function main(): Promise<number> {
  if (process.argv.includes('--serves-main')) return servesMain();
  const pr = Number(process.argv[2]);
  if (!Number.isInteger(pr) || pr <= 0) {
    console.error('usage: npx tsx scripts/release/prod-check.ts <pr-number> [--timeout-min 20] [--no-wait] [--checks-file <path>]');
    return 2;
  }
  const timeoutMin = Number(arg('--timeout-min', '20'));
  const wait = !process.argv.includes('--no-wait');

  const p = await gh<{ number: number; title: string; merged: boolean; merge_commit_sha: string | null; body: string | null }>(`repos/${REPO}/pulls/${pr}`);
  const checksFile = arg('--checks-file');
  let source = p.body;
  if (checksFile) {
    const raw = readFileSync(checksFile, 'utf8');
    source = raw.includes('```prod-check') ? raw : '```prod-check\n' + raw + '\n```';
  }
  const parsed = parseProdChecks(source);
  console.log(`PR #${p.number}: ${p.title}`);
  if (!parsed.hasBlock) { console.error('✗ no ```prod-check block in the PR body'); return 2; }
  if (parsed.errors.length) { parsed.errors.forEach((e) => console.error(`✗ ${e}`)); return 2; }
  if (!parsed.checks.length) { console.error('✗ the prod-check block has no checks'); return 2; }
  if (!p.merged || !p.merge_commit_sha) { console.error('✗ PR is not merged; nothing to check in production'); return 2; }
  const mergeSha = p.merge_commit_sha;

  const deadline = Date.now() + timeoutMin * 60_000;
  for (;;) {
    const s = await servingDeployment();
    if (s.sha && (await containsCommit(s.sha, mergeSha))) {
      console.log(`✓ production serves ${s.sha.slice(0, 9)} (${s.dpl}), which contains merge ${mergeSha.slice(0, 9)}`);
      break;
    }
    const why = 'reason' in s ? s.reason : `production serves ${s.sha.slice(0, 9)}, which does not contain merge ${mergeSha.slice(0, 9)} yet`;
    if (!wait || Date.now() > deadline) { console.error(`✗ ${why}`); return 2; }
    console.log(`… ${why}; checking again in 30 s`);
    await sleep(30_000);
  }

  let failed = 0;
  let unverified = 0;
  for (const c of parsed.checks) {
    const r = await runCheck(c);
    if (r.fails.length) {
      failed++;
      console.log(`✗ ${c.source}`);
      r.fails.forEach((f) => console.log(`    ${f}`));
    } else if (r.unverified) {
      unverified++;
      console.log(`? ${c.source}`);
      console.log(`    unverified: ${r.unverified}`);
    } else {
      console.log(`✓ ${c.source}`);
    }
  }
  const n = parsed.checks.length;
  if (failed) { console.log(`\n${failed} of ${n} production checks failed${unverified ? `, ${unverified} unverified` : ''}`); return 1; }
  if (unverified) { console.log(`\n${unverified} of ${n} production checks could not be verified (not failures)`); return 2; }
  console.log(`\nAll ${n} production checks passed`);
  return 0;
}

main().then((code) => process.exit(code), (e) => { console.error(`✗ ${(e as Error).message}`); process.exit(2); });

/**
 * SHA-guarded sequential merge of an already-approved batch. Gating and order live in src/lib/release/merge-batch.ts
 * (unit-tested); this file wires GitHub and one HTTP check to them.
 *
 *   npx tsx scripts/release/merge-batch.ts 2984:<40-char sha> 2985:<40-char sha>          # dry run (the default)
 *   npx tsx scripts/release/merge-batch.ts 2984:<40-char sha> 2985:<40-char sha> --go     # merge
 *
 * Only the release controller runs it, with pairs Eric approved per PR (rule 15). It does not decide approval.
 * For each pair, in order: wait for main's Vercel build = success; require head == SHA, not draft, no auto-merge,
 * mergeable_state clean, newest non-skipped verify = success; then merge with that sha and merge_method=merge.
 * Skips a PR that fails a gate. GitHub's stacked-PR 403 → "merge in the GitHub UI", continue. Any other merge error
 * stops the batch. After the last merge: wait for the final main build, then GET getmindy.ai expecting 200.
 *
 * It calls only GitHub's API and getmindy.ai. It never runs vercel, and never touches env vars, flags or migrations.
 * Exit codes: 0 everything merged (or would merge) and the site answered 200 · 1 anything else (read the report).
 */
import { execFileSync } from 'node:child_process';
import { exitCode, parsePairs, runMergeBatch, type MergeBatchDeps, type MergeResult, type PrState } from '../../src/lib/release/merge-batch';
import { newestVerify } from '../../src/lib/release/train';
import { REPO, getSettled, gh, sleep } from './lib/production';

const SITE = 'https://getmindy.ai/';

function ghPut(path: string, fields: string[]): { ok: true; body: string } | { ok: false; status: number | null; message: string } {
  try {
    const args = ['api', '-X', 'PUT', '-i', path];
    for (const f of fields) args.push('-f', f);
    const out = execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, body: out.slice(out.indexOf('\n{') + 1) };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string };
    const raw = err.stdout || '';
    const status = Number(/^HTTP\/\S+ (\d{3})/m.exec(raw)?.[1]) || null;
    let message = err.stderr || err.message;
    try { message = (JSON.parse(raw.slice(raw.indexOf('{'))) as { message?: string }).message || message; } catch { /* keep stderr */ }
    return { ok: false, status, message: String(message).split('\n')[0]! };
  }
}

const deps: MergeBatchDeps = {
  async getPr(n) {
    const p = await gh<{ number: number; state: 'open' | 'closed'; merged: boolean; draft: boolean; head: { sha: string }; mergeable_state: string; auto_merge: unknown }>(`repos/${REPO}/pulls/${n}`);
    const s: PrState = { number: p.number, state: p.state, merged: p.merged, draft: p.draft, headSha: p.head.sha, mergeableState: p.mergeable_state, autoMergeArmed: p.auto_merge != null };
    return s;
  },
  async verify(sha) {
    const r = await gh<{ check_runs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null }> }>(`repos/${REPO}/commits/${sha}/check-runs?check_name=verify&per_page=50`);
    return newestVerify(r.check_runs);
  },
  async mainDeploy() {
    const s = await gh<{ sha: string; statuses: Array<{ context: string; state: string; updated_at: string }> }>(`repos/${REPO}/commits/main/status`);
    const v = s.statuses.filter((x) => x.context === 'Vercel').sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
    const state = !v ? 'missing' : v.state === 'success' ? 'success' : v.state === 'pending' ? 'pending' : 'failure';
    return { sha: s.sha, state };
  },
  async merge(n, sha): Promise<MergeResult> {
    const r = ghPut(`repos/${REPO}/pulls/${n}/merge`, [`sha=${sha}`, 'merge_method=merge']);
    if (r.ok) {
      try { return { kind: 'merged', mergeSha: (JSON.parse(r.body) as { sha: string }).sha }; } catch { return { kind: 'error', message: 'merged, but the response had no merge sha' }; }
    }
    if (r.status === 403 && /stack/i.test(r.message)) return { kind: 'stacked' };
    return { kind: 'error', message: r.status ? `HTTP ${r.status}: ${r.message}` : r.message };
  },
  async siteStatus() {
    try { return (await getSettled(SITE)).status; } catch { return 'error'; }
  },
  sleep: async (ms) => { await sleep(ms); },
  log: (line) => console.log(line),
};

async function main() {
  const args = process.argv.slice(2);
  const pairs = parsePairs(args.filter((a) => !a.startsWith('--')));
  const go = args.includes('--go');
  console.log(`${go ? 'MERGING' : 'DRY RUN'}: ${pairs.map((p) => `#${p.number}@${p.sha.slice(0, 9)}`).join(' → ')}`);
  const report = await runMergeBatch(pairs, deps, { go: args.includes('--go') });
  console.log('\n' + JSON.stringify(report, null, 2));
  process.exit(exitCode(report));
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });

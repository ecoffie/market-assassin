/**
 * SHA-guarded sequential merge of an already-approved batch. Gating and order live in src/lib/release/merge-batch.ts
 * (unit-tested); this file wires GitHub and one HTTP check to them.
 *
 *   npx tsx scripts/release/merge-batch.ts 2984:<sha>:MEDIUM 2985:<sha>:LOW \
 *     --eric-ok 2984:<sha> --eric-ok 2985:<sha>                         # dry run (the default)
 *   … the same … --go                                                   # merge
 *
 * The rule 15 per-PR path: the operator records Eric's OK per PR at each full SHA with --eric-ok (echoed in the
 * report and the log). It is NOT the LOW/MEDIUM self-merge path (that is scripts/release/train.ts --approved-by
 * reviewer). Tier = the higher of the declared TIER and classifyRisk() on the changed files; a HIGH PR runs alone
 * (a batch containing one is refused before any merge) and needs Reviewer A AND Reviewer B APPROVED at that SHA;
 * LOW/MEDIUM need one independent APPROVED (Reviewer A, Reviewer B or Release Bay) at that SHA.
 * For each pair, in order: wait for main's Vercel build = success; require head == SHA, not draft, no auto-merge,
 * mergeable_state clean (`unstable`, a failing non-required check, is refused too), newest non-skipped verify =
 * success, then the approvals; then merge with that sha and merge_method=merge.
 * Skips a PR that fails a gate. GitHub's stacked-PR 403 → "merge in the GitHub UI" at the same SHA with the same
 * approvals, continue. Any other merge error stops the batch. After the last merge: wait for the final main build,
 * then GET getmindy.ai expecting 200.
 *
 * It calls only GitHub's API and getmindy.ai. It never runs vercel, and never touches env vars, flags or migrations.
 * Exit codes: 0 everything merged (or would merge) and the site answered 200 · 1 anything else (read the report).
 */
import { execFileSync } from 'node:child_process';
import { exitCode, parseEricOk, parsePairs, runMergeBatch, type MergeBatchDeps, type MergeResult, type PrState, type ReviewComment, type ReviewerLabel } from '../../src/lib/release/merge-batch';
import type { ChangedFile } from '../../src/lib/release/risk-tier';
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
    const p = await gh<{ number: number; state: 'open' | 'closed'; merged: boolean; draft: boolean; head: { sha: string }; mergeable_state: string; auto_merge: unknown; body: string | null }>(`repos/${REPO}/pulls/${n}`);
    // Every session posts as one GitHub account, so the author is read from the PR body's **Author:** line, if any.
    const author = /^\*\*Author:\*\*\s*(Reviewer A|Reviewer B|Release Bay)\b/m.exec(p.body ?? '')?.[1] as ReviewerLabel | undefined;
    const s: PrState = { number: p.number, state: p.state, merged: p.merged, draft: p.draft, headSha: p.head.sha, mergeableState: p.mergeable_state, autoMergeArmed: p.auto_merge != null, authorLabel: author ?? null };
    return s;
  },
  async verify(sha) {
    const r = await gh<{ check_runs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; app?: { id?: number } | null }> }>(`repos/${REPO}/commits/${sha}/check-runs?check_name=verify&per_page=50`);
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
  async changedFiles(n) {
    const out: ChangedFile[] = [];
    for (let page = 1; page <= 30; page++) {
      const files = await gh<Array<{ filename: string; status: string; patch?: string }>>(`repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`);
      out.push(...files.map((f) => ({ filename: f.filename, status: f.status, patch: f.patch })));
      if (files.length < 100) break;
    }
    return out;
  },
  async reviews(n) {
    const out: ReviewComment[] = [];
    for (let page = 1; page <= 20; page++) {
      const cs = await gh<Array<{ body: string | null; created_at: string; author_association: string; user: { login: string } | null }>>(`repos/${REPO}/issues/${n}/comments?per_page=100&page=${page}`);
      out.push(...cs.map((c) => ({ body: c.body ?? '', createdAt: c.created_at, authorAssociation: c.author_association, author: c.user?.login ?? '?' })));
      if (cs.length < 100) break;
    }
    return out;
  },
  async siteStatus() {
    try { return (await getSettled(SITE)).status; } catch { return 'error'; }
  },
  sleep: async (ms) => { await sleep(ms); },
  log: (line) => console.log(line),
};

async function main() {
  const args = process.argv.slice(2);
  const okValues: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--eric-ok') { const v = args[++i]; if (!v) throw new Error('--eric-ok needs N:SHA'); okValues.push(v); }
    else if (args[i]!.startsWith('--eric-ok=')) okValues.push(args[i]!.slice('--eric-ok='.length));
    else if (!args[i]!.startsWith('--')) positional.push(args[i]!);
  }
  const pairs = parsePairs(positional);
  const ericOk = parseEricOk(okValues);
  const go = args.includes('--go');
  console.log(`${go ? 'MERGING' : 'DRY RUN'}: ${pairs.map((p) => `#${p.number}@${p.sha.slice(0, 9)}:${p.tier}`).join(' → ')}`);
  console.log(`Eric's OK attested by the operator: ${ericOk.length ? ericOk.join(' ') : '(none)'}`);
  const report = await runMergeBatch(pairs, deps, { go: args.includes('--go'), ericOk });
  console.log('\n' + JSON.stringify(report, null, 2));
  process.exit(exitCode(report));
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });

/**
 * In-app reproduction runner (docs/benchmarks/inapp-repro/PLAN.md): asks V1–V8 + B1–B7 through the real chat route on
 * ONE preview deployment as two internal test accounts, H (on ASK_MINDY_HARNESS_ALLOWLIST: Haiku + harness v2) and
 * O (research mode as today), and writes the files scripts/eval/mcp-arm/grade-pooled.mts reads:
 *   <out>/H/<id>.r<n>.json, <out>/O/<id>.r<n>.json, <out>/manifest.json
 *
 * Usage (repo root, Eric's local session; paid and credentialed):
 *   npx tsx --tsconfig tsconfig.json scripts/eval/inapp-arm/run.mts \
 *     --host https://market-assassin-<hash>-….vercel.app --sha <40-char commit> \
 *     --token-file-h <0600 file> --token-file-o <0600 file> --runs 1 --out docs/benchmarks/runs/<date>/inapp-arm \
 *     [--only V1,B3] [--retry-failed] [--bypass <token>|VERCEL_PROTECTION_BYPASS]
 * Behind a proxy (cloud sessions), Node's fetch needs NODE_USE_ENV_PROXY=1 to reach GitHub and the preview.
 * Accounts: ~/.config/mindy-evals/inapp-accounts.txt (line 1 = H, line 2 = O; internal or "# support-test" only).
 * Addresses and tokens are never printed or written; files name the arms H/O only.
 *
 * Stops before any paid call on: a production host, a branch alias, an unverifiable or different commit, a token file
 * that is not 0600, or an account list that is not exactly two allowed accounts. Stops mid-run on a provider quota
 * failure, an arm changing model, or both arms answering on one model. An existing turn file is never overwritten, except
 * a FAILED one with --retry-failed (a retry is always an explicit, separate invocation, never silent).
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { askChat, isProviderQuotaFailure } from '../../../src/lib/chat/eval/chat-client';
import { readTokenFile } from '../../../src/lib/evals/cli-args';
import { loadEvalAccounts } from '../../../src/lib/evals/eval-accounts';
import { deployedShaFor } from '../../../src/lib/evals/deployed-sha';
import { turnRecord, turnOrder, armModelProblem, preflightHost, type Arm } from '../../../src/lib/evals/inapp-arm';

const argv = process.argv.slice(2);
const arg = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const die = (msg: string, code = 2): never => { console.error(`inapp-arm: ${msg}`); process.exit(code); };

const host = arg('host') ?? die('--host is required');
const sha = arg('sha');
const out = arg('out') ?? die('--out is required');
const runs = (arg('runs', '1,2,3') as string).split(',').map((r) => Number(r.trim()));
if (!runs.length || runs.some((r) => !Number.isInteger(r) || r < 1)) die('--runs must be whole numbers ≥ 1, e.g. 1 or 1,2,3');
const only = arg('only')?.split(',').map((s) => s.trim()).filter(Boolean);
const bypass = arg('bypass', process.env.VERCEL_PROTECTION_BYPASS);
const retryFailed = argv.includes('--retry-failed');

const tokens: Record<Arm, string> = { H: '', O: '' };
for (const arm of ['H', 'O'] as const) {
  const path = arg(`token-file-${arm.toLowerCase()}`) ?? die(`--token-file-${arm.toLowerCase()} is required`);
  const t = readTokenFile(path);
  if ('error' in t) die(t.error);
  else tokens[arm] = t.token;
}
let accounts: string[] = [];
try { accounts = loadEvalAccounts('inapp'); } catch (e) { die((e as Error).message); }
if (accounts.length !== 2) die(`the inapp account list must hold exactly 2 accounts (line 1 = H, line 2 = O); it holds ${accounts.length}`);
const email: Record<Arm, string> = { H: accounts[0], O: accounts[1] };

const ROOT = process.cwd();
const FROZEN = join(ROOT, 'docs/benchmarks/harness/frozen-v2-2026-12-11.json');
const BFIX = join(ROOT, 'tests/fixtures/claude-mcp-baseline');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const frozenText = readFileSync(FROZEN, 'utf8');
const bText = readFileSync(join(BFIX, 'prompts.json'), 'utf8');
const ruleText = readFileSync(join(ROOT, 'docs/benchmarks/inapp-repro/pass-rule.json'), 'utf8');
type Q = { id: string; prompt: string; attachments?: string[] };
const questions: Q[] = [
  ...(JSON.parse(frozenText).held_out_questions as Q[]),
  ...(JSON.parse(bText).prompts as Q[]).filter((p) => /^B[1-7]$/.test(p.id)),
].filter((q) => !only || only.includes(q.id));
if (!questions.length) die('no questions selected');

async function main() {
  const resolved = await deployedShaFor(host, { token: process.env.GITHUB_TOKEN ?? null, perEnvironment: 30 });
  const refused = preflightHost(host, sha, resolved);
  if (refused) die(refused);
  for (const arm of ['H', 'O'] as const) mkdirSync(join(out, arm), { recursive: true });

  const manifestPath = join(out, 'manifest.json');
  const prev = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
  if (prev && (prev.deployment?.sha !== sha || prev.deployment?.host !== new URL(host).origin)) {
    die(`${manifestPath} was written for another deployment (${prev.deployment?.sha}); a run directory holds one deployment only`);
  }
  const seen: Partial<Record<Arm, string>> = prev?.models_seen ?? {};
  const writeManifest = () => writeFileSync(manifestPath, JSON.stringify({
    plan: 'docs/benchmarks/inapp-repro/PLAN.md',
    deployment: { host: new URL(host).origin, sha },
    arms: { H: 'account_1 (harness allowlist)', O: 'account_2 (research mode as today)' },
    models_seen: seen,
    sha256: { frozen_v2: sha256(frozenText), b_prompts: sha256(bText), pass_rule: sha256(ruleText) },
    runs_requested: [...new Set<number>([...(prev?.runs_requested ?? []), ...runs])].sort((a, b) => a - b),
  }, null, 2) + '\n');
  writeManifest();

  for (const { run, promptId, arm } of turnOrder(questions.map((q) => q.id), runs)) {
    const file = join(out, arm, `${promptId}.r${run}.json`);
    if (existsSync(file)) {
      const failed = !!JSON.parse(readFileSync(file, 'utf8')).error;
      if (!failed || !retryFailed) { console.log(`skip ${arm} ${promptId} r${run} (${failed ? 'failed earlier; --retry-failed to ask again' : 'exists'})`); continue; }
      console.log(`retry ${arm} ${promptId} r${run} (failed earlier)`);
    }
    const q = questions.find((x) => x.id === promptId)!;
    const attachments = (q.attachments ?? []).map((a) => ({ name: basename(a), text: readFileSync(join(BFIX, a), 'utf8') }));
    const turn = await askChat({
      host: new URL(host).origin, email: email[arm], token: tokens[arm], message: q.prompt, sessionId: randomUUID(),
      surface: 'app', attachments, timeoutMs: 300_000,
      extraHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
    });
    const rec = turnRecord({ arm, promptId, run, turn, host: new URL(host).origin, sha: sha! });
    writeFileSync(file, JSON.stringify(rec, null, 2) + '\n');
    console.log(`${arm} ${promptId} r${run}: ${rec.error ? `FAILED ${rec.error.slice(0, 80)}` : 'ok'} · model ${rec.model ?? 'unknown'} · $${rec.cost_usd ?? 'unknown'} · ${rec.seconds ?? '?'}s · tools ${rec.tool_calls.length} (truncated ${rec.truncated_evidence})`);
    if (isProviderQuotaFailure(turn.error)) die('provider quota exhausted; stopping (add credit, then re-run: existing files are kept)', 3);
    // The first answered turn of each arm must succeed with a reported model: a wrong token, a blocked host, research
    // mode off or ASK_MINDY_TRACE_EVENTS off would otherwise fail (or go unpriced) on every one of the 90 turns.
    if (!seen[arm] && (rec.error || !rec.model)) die(`the first ${arm} turn ${rec.error ? `failed (${rec.error.slice(0, 120)})` : 'reported no model: is ASK_MINDY_TRACE_EVENTS on for this preview?'}; stopping before the rest of the run`, 3);
    const problem = armModelProblem(seen, rec);
    if (problem) die(`${problem}; stopping (this run directory is void for the comparison)`, 3);
    if (rec.model && !seen[arm]) { seen[arm] = rec.model; writeManifest(); }
  }
  console.log(`done: ${out}. Grade with scripts/eval/mcp-arm/grade-pooled.mts (PLAN.md §7).`);
}

main().catch((e) => die(`unexpected: ${(e as Error).message}`, 1));

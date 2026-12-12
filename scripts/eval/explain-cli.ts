/**
 * `npm run eval -- --explain <suite>:<case>` (Q15). Reads evals/history/<suite>.jsonl (Q14), finds the last run where
 * the case passed and the first later run where it failed, diffs their fingerprints (Q13) and, when several things
 * changed, re-runs the case with each change applied alone to isolate the cause (src/lib/evals/explain.ts).
 *
 * What the runner can apply alone at run time: the config (a different staging config, which carries the model and
 * its staging values) and runs per case. Everything that lives in code (the commit, a dirty tree, prompt text, the
 * tool list, the case set) cannot be re-applied from a hash: it is reported as not isolatable, with a bisect range.
 *
 * Re-runs use the CURRENT checkout. They are only meaningful when it matches the passing run's code, so a re-run is
 * refused (not isolatable) unless this checkout's SHA equals the passing run's. Model suites need the same flags as a
 * normal run (--host, --email, --token, --budget-usd); re-run rows are written with --no-history semantics.
 */
import { numberFlag } from '../../src/lib/evals/cli-args';
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { EvalCase, Suite } from '../../src/lib/evals/types';
import { runSuite, spendTracker, suiteRunFingerprint } from '../../src/lib/evals/harness';
import { readHistory, historyPath, historyRow } from '../../src/lib/evals/history';
import { findFlip, diffFingerprints, isolateCause, explainMarkdown, type Change } from '../../src/lib/evals/explain';

export async function runExplain(target: string, registry: Record<string, () => Suite<EvalCase>>, argv: string[]): Promise<number> {
  const i = target.indexOf(':');
  if (i <= 0) { console.error('--explain needs <suite>:<case>, e.g. ask-mindy:r10:R1'); return 2; }
  const suiteName = target.slice(0, i);
  const caseId = target.slice(i + 1);
  // A suite outside the registry (e.g. `ask-mindy-eval`, written by the standalone runner) is explained from its history
  // alone: the diff and a single-change cause, but no re-runs.
  if (!/^[a-z0-9][a-z0-9-]*$/.test(suiteName)) { console.error('--explain: invalid suite name'); return 2; }
  const make = registry[suiteName] ?? null;

  const rows = readHistory(historyPath(process.cwd(), suiteName));
  if (!rows.length) { console.error(`no history for ${suiteName} (evals/history/${suiteName}.jsonl): run the suite first`); return 3; }
  const flip = findFlip(rows, caseId);
  if (!flip) { console.log(`${suiteName}:${caseId}: no pass → fail flip in ${rows.length} recorded run(s).`); return 3; }
  const changes = diffFingerprints(flip.lastPass.fingerprint, flip.firstFail.fingerprint);

  const args: Record<string, string | undefined> = {};
  argv.forEach((a, k) => { if (a.startsWith('--')) args[a.slice(2)] = argv[k + 1] && !argv[k + 1].startsWith('--') ? argv[k + 1] : 'true'; });
  args.token ??= process.env.MI_AUTH_TOKEN;
  let headSha: string | null = null;
  try { headSha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { headSha = null; }
  let headDirty: boolean | null = null;
  try { headDirty = execSync('git status --porcelain --untracked-files=no', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().length > 0; } catch { headDirty = null; }
  const suite = make ? make() : null;
  const passFp = flip.lastPass.fingerprint;
  const failFp = flip.firstFail.fingerprint;
  const b = numberFlag(argv, 'budget-usd', { fallback: 0, min: 0 });
  if ('error' in b) { console.error(b.error); return 2; }
  const budget = b.value!;
  const spend = spendTracker(suite?.kind ?? 'deterministic', budget);

  const runner = async (c: Change): Promise<boolean | null> => {
    if (!suite) return null; // history-only suite: no re-runs
    // Only on the passing run's code, CLEAN: otherwise "this change alone" would also carry every code change since,
    // or an uncommitted edit.
    if (!passFp?.git_sha || headSha !== passFp.git_sha || headDirty !== false) return null;
    // …and the passing run itself must have come from a clean tree (its uncommitted edits cannot be reproduced).
    if (passFp.git_dirty !== false) return null;
    if (suite.kind === 'model' && !(budget > 0)) return null;
    // The replay's own settings (preview host, judge, budget…) must equal the passing run's, so the ONE applied
    // change is the only difference. Compared in history form (hashes), the way the runs were recorded.
    const replaySettings = historyRow({
      suite: suite.name, kind: suite.kind, config: flip.lastPass.config, sha: headSha, at: new Date().toISOString(), runs_per_case: flip.lastPass.runs_per_case, stopped: null, results: [],
      fingerprint: suiteRunFingerprint(suite, { config: flip.lastPass.config === '[set]' ? null : flip.lastPass.config, outDir: tmpdir(), args, ...spend }, { git: { sha: headSha, dirty: headDirty }, only: new Set([caseId]), runs: flip.lastPass.runs_per_case, budgetUsd: budget }),
    }).fingerprint?.settings ?? null;
    if (JSON.stringify(replaySettings) !== JSON.stringify(passFp.settings ?? null)) return null;
    // Start from the passing run's inputs, then apply exactly one change.
    let config: string | null = flip.lastPass.config === '[set]' ? null : flip.lastPass.config;
    let runs = flip.lastPass.runs_per_case;
    // Only a config SWITCH can be re-applied at run time; a same-named config whose value changed is a code edit.
    if (c.kind === 'config') {
      const next = flip.firstFail.config;
      if (!next || next === '[set]') return null; // the failing config's name was not publishable: cannot re-apply it
      config = next;
    } else if (c.kind === 'setting' && c.key === 'runs_per_case' && typeof c.after === 'number') {
      runs = c.after;
    } else {
      return null; // commit, dirty tree, prompt text, tools, case set: live in code, not re-appliable from a hash
    }
    const run = await runSuite(suite, { config, outDir: mkdtempSync(join(tmpdir(), 'eval-explain-')), args, ...spend }, { runs, only: new Set([caseId]) });
    const r = run.results.find((x) => x.id === caseId);
    return r ? r.pass : null;
  };

  const iso = await isolateCause(changes, runner);
  console.log(explainMarkdown(suiteName, caseId, flip, changes, iso));
  if (iso.method === 'inconclusive') {
    if (!suite) console.log(`\n(${suiteName} is explained from history only: no re-runs)`);
    else if (failFp && passFp && (headSha !== passFp.git_sha || headDirty !== false)) console.log(`\n(re-runs need a CLEAN checkout at the passing run's commit ${passFp.git_sha?.slice(0, 12) ?? 'unknown'}; HEAD is ${headSha?.slice(0, 12) ?? 'unknown'}${headDirty ? ' (dirty)' : ''})`);
  }
  return 0;
}

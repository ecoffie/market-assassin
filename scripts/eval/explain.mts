/**
 * `npm run eval -- --explain <suite>:<case> [--config <name>] [--isolate] [--budget-usd N] [...suite args]` (Q15).
 *
 * Reads evals/history/<suite>.jsonl, finds the case's last passing run and the first failing run after it (same
 * config), prints every input that changed between their fingerprints, and with --isolate re-runs the case at the
 * failing commit once per single change, each time with ONLY that file reverted to the passing commit, in a
 * throwaway worktree. A change whose revert turns the case back to a pass is named as the cause.
 *
 * Re-runs never write history (--no-history) and never touch this checkout. A model suite costs money per re-run:
 * --isolate on one requires --budget-usd, which is passed to every re-run. A failing run recorded on a dirty tree
 * cannot be reproduced exactly; that is said, not hidden.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { historyPath, readHistory } from '../../src/lib/evals/history';
import { describeChange, diffFingerprints, findTransition, isolationCandidates, type Change } from '../../src/lib/evals/explain';

const git = (args: string[], cwd = process.cwd()) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export async function explain(argv: string[]): Promise<number> {
  const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined; };
  const target = arg('explain');
  if (!target || !target.includes(':')) { console.error('usage: npm run eval -- --explain <suite>:<case> [--config <name>] [--isolate]'); return 2; }
  const suite = target.slice(0, target.indexOf(':'));
  const caseId = target.slice(target.indexOf(':') + 1);
  const hp = historyPath(process.cwd(), suite);
  const { entries, bad } = readHistory(hp);
  if (bad.length) console.warn(`WARNING: ${bad.length} unreadable history line(s) in ${hp}: ${bad.join(', ')}`);
  if (!entries.length) { console.error(`no history at ${hp}: run the suite first (every run appends a line)`); return 2; }

  const config = argv.includes('--config') ? (arg('config') ?? null) : undefined;
  const t = findTransition(entries, caseId, config);
  console.log(`\n${suite}:${caseId}: ${t.runsWithCase} run(s) in history${config !== undefined ? ` for config ${config ?? 'default'}` : ''}`);
  if (!t.firstFail) { console.log('No failing run recorded for this case: nothing to explain.'); return 0; }
  if (!t.lastPass) { console.log(`It has failed since its first recorded run (${t.firstFail.entry.at}): there is no passing run to compare with.`); return 1; }
  const newest = entries.filter((e) => e.cases.some((c) => c.id === caseId) && e.config === t.firstFail!.entry.config).at(-1)!;
  const newestPass = newest.cases.find((c) => c.id === caseId)!.pass;
  console.log(`last pass  ${t.lastPass.entry.at}  sha ${t.lastPass.entry.fingerprint?.git.sha?.slice(0, 8) ?? '?'}  fingerprint ${t.lastPass.entry.fingerprint?.id ?? '–'}`);
  console.log(`first fail ${t.firstFail.entry.at}  sha ${t.firstFail.entry.fingerprint?.git.sha?.slice(0, 8) ?? '?'}  fingerprint ${t.firstFail.entry.fingerprint?.id ?? '–'}`);
  if (t.ungradedBetween) console.log(`(${t.ungradedBetween} ungraded run(s) in between: neither pass nor fail)`);
  console.log(`newest run: ${newestPass === true ? 'PASSES again' : newestPass === false ? 'still fails' : 'ungraded'}`);

  const changes = diffFingerprints(t.lastPass.entry.fingerprint, t.firstFail.entry.fingerprint, caseId);
  if (changes === null) { console.log('\nOne of the two runs has no fingerprint (recorded before Q13): cannot diff inputs.'); return 1; }
  console.log(`\nWhat changed (${changes.length}):`);
  if (!changes.length) console.log('  nothing in the fingerprint: same inputs, different result. Suspect nondeterminism (model sampling, live data, time).');
  for (const c of changes) console.log(`  - ${describeChange(c)}`);

  const passSha = t.lastPass.entry.fingerprint!.git.sha;
  const failSha = t.firstFail.entry.fingerprint!.git.sha;
  let between: string[] = [];
  if (passSha && failSha && passSha !== failSha) {
    try { between = git(['diff', '--name-only', passSha, failSha]).split('\n').filter(Boolean); }
    catch { console.log(`\n(cannot diff ${passSha.slice(0, 8)}..${failSha.slice(0, 8)} here: fetch both commits to list the files between them)`); }
    if (between.length) console.log(`\n${between.length} file(s) changed between the two commits.`);
  }
  const cand = isolationCandidates(changes, between);
  const unrevertable = changes.filter((c) => ['config', 'models_declared', 'models_observed', 'dirty', 'tools'].includes(c.kind));
  if (unrevertable.length) console.log(`Not isolatable by reverting a file: ${unrevertable.map((c) => c.kind).join(', ')} (re-run with the passing --config / model to test those).`);
  console.log(`Isolation candidates (${cand.files.length}${cand.capped ? ', capped' : ''}): ${cand.files.join(', ') || 'none'}`);

  if (!argv.includes('--isolate')) { if (cand.files.length) console.log('\nRe-run with --isolate to revert each candidate alone at the failing commit.'); return 0; }
  return isolate({ suite, caseId, config: t.firstFail.entry.config, kind: t.firstFail.entry.kind, passSha, failSha, dirty: !!t.firstFail.entry.fingerprint?.git.dirty, files: cand.files, argv, changes });
}

async function isolate(o: { suite: string; caseId: string; config: string | null; kind: string; passSha: string | null; failSha: string | null; dirty: boolean; files: string[]; argv: string[]; changes: Change[] }): Promise<number> {
  if (!o.passSha || !o.failSha || o.passSha === o.failSha) { console.log('\n--isolate needs two different commits; this transition has none to revert between.'); return 1; }
  if (o.kind === 'model' && !o.argv.includes('--budget-usd')) { console.error('\n--isolate on a model suite costs money per re-run: pass --budget-usd'); return 2; }
  if (o.dirty) console.log('\nWARNING: the failing run was recorded on a DIRTY tree; the failing commit may not reproduce it.');
  // Suite args (host, email, token, budget...) pass through to every re-run; the explain flags do not.
  const drop = new Set(['--explain', '--isolate', '--config', '--suite', '--only', '--out']);
  const pass: string[] = [];
  for (let i = 0; i < o.argv.length; i++) {
    if (drop.has(o.argv[i])) { if (o.argv[i + 1] && !o.argv[i + 1].startsWith('--')) i++; continue; }
    pass.push(o.argv[i]);
  }
  const root = process.cwd();
  const wt = mkdtempSync(join(tmpdir(), 'eval-isolate-'));
  rmSync(wt, { recursive: true, force: true });
  git(['worktree', 'add', '--detach', wt, o.failSha]);
  try {
    if (existsSync(join(root, 'node_modules'))) symlinkSync(realpathSync(join(root, 'node_modules')), join(wt, 'node_modules'));
    const runOnce = (label: string): boolean | null => {
      const out = mkdtempSync(join(tmpdir(), 'eval-isolate-out-'));
      const r = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.json', 'scripts/eval/run.mts', '--suite', o.suite, '--only', o.caseId, '--no-history', '--out', out,
        ...(o.config ? ['--config', o.config] : []), ...pass], { cwd: wt, encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) as NodeJS.ProcessEnv });
      const file = readdirSync(out).find((f) => f.startsWith('run-'));
      const res = file ? (JSON.parse(readFileSync(join(out, file), 'utf8')).results ?? []).find((x: { id: string }) => x.id === o.caseId) : null;
      const p: boolean | null = res ? res.pass : null;
      console.log(`  ${p === true ? 'PASS' : p === false ? 'fail' : 'ungraded'}  ${label}${p === null && r.status ? ` (exit ${r.status})` : ''}`);
      rmSync(out, { recursive: true, force: true });
      return p;
    };
    console.log(`\nIsolating at ${o.failSha.slice(0, 8)} (worktree ${wt}):`);
    const base = runOnce('failing commit, unchanged');
    if (base !== false) { console.log('The failure does not reproduce at the failing commit: flaky, environment- or data-dependent. Stopping.'); return 1; }
    const causes: string[] = [];
    for (const f of o.files) {
      let existed = true;
      try { git(['cat-file', '-e', `${o.passSha}:${f}`], wt); } catch { existed = false; }
      if (existed) git(['checkout', o.passSha, '--', f], wt); else rmSync(join(wt, f), { force: true });
      if (runOnce(`revert ${f}${existed ? '' : ' (absent at the passing commit: removed)'}`) === true) causes.push(f);
      git(['checkout', o.failSha, '--', '.'], wt);
      git(['clean', '-fdq', '--exclude=node_modules'], wt);
    }
    console.log(causes.length
      ? `\nCAUSE: reverting ${causes.join(' or ')} alone turns ${o.caseId} back to a pass.`
      : '\nNo single revert restores the pass: the cause is a combination of changes, or outside the reverted files (config, model, data).');
    return causes.length ? 0 : 1;
  } finally {
    try { git(['worktree', 'remove', '--force', wt]); } catch { rmSync(wt, { recursive: true, force: true }); }
  }
}

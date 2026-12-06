#!/usr/bin/env node
/**
 * Pre-push gate: which unit tests a push must run (Eric, "go on the lighter gate", 2026-12-05).
 * Policy and measurements: docs/agents/prepush-gate.md.
 *
 *   node scripts/prepush-scope.mjs --out <file>      # writes the vitest arguments, one per line; prints a summary
 *   node scripts/prepush-scope.mjs --self-test
 *
 * The PR's own changes are scoped against the merge base with origin/main (so merging main does not widen it), plus
 * uncommitted tracked edits (the gate tests the working tree). The selected tests are the union of:
 *   1. the changed source files, for `vitest related` (the import graph);
 *   2. SOURCE-TEXT tests that name a changed file. About a third of the suite reads source with readFileSync, which
 *      the import graph cannot see. A test is selected when it contains the changed file's repo path, its path under
 *      src/, its last two path segments, or a distinctive basename (all without extension);
 *   3. tests that live in the same directory as a changed file (they usually read './x.ts');
 *   4. changed test files themselves.
 * GATE_BASE_REF overrides origin/main ONLY together with GATE_REPLAY_EVAL=1 (the gate's own replay eval); set alone it
 * forces the FULL suite, so it can never narrow a real push to nothing.
 * A DELETED source file (outside tests and docs) also forces the full suite: nothing can import it any more, so the
 * import graph cannot say what it broke.
 * FULL suite instead when: GATE_FULL=1; origin/main is unknown; config, package, lockfile, test setup or the gate's
 * own files changed; or the diff is too large to scope (> MAX_SCOPED_FILES).
 * Output never claims "nothing to test" from an error: any git failure falls back to the full suite.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MAX_SCOPED_FILES = 300;

/** A change to any of these can affect every test: run the full suite. */
export const FULL_SUITE_PATTERNS = [
  /^package(-lock)?\.json$/, /^vitest(\.[a-z-]+)?\.config\.[cm]?[jt]s$/, /^tsconfig[^/]*\.json$/, /^\.nvmrc$/,
  /^src\/test\//, /^tests\/setup\//, /^\.githooks\//, /^scripts\/prepush-scope\.mjs$/, /^scripts\/gate-cache\.mjs$/,
  /^next\.config\.[cm]?[jt]s$/, /^postcss\.config/, /^tailwind\.config/,
];

const TEST_FILE = /(^tests\/unit\/.*\.test\.[cm]?tsx?$)|(\.(unit|seam|e2e|concurrent|race|shared-registry)\.test\.tsx?$)/;
const GENERIC_BASENAMES = new Set(['route', 'index', 'page', 'layout', 'types', 'type', 'utils', 'util', 'config', 'client', 'server',
  'constants', 'helpers', 'schema', 'store', 'main', 'app', 'data', 'api', 'test', 'setup']);

export const isTestFile = (f) => TEST_FILE.test(f);
export const needsFullSuite = (files) => files.find((f) => FULL_SUITE_PATTERNS.some((re) => re.test(f))) ?? null;

/** The strings a source-text test would contain if it reads `file`. */
export function needlesFor(file) {
  const noExt = file.replace(/\.[cm]?[jt]sx?$|\.mjs$|\.sql$|\.md$|\.json$/, '');
  const parts = noExt.split('/');
  const out = new Set([noExt]);
  if (noExt.startsWith('src/')) out.add(noExt.slice(4));
  if (parts.length >= 2) out.add(parts.slice(-2).join('/'));
  const base = parts[parts.length - 1];
  if (base.length >= 6 && !GENERIC_BASENAMES.has(base)) out.add(base);
  return [...out];
}

/** Pure selection over (changed files, test file contents). */
export function selectTests(changed, testContents) {
  const changedTests = changed.filter(isTestFile);
  const sources = changed.filter((f) => !isTestFile(f));
  const dirs = new Set(sources.map((f) => path.posix.dirname(f)));
  const needles = sources.flatMap(needlesFor);
  const sourceText = new Set();
  const sibling = new Set();
  for (const [t, body] of testContents) {
    if (dirs.has(path.posix.dirname(t))) sibling.add(t);
    else if (needles.some((n) => body.includes(n))) sourceText.add(t);
  }
  const tests = [...new Set([...changedTests, ...sibling, ...sourceText])].sort();
  return { sources, tests, counts: { changedTests: changedTests.length, sibling: sibling.size, sourceText: sourceText.size } };
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

/** A deleted file that can affect tests: code outside tests and docs. */
export const deletionNeedsFull = (deleted) => deleted.find((f) => !isTestFile(f) && /\.([cm]?[jt]sx?|json|sql)$/.test(f)) ?? null;

export function decide(env = process.env) {
  if (env.GATE_FULL === '1') return { mode: 'full', reason: 'GATE_FULL=1' };
  if (env.GATE_BASE_REF && env.GATE_REPLAY_EVAL !== '1') return { mode: 'full', reason: 'GATE_BASE_REF is set outside the replay eval (ignored; full suite)' };
  let base, changed, deleted;
  try {
    base = git('merge-base', env.GATE_BASE_REF || 'origin/main', 'HEAD');
    changed = [...new Set([...lines(git('diff', '--name-only', '--no-renames', base, 'HEAD')), ...lines(git('diff', '--name-only', '--no-renames', 'HEAD'))])].sort();
    deleted = [...new Set([...lines(git('diff', '--name-only', '--no-renames', '--diff-filter=D', base, 'HEAD')), ...lines(git('diff', '--name-only', '--no-renames', '--diff-filter=D', 'HEAD'))])];
  } catch {
    return { mode: 'full', reason: 'cannot compute the diff against origin/main' };
  }
  const gone = deletionNeedsFull(deleted);
  if (gone) return { mode: 'full', reason: `${gone} was deleted`, changed };
  const trigger = needsFullSuite(changed);
  if (trigger) return { mode: 'full', reason: `${trigger} changed`, changed };
  if (changed.length > MAX_SCOPED_FILES) return { mode: 'full', reason: `${changed.length} files changed (> ${MAX_SCOPED_FILES})`, changed };
  let testFiles;
  try { testFiles = lines(git('ls-files', 'src', 'tests/unit')).filter(isTestFile); } catch { return { mode: 'full', reason: 'cannot list test files', changed }; }
  const contents = testFiles.map((t) => [t, existsSync(t) ? readFileSync(t, 'utf8') : '']);
  const sel = selectTests(changed, contents);
  const srcArgs = sel.sources.filter((f) => existsSync(f));
  const testArgs = sel.tests.filter((f) => existsSync(f));
  return { mode: 'scoped', reason: `${changed.length} changed file(s) since ${base.slice(0, 8)}`, changed,
    args: [...srcArgs, ...testArgs], counts: { ...sel.counts, sources: srcArgs.length, tests: testArgs.length } };
}

function selfTest() {
  const errs = [];
  const check = (c, m) => { if (!c) errs.push(m); };
  check(needsFullSuite(['src/a.ts', 'package-lock.json']) === 'package-lock.json', 'lockfile → full');
  check(needsFullSuite(['vitest.config.ts']) && needsFullSuite(['vitest.live.config.ts']) && needsFullSuite(['tsconfig.json']), 'vitest/ts config → full');
  check(needsFullSuite(['tests/setup/no-network.ts']) && needsFullSuite(['src/test/no-live-bigquery.setup.ts']), 'test setup → full');
  check(needsFullSuite(['.githooks/pre-push']) && needsFullSuite(['scripts/prepush-scope.mjs']), 'gate files → full');
  check(needsFullSuite(['src/lib/x.ts', 'docs/a.md']) === null, 'ordinary source → scoped');
  check(isTestFile('src/lib/a.unit.test.ts') && isTestFile('tests/unit/b.test.ts') && isTestFile('src/mcp/decision-chain/c.seam.test.ts'), 'test file shapes');
  check(!isTestFile('src/lib/a.ts') && !isTestFile('src/lib/a.live.test.ts'), 'non-unit files are not tests');
  const n = needlesFor('src/lib/cron/cron-health.ts');
  check(n.includes('src/lib/cron/cron-health') && n.includes('lib/cron/cron-health') && n.includes('cron/cron-health') && n.includes('cron-health'), `needles ${n}`);
  check(!needlesFor('src/app/api/x/route.ts').includes('route'), 'a generic basename is not a needle on its own');
  const sel = selectTests(['src/lib/cron/cron-health.ts', 'src/lib/other/foo.unit.test.ts'], [
    ['src/lib/cron/cron-health.unit.test.ts', "import { x } from './cron-health'"], // sibling
    ['src/app/api/z/route.unit.test.ts', "readFileSync('src/lib/cron/cron-health.ts')"], // source text
    ['tests/unit/a.test.ts', 'nothing relevant'],
    ['src/lib/other/foo.unit.test.ts', ''], // changed test
  ]);
  check(sel.tests.join() === 'src/app/api/z/route.unit.test.ts,src/lib/cron/cron-health.unit.test.ts,src/lib/other/foo.unit.test.ts', `selection ${sel.tests}`);
  check(sel.sources.join() === 'src/lib/cron/cron-health.ts', 'sources feed vitest related');
  check(decide({ GATE_FULL: '1' }).mode === 'full', 'GATE_FULL=1 → full');
  const narrowed = decide({ GATE_BASE_REF: 'HEAD' });
  check(narrowed.mode === 'full' && /replay eval/.test(narrowed.reason), `GATE_BASE_REF alone → full, never an empty scope (${narrowed.reason})`);
  check(!/replay eval/.test(decide({ GATE_BASE_REF: 'HEAD', GATE_REPLAY_EVAL: '1' }).reason), 'GATE_BASE_REF is honoured inside the replay eval');
  check(deletionNeedsFull(['src/lib/a.ts']) === 'src/lib/a.ts', 'a deleted source file → full');
  check(deletionNeedsFull(['docs/a.md', 'src/lib/a.unit.test.ts']) === null, 'deleted docs/tests stay scoped');
  for (const e of errs) console.log(`  ✗ ${e}`);
  console.log(errs.length ? `prepush-scope self-test: ${errs.length} failure(s)` : 'prepush-scope self-test: ok');
  process.exit(errs.length ? 1 : 0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) selfTest();
  const out = argv[argv.indexOf('--out') + 1];
  if (!argv.includes('--out') || !out) { console.error('usage: prepush-scope.mjs --out <file> | --self-test'); process.exit(2); }
  const d = decide();
  writeFileSync(out, d.mode === 'scoped' ? d.args.join('\n') + (d.args.length ? '\n' : '') : '');
  console.log(`mode=${d.mode}`);
  console.log(`reason=${d.reason}`);
  if (d.mode === 'scoped') console.log(`selected=${d.counts.sources} source file(s) for vitest related + ${d.counts.tests} test file(s) (${d.counts.changedTests} changed, ${d.counts.sibling} sibling, ${d.counts.sourceText} source-text)`);
}

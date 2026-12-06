#!/usr/bin/env node
/**
 * Pre-push gate result cache (Eric 2026-12-05: "shouldn't we be saving some of this to cache"). docs/agents/prepush-gate.md.
 *
 *   node scripts/gate-cache.mjs key <step> <scope-file>   # prints a key, or nothing when this run must not be cached
 *   node scripts/gate-cache.mjs has <key>                 # exit 0 when a PASS is stored for the key
 *   node scripts/gate-cache.mjs put <key> <step>          # store a PASS (call only after the step passed)
 *   node scripts/gate-cache.mjs --self-test
 *
 * A key is sha256 over: the step name, the HEAD tree hash (every tracked file, including lockfile and config), the
 * Node version, and the scope file's content. It is never time-based. Nothing is cached when GATE_FULL=1 or when the
 * working tree differs from HEAD (tracked edits or untracked files), because the gate tests the working tree and
 * the tree hash would not describe it.
 * The store is this checkout's own git dir (<git-dir>/gate-cache), never shared between checkouts or machines.
 * Callers never cache the secret/PII scan, the self-tests or a GATE_FULL run.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const KEEP_ENTRIES = 200;

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** Pure key derivation. */
export function cacheKey({ step, tree, node, scope }) {
  return createHash('sha256').update(JSON.stringify(['gate-cache/v1', step, tree, node, scope])).digest('hex');
}

/** null = must not cache (with why). */
export function cacheability(env, porcelain) {
  if (env.GATE_FULL === '1') return 'GATE_FULL=1 is never cached';
  if (porcelain.trim()) return 'working tree differs from HEAD';
  return null;
}

const storeDir = () => path.join(git('rev-parse', '--absolute-git-dir'), 'gate-cache');

function prune(dir) {
  const files = readdirSync(dir).map((f) => ({ f, t: statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  for (const { f } of files.slice(KEEP_ENTRIES)) unlinkSync(path.join(dir, f));
}

function selfTest() {
  const errs = [];
  const check = (c, m) => { if (!c) errs.push(m); };
  const base = { step: 'unit', tree: 'abc', node: 'v24.0.0', scope: 'src/a.ts\n' };
  const k = cacheKey(base);
  check(k === cacheKey({ ...base }), 'same inputs → same key');
  for (const f of ['step', 'tree', 'node', 'scope']) check(k !== cacheKey({ ...base, [f]: base[f] + 'x' }), `${f} change → new key`);
  check(cacheability({ GATE_FULL: '1' }, '') !== null, 'GATE_FULL is never cached');
  check(cacheability({}, ' M src/a.ts\n') !== null, 'a dirty tree is never cached');
  check(cacheability({}, '?? new.ts\n') !== null, 'untracked files are never cached');
  check(cacheability({}, '') === null, 'a clean tree is cacheable');
  for (const e of errs) console.log(`  ✗ ${e}`);
  console.log(errs.length ? `gate-cache self-test: ${errs.length} failure(s)` : 'gate-cache self-test: ok');
  process.exit(errs.length ? 1 : 0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === '--self-test') selfTest();
    else if (cmd === 'key') {
      const why = cacheability(process.env, git('status', '--porcelain', '--untracked-files=normal'));
      if (why) { console.error(`gate-cache: not cached (${why})`); process.exit(0); }
      const scope = b && existsSync(b) ? readFileSync(b, 'utf8') : '';
      console.log(cacheKey({ step: a, tree: git('rev-parse', 'HEAD^{tree}'), node: process.version, scope }));
    } else if (cmd === 'has') {
      process.exit(a && /^[0-9a-f]{64}$/.test(a) && existsSync(path.join(storeDir(), a)) ? 0 : 1);
    } else if (cmd === 'put') {
      if (!a || !/^[0-9a-f]{64}$/.test(a)) process.exit(2);
      const dir = storeDir();
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, a), JSON.stringify({ step: b, head: git('rev-parse', 'HEAD'), node: process.version }) + '\n');
      prune(dir);
    } else { console.error('usage: gate-cache.mjs key|has|put|--self-test'); process.exit(2); }
  } catch (e) {
    // Any failure means "no cache": the caller then runs the step. Never a false PASS.
    console.error(`gate-cache: ${e.message}`);
    process.exit(cmd === 'has' ? 1 : 0);
  }
}

#!/usr/bin/env node
/**
 * Prints the `## Proof` section for a PR body: each command you pass is RUN here, on a clean, committed HEAD, and its
 * verbatim output is captured with the exit code. The merge-gate (src/lib/release/proof-gate.ts, Principle 2) fails a
 * PR whose Proof has no command with output, no exit 0, or a `Head:` stamp that is not the PR head.
 *
 *   node scripts/proof-block.mjs "npx vitest run src/lib/release" "node scripts/self-check.mjs --traps-only --committed"
 *   node scripts/proof-block.mjs --allow-fail "npx vitest run x.test.ts"   # keep a block whose command exits non-zero
 *
 * Commit first: a clean tree is required, because the stamp names the commit the output came from. After any later
 * commit (a push is a new head) run this again and paste the new block; an older block fails the gate.
 * Output longer than MAX_LINES keeps its first and last lines and says how many it dropped.
 */
import { execFileSync, spawnSync } from 'node:child_process';

const MAX_LINES = 160;
const KEEP_HEAD = 20;

const args = process.argv.slice(2);
const allowFail = args.includes('--allow-fail');
const commands = args.filter((a) => !a.startsWith('--'));
if (!commands.length) {
  console.error('usage: node scripts/proof-block.mjs [--allow-fail] "<command>" ["<command>" ...]');
  process.exit(2);
}

const git = (a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
if (git(['status', '--porcelain']) !== '') {
  console.error('✗ uncommitted changes: commit first, so the Head stamp names the commit the output came from.');
  process.exit(2);
}
const head = git(['rev-parse', 'HEAD']);

let failed = false;
const blocks = [];
for (const command of commands) {
  const r = spawnSync('bash', ['-lc', command], { encoding: 'utf8', maxBuffer: 256 << 20, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  let lines = out === '' ? [] : out.split('\n');
  if (lines.length > MAX_LINES) {
    const dropped = lines.length - MAX_LINES;
    lines = [...lines.slice(0, KEEP_HEAD), `[... ${dropped} lines omitted by proof-block.mjs ...]`, ...lines.slice(-(MAX_LINES - KEEP_HEAD))];
  }
  if (lines.length === 0) lines = ['(the command printed nothing)'];
  const code = r.status ?? 1;
  if (code !== 0) failed = true;
  blocks.push({ command, lines, code });
}

const fenceFor = (text) => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
const body = blocks.map((b) => `$ ${b.command}\n${b.lines.join('\n')}\n# exit ${b.code}`).join('\n');
const fence = fenceFor(body);
console.log(`## Proof\n\nHead: ${head}\n\n${fence}text\n${body}\n${fence}`);
if (failed && !allowFail) {
  console.error('\n✗ a command exited non-zero: the block above shows it. Fix it, commit, and run again (or pass --allow-fail to keep a failing run on purpose, e.g. "fails on main").');
  process.exit(1);
}

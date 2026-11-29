/**
 * Does a review verdict still describe the code? Compares per-file `git patch-id --verbatim` (whitespace counts) of the PR's own diff at the
 * reviewed SHA and at the current head (logic: src/lib/review/verdict-freshness.ts; practice:
 * docs/agents/pstack-practices.md, adapted from pstack, MIT © 2026 Lauren Tan).
 *
 *   npx tsx scripts/review/verdict-fresh.ts <reviewed-sha> <head-sha|PR-number> [--base origin/main]
 *
 * Exit: 0 the verdict stands (same patch, or docs/tests-only drift) · 1 code drift: re-review · 2 error.
 * Read-only: it fetches and diffs, never writes.
 */
import { execFileSync } from 'node:child_process';
import { verdictFreshness } from '../../src/lib/review/verdict-freshness';

const git = (args: string[], input?: string) => execFileSync('git', args, { encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });

function patchIds(base: string, sha: string): Map<string, string> {
  const mb = git(['merge-base', base, sha]).trim();
  const files = git(['diff', '--name-only', '--no-renames', mb, sha]).split('\n').filter(Boolean);
  const out = new Map<string, string>();
  for (const f of files) {
    const diff = git(['diff', '--no-renames', mb, sha, '--', f]);
    // A pure mode change or binary file can have an empty patch-id: fall back to the blob id at the SHA.
    const id = diff ? git(['patch-id', '--verbatim'], diff).trim().split(' ')[0] : '';
    out.set(f, id || `blob:${git(['rev-parse', `${sha}:${f}`]).trim()}`);
  }
  return out;
}

function main(): number {
  const argv = process.argv.slice(2);
  const base = argv.includes('--base') ? argv[argv.indexOf('--base') + 1]! : 'origin/main';
  const [reviewed, headArg] = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--base');
  if (!reviewed || !headArg) { console.error('usage: verdict-fresh.ts <reviewed-sha> <head-sha|PR-number> [--base origin/main]'); return 2; }
  let head = headArg;
  if (/^\d{1,6}$/.test(headArg)) head = execFileSync('gh', ['api', `repos/ecoffie/market-assassin/pulls/${headArg}`, '--jq', '.head.sha'], { encoding: 'utf8' }).trim();
  git(['fetch', '-q', 'origin', 'main']);
  for (const s of [reviewed, head]) { try { git(['cat-file', '-e', `${s}^{commit}`]); } catch { git(['fetch', '-q', 'origin', s]); } }
  const r = verdictFreshness(patchIds(base, reviewed), patchIds(base, head));
  console.log(`reviewed ${reviewed.slice(0, 9)} → head ${head.slice(0, 9)}: ${r.state}`);
  for (const d of r.drifted) console.log(`  ${d.docsOrTest ? 'docs/test' : 'CODE     '} ${d.kind.padEnd(7)} ${d.file}`);
  console.log(r.summary);
  return r.verdictStands ? 0 : 1;
}

try { process.exit(main()); } catch (e) { console.error(`✗ ${(e as Error).message.split('\n')[0]}`); process.exit(2); }

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { proofProblems } from '../../src/lib/release/proof-gate';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'proof-block.mjs');
const deps = { readFile: async () => null, changedBetween: async () => null };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'proof-block-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}
const proof = (dir: string, ...args: string[]) => spawnSync('node', [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });

describe('scripts/proof-block.mjs prints the Proof section the merge-gate accepts', () => {
  it('runs each command on the clean commit and prints a stamped block the gate passes for that head', async () => {
    const { dir, git } = repo();
    const r = proof(dir, 'echo 59 tests passed', 'git rev-parse HEAD');
    const head = git('rev-parse', 'HEAD');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Head: ${head}`);
    expect(r.stdout).toMatch(/\$ echo 59 tests passed\n59 tests passed\n# exit 0/);
    expect(await proofProblems({ body: r.stdout, headSha: head, changedFiles: [] }, deps)).toEqual([]);
  });

  it('the same block fails the gate once a later commit moves the head (a stale Proof)', async () => {
    const { dir, git } = repo();
    const block = proof(dir, 'echo ok').stdout;
    writeFileSync(join(dir, 'b.txt'), 'b\n');
    git('add', '.');
    git('commit', '-q', '-m', 'next');
    const problems = await proofProblems({ body: block, headSha: git('rev-parse', 'HEAD'), changedFiles: [] }, deps);
    expect(problems.join('\n')).toMatch(/not the head/);
  });

  it('refuses a dirty tree: the stamp must name the commit the output came from', () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    const r = proof(dir, 'echo ok');
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/uncommitted changes/);
  });

  it('exits 1 on a failing command but still prints its output; --allow-fail keeps the block', () => {
    const { dir } = repo();
    const failing = proof(dir, 'echo boom; exit 3');
    expect(failing.status).toBe(1);
    expect(failing.stdout).toMatch(/boom\n# exit 3/);
    expect(proof(dir, '--allow-fail', 'echo boom; exit 3').status).toBe(0);
  });

  it('a command that prints nothing is not proof: the block says so and the gate rejects it', async () => {
    const { dir, git } = repo();
    const r = proof(dir, 'true');
    expect(r.stdout).toContain('(the command printed nothing)');
    expect((await proofProblems({ body: r.stdout, headSha: git('rev-parse', 'HEAD'), changedFiles: [] }, deps)).join('\n')).toMatch(/has no output/);
  });

  it('output that itself contains a code fence does not break the block', async () => {
    const { dir, git } = repo();
    const r = proof(dir, 'printf \'```\\ninner\\n```\\n\'');
    expect(r.stdout).toMatch(/^````text/m);
    expect(await proofProblems({ body: r.stdout, headSha: git('rev-parse', 'HEAD'), changedFiles: [] }, deps)).toEqual([]);
  });

  it('prints usage and exits 2 without a command', () => {
    const { dir } = repo();
    expect(proof(dir).status).toBe(2);
  });
});

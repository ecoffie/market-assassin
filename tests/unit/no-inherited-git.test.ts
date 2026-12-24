/**
 * A test may never write to the real repository during a push. The careless test in tests/fixtures/git-env is run by the
 * suite's own config with GIT_DIR naming a disposable repository, never this one (docs/agents/release-and-worktrees.md).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GIT_ENV_OVERRIDE_VARS, sanitizedGitEnv } from '../../src/lib/agent-tasks/git-evidence';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HOOK = readFileSync(path.join(ROOT, '.githooks/pre-push'), 'utf8');
const ENV: NodeJS.ProcessEnv = { ...sanitizedGitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

describe('a careless test under a git hook', () => {
  let dir = '';
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: ENV }).trim();
  const state = () => ({ commits: git('rev-list', '--all', '--count'), config: readFileSync(path.join(dir, '.git/config'), 'utf8') });
  const run = (extra: NodeJS.ProcessEnv) => new Promise<{ failed: boolean; out: string }>((done) => {
    const args = [path.join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'tests/fixtures/git-env/vitest.config.ts'];
    execFile(process.execPath, args, { cwd: ROOT, env: { ...ENV, ...extra } }, (error, stdout, stderr) => done({ failed: !!error, out: `${stdout}${stderr}` }));
  });
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'stand-in-repo-')));
    git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    writeFileSync(path.join(dir, 'a'), '1'); git('add', '.'); git('commit', '-qm', 'first');
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

  it('fails before it starts, and the repository GIT_DIR names is untouched', async () => {
    const before = state();
    const r = await run({ GIT_DIR: path.join(dir, '.git') });
    expect(state()).toEqual(before);
    expect(r.out).toContain('Refusing to run tests: GIT_DIR is set');
    expect(r.failed).toBe(true);
  });

  it('runs as usual without the variables, and writes only to its own folder', async () => {
    const before = state();
    const r = await run({});
    expect(r.out).toMatch(/1 passed/);
    expect(r.failed).toBe(false);
    expect(state()).toEqual(before);
  });
});

describe('the pre-push hook', () => {
  const clear = /^unset GIT_DIR (?:.*\\\n)*.*$/m.exec(HOOK);

  it('clears every variable that names a repository, or carries a -c setting', () => {
    const names = [...GIT_ENV_OVERRIDE_VARS, 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'];
    const left = execFileSync('bash', ['-c', `${clear?.[0] ?? ''}\nenv | grep -oE '^GIT_[A-Z_]+' || true`], { encoding: 'utf8', env: { PATH: process.env.PATH, ...Object.fromEntries(names.map((n) => [n, '/x'])) } as unknown as NodeJS.ProcessEnv });
    expect(left).toBe('');
  });

  it('does so before it runs any check or test', () => {
    expect(clear?.index ?? -1).toBeGreaterThan(HOOK.indexOf('cd "$ROOT" ||'));
    const next = HOOK.slice(HOOK.indexOf('cd "$ROOT" ||')).split('\n').slice(1).find((l) => l.trim() && !l.startsWith('#'));
    expect(next).toMatch(/^unset GIT_DIR /);
  });
});

it('both suites the hook starts refuse first', () => {
  for (const f of ['vitest.config.ts', 'vitest.live.config.ts']) expect(readFileSync(path.join(ROOT, f), 'utf8').split('setupFiles:').pop(), f).toMatch(/^ \[(\s|\/\/.*)*'\.\/src\/test\/no-inherited-git\.setup\.ts'/);
});

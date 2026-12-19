import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assertOutsideRepo } from './outside-repo';

/** The repo is public: no eval artifact may be written into it through any path trick (Codex on #3430). */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'outside-repo-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('assertOutsideRepo', () => {
  // A throwaway "repo" (plain dir) and an outside dir, both real temp dirs.
  const repo = join(tmp, 'repo');
  const outside = join(tmp, 'outside');
  mkdirSync(join(repo, 'evals'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(repo, 'evals', 'cases.json'), '[]');

  it('accepts a path outside the repo, existing or not', () => {
    expect(() => assertOutsideRepo(join(outside, 'drafts.json'), repo, '--out')).not.toThrow();
    writeFileSync(join(outside, 'exists.json'), '{}');
    expect(() => assertOutsideRepo(join(outside, 'exists.json'), repo, '--out')).not.toThrow();
    expect(() => assertOutsideRepo(join(outside, 'new', 'deeper', 'x.json'), repo, '--out')).not.toThrow();
  });

  it('refuses a plain in-repo path (existing, new, or under a not-yet-created dir)', () => {
    expect(() => assertOutsideRepo(join(repo, 'evals', 'cases.json'), repo, '--out')).toThrow(/inside the repository/);
    expect(() => assertOutsideRepo(join(repo, 'evals', 'new.json'), repo, '--out')).toThrow(/inside the repository/);
    expect(() => assertOutsideRepo(join(repo, 'a', 'b', 'c.json'), repo, '--out')).toThrow(/inside the repository/);
    expect(() => assertOutsideRepo(join(outside, '..', 'repo', 'x.json'), repo, '--out')).toThrow(/inside the repository/);
  });

  it('refuses a symlink OUTSIDE the repo whose target is INSIDE it (existing or dangling target)', () => {
    const link = join(outside, 'link.json');
    symlinkSync(join(repo, 'evals', 'cases.json'), link);
    expect(() => assertOutsideRepo(link, repo, '--out')).toThrow(/symlink/);
    const dangling = join(outside, 'dangling.json');
    symlinkSync(join(repo, 'evals', 'not-yet.json'), dangling);
    expect(() => assertOutsideRepo(dangling, repo, '--out')).toThrow(/symlink/);
  });

  it('refuses a path under an outside directory symlinked into the repo', () => {
    const dirLink = join(outside, 'dirlink');
    symlinkSync(join(repo, 'evals'), dirLink);
    expect(() => assertOutsideRepo(join(dirLink, 'drafts.json'), repo, '--out')).toThrow(/inside the repository/);
    expect(() => assertOutsideRepo(join(dirLink, 'sub', 'drafts.json'), repo, '--out')).toThrow(/inside the repository/);
  });

  it('treats the real checkout (and its main checkout, from a worktree) as the repo', () => {
    expect(() => assertOutsideRepo(join(process.cwd(), 'evals', 'x.json'), process.cwd(), '--out')).toThrow(/inside the repository/);
    expect(() => assertOutsideRepo(join(outside, 'x.json'), process.cwd(), '--out')).not.toThrow();
  });
});

describe('mine-failures.mts --from-labels: a symlinked --out cannot write into the repo', () => {
  const tsx = createRequire(import.meta.url).resolve('tsx/cli');
  it('refuses an outside symlink pointing at a file inside the checkout and writes nothing there', () => {
    const exportPath = join(tmp, 'labels.json');
    writeFileSync(exportPath, '[]');
    const target = join(process.cwd(), `.outside-repo-probe-${process.pid}.json`);
    const link = join(tmp, 'drafts-link.json');
    symlinkSync(target, link);
    try {
      const p = spawnSync(process.execPath, [tsx, '--tsconfig', 'tsconfig.json', 'scripts/eval/mine-failures.mts', '--from-labels', exportPath, '--out', link], { cwd: process.cwd(), encoding: 'utf8', timeout: 40_000 });
      expect(p.status, p.stderr).toBe(2);
      expect(p.stderr).toMatch(/symlink|inside the repository/);
      expect(existsSync(target)).toBe(false);
    } finally {
      if (existsSync(target)) rmSync(target);
    }
  }, 45_000);
});

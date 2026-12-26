// The mistake of 2026-12-22 in small: a "throwaway" repository built without clearing the inherited git variables.
// Not in the suite: tests/unit/no-inherited-git.test.ts runs it, with GIT_DIR naming a disposable repository.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it('builds a throwaway repository', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'careless-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q'); git('config', 'user.email', 'junk@example.com'); git('config', 'user.name', 'junk'); git('config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(dir, 'junk'), '1'); git('add', '.'); git('commit', '-qm', 'junk');
  rmSync(dir, { recursive: true, force: true });
  expect(true).toBe(true);
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

const req = createRequire(import.meta.url);
const { privatePath, REPO_ROOT } = req('../../../scripts/lib/private-path.js') as { privatePath: (...p: string[]) => string; REPO_ROOT: string };

let dir: string;
const saved = process.env.MINDY_PRIVATE_DIR;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mindy-private-')); process.env.MINDY_PRIVATE_DIR = dir; });
afterEach(() => { process.env.MINDY_PRIVATE_DIR = saved; });

describe('privatePath containment (Reviewer B on #2819)', () => {
  it('a plain file and a subdirectory file resolve inside MINDY_PRIVATE_DIR', () => {
    expect(privatePath('dups.json')).toBe(join(resolve(dir), 'dups.json'));
    expect(privatePath('cache', 'calls')).toBe(join(resolve(dir), 'cache', 'calls'));
  });

  it('refuses ../ that escapes into the public repository', () => {
    const intoRepo = join('..', ...Array(12).fill('..'), REPO_ROOT, 'dups.json');
    expect(() => privatePath(intoRepo)).toThrow(/Refusing private path/);
    expect(() => privatePath('..', 'elsewhere.json')).toThrow(/Refusing private path/);
  });

  it('refuses an absolute path, the directory itself, and a symlink inside the dir that points into the repo', () => {
    expect(() => privatePath(join(REPO_ROOT, 'x.json'))).toThrow(/Refusing private path/);
    expect(() => privatePath('')).toThrow(/Refusing private path/);
    symlinkSync(REPO_ROOT, join(dir, 'link-to-repo'));
    expect(() => privatePath('link-to-repo', 'x.json')).toThrow(/Refusing private path/);
  });
});

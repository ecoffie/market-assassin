import { mkdtempSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPathInside } from './path-inside';

describe('isPathInside', () => {
  const base = mkdtempSync(join(tmpdir(), 'pathinside-'));
  const repo = join(base, 'repo');
  const outside = join(base, 'outside');
  mkdirSync(join(repo, 'sub'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  symlinkSync(join(repo, 'sub'), join(outside, 'link-into-repo'));

  it('catches a path inside the root however it is written, independent of cwd', () => {
    expect(isPathInside(join(repo, 'plan.json'), repo)).toBe(true);
    expect(isPathInside(join(repo, 'sub', 'new', 'plan.json'), repo)).toBe(true); // not yet existing
    expect(isPathInside(join(outside, '..', 'repo', 'plan.json'), repo)).toBe(true);
    expect(isPathInside(repo, repo)).toBe(true);
  });
  it('catches a symlinked directory that points into the root', () => {
    expect(isPathInside(join(outside, 'link-into-repo', 'plan.json'), repo)).toBe(true);
  });
  it('allows a path outside the root, including a sibling with a shared prefix', () => {
    expect(isPathInside(join(outside, 'plan.json'), repo)).toBe(false);
    expect(isPathInside(join(base, 'repo-other', 'plan.json'), repo)).toBe(false);
  });
});

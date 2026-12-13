/**
 * The repository is PUBLIC: eval artifacts (label drafts, review packets, gold verdicts, side-by-side outputs) must
 * never be read from or written into it. Every eval script with an outside-the-repo rule uses this one guard.
 *
 * A lexical check is not enough: a symlink outside the repo can point into it, and a write follows it. So:
 *   - a destination that already exists as a symlink is refused outright;
 *   - an existing destination is checked by its real path, and so is its parent directory (the nearest existing
 *     ancestor when the parent does not exist yet);
 *   - "the repo" is this checkout AND the main checkout around it when this one is a git worktree.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

const within = (path: string, root: string): boolean => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** Real path of `p`, or of its nearest existing ancestor with the missing tail re-appended. */
function realish(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    tail.unshift(basename(cur));
    cur = up;
  }
  const real = existsSync(cur) ? realpathSync(cur) : cur;
  return tail.length ? join(real, ...tail) : real;
}

/** This checkout's real root, plus the main checkout when it is a worktree (git's common dir's parent). */
export function repoRoots(repoRoot: string): string[] {
  const repo = realish(repoRoot);
  const roots = [repo];
  try {
    const common = execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (common) {
      const main = realish(dirname(common));
      if (!roots.includes(main)) roots.push(main);
    }
  } catch { /* not a git checkout: the root alone */ }
  return roots;
}

/**
 * Throw unless `path` lies outside `repoRoot` (and the main checkout around it). `label` names the flag in the
 * message, e.g. `--out`. Refuses a destination that is itself a symlink.
 */
export function assertOutsideRepo(path: string, repoRoot: string, label = 'path'): void {
  const abs = resolve(path);
  let isLink = false;
  try { isLink = lstatSync(abs).isSymbolicLink(); } catch { /* does not exist yet */ }
  if (isLink) throw new Error(`refusing ${label} ${path}: it is a symlink (its target could be inside the repository, which is public). Pass the real path, outside the repo.`);
  const candidates = [join(realish(dirname(abs)), basename(abs))];
  if (existsSync(abs)) candidates.push(realpathSync(abs));
  const roots = repoRoots(repoRoot);
  if (candidates.some((c) => roots.some((r) => within(c, r)))) {
    throw new Error(`refusing ${label} ${path}: it is inside the repository, which is public. Keep eval artifacts outside it (e.g. ~/.config/mindy-evals/).`);
  }
}

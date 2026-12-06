/**
 * Whether `target` would land inside `root` (Reviewer B on #2810). A guard for scripts that write customer data: they
 * must refuse a path inside this PUBLIC repository however they are invoked. The check is made against the repository
 * ROOT (resolved from the script's own location by the caller), not process.cwd(), and resolves symlinks of the nearest
 * existing ancestor, so `../repo/x`, an absolute path, or a symlinked directory into the repo are all caught.
 */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

function realish(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  // Walk up to the nearest existing ancestor, resolve its symlinks, then re-append the missing tail.
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(cur.slice(parent.length).replace(/^[/\\]/, ''));
    cur = parent;
  }
  const base = existsSync(cur) ? realpathSync(cur) : cur;
  return tail.length ? resolve(base, ...tail) : base;
}

export function isPathInside(target: string, root: string): boolean {
  const rel = relative(realish(root), realish(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

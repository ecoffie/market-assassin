/**
 * Customer exports, rollback SQL, attendee lists and call transcripts are PRIVATE: they live in a
 * directory outside the repository, named by MINDY_PRIVATE_DIR (absolute path). Scripts that read or
 * write that kind of file must resolve it through here; they refuse to run without it, so nothing of
 * the sort can be written into the working tree (and committed) again.
 *
 * Containment (Reviewer B on #2819, 2026-11-30): a FILE path is checked too, not only the directory.
 * `privatePath('../<repo>/x.json')` used to path.join its way out of MINDY_PRIVATE_DIR into this public
 * repository. Every path is now resolved, symlinks of its nearest existing ancestor included, and refused
 * unless it is inside MINDY_PRIVATE_DIR and NOT inside the repository.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require('path');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

/** Resolve a path through the symlinks of its nearest existing ancestor (the rest may not exist yet). */
function realish(p) {
  let cur = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const base = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return tail.length ? path.resolve(base, ...tail) : base;
}

/** True when `target` is `root` or inside it, after resolving symlinks. */
function isInside(target, root) {
  const rel = path.relative(realish(root), realish(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function privateDir() {
  const dir = (process.env.MINDY_PRIVATE_DIR || '').trim();
  const resolved = dir ? path.resolve(dir) : '';
  if (!resolved || !path.isAbsolute(dir) || isInside(resolved, REPO_ROOT)) {
    console.error('Refusing to run: set MINDY_PRIVATE_DIR to an absolute directory OUTSIDE the repository.');
    console.error('Customer data, exports and rollback files must never be written into the working tree.');
    process.exit(1);
  }
  return resolved;
}

/**
 * An absolute path inside MINDY_PRIVATE_DIR (directories are created on demand by callers). THROWS when the
 * joined path would land outside MINDY_PRIVATE_DIR or inside the repository (e.g. `../<repo>/x.json`).
 */
function privatePath(...parts) {
  const dir = privateDir();
  const full = path.resolve(dir, ...parts);
  if (full === path.resolve(dir) || !isInside(full, dir) || isInside(full, REPO_ROOT)) {
    throw new Error(`Refusing private path "${parts.join('/')}": it must be a file inside MINDY_PRIVATE_DIR and outside the repository.`);
  }
  return full;
}

module.exports = { privateDir, privatePath, isInside, REPO_ROOT };

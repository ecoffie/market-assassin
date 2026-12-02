#!/usr/bin/env node
/**
 * audit-doc-paths — a doc or skill path cited from markdown has to exist, or the line says (planned).
 *
 * Agents follow these paths. `tasks/claude-mcp-baseline-benchmark-design.md` is cited from the
 * benchmark fixtures and is not in this tree (it lives only on an unmerged branch). `/verify-mindy`
 * is `.claude/commands/verify-mindy.md`, which #2892 added; a citation of that path with the file
 * absent is the same class of miss.
 *
 * Scope: *.md and *.mdc. Repo-relative targets under docs/, tasks/, .cursor/, and .claude/ that end
 * in .md or .mdc, written in backticks or as a markdown link. A missing path is allowed when the
 * same line contains `(planned)`.
 *
 * Existing citations are not new. A missing path already cited from the same file on origin/main
 * stays allowed until someone marks it `(planned)` or points it at a real file. A citation origin/main
 * does not have is new. An unreadable base fails closed.
 *
 * Run:  node scripts/audit-doc-paths.mjs
 *       node scripts/audit-doc-paths.mjs --self-test
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = /^(?:docs|tasks|\.cursor|\.claude)\//;

export function resolveDocPath(fromFile, raw) {
  let p = raw.trim();
  // Placeholders such as tasks/prd-[feature-name].md and docs/research/YYYY-MM-DD-<slug>.md are instructions, not files.
  if (!p || /^[a-z][a-z0-9+.-]*:/i.test(p) || p.includes('*') || /\s/.test(p) || /[[\]<>]/.test(p) || p.includes('YYYY')) return null;
  p = p.split('#')[0].split('?')[0];
  if (!/\.mdc?$/i.test(p)) return null;
  let rel;
  if (p.startsWith('./') || p.startsWith('../')) rel = normalize(join(dirname(fromFile), p));
  else if (p.startsWith('/')) rel = p.slice(1);
  else rel = p;
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) return null;
  return ROOTS.test(rel) ? rel : null;
}

export function citations(fromFile, text) {
  const found = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const planned = /\(planned\)/i.test(line);
    const add = (raw) => {
      const path = resolveDocPath(fromFile, raw);
      if (path) found.push({ path, line: index + 1, planned, raw });
    };
    for (const m of line.matchAll(/`([^`\n]+)`/g)) add(m[1]);
    for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) add(m[1]);
  });
  return found;
}

/** Missing, not marked (planned). `exists` receives the repo-relative path. */
export function missingCitations(fromFile, text, exists) {
  return citations(fromFile, text).filter((c) => !c.planned && !exists(c.path));
}

/**
 * Hits that were not already broken on the base. `existsOnBase` must answer from the base tree:
 * a file deleted in the worktree still existed on the base, so a citation of it is new.
 */
export function newlyMissing(hits, baseSrc, fromFile, existsOnBase) {
  const baseMissing = new Set(missingCitations(fromFile, baseSrc ?? '', existsOnBase).map((h) => h.path));
  return hits.filter((h) => !baseMissing.has(h.path));
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function baseText(ref, file) {
  const absent = (err) => /does not exist in|exists on disk, but not in/i.test(String(err?.stderr || err?.message || ''));
  const show = () => git(['show', `${ref}:${file}`]);
  try { return show(); } catch (err) {
    if (absent(err)) return null;
  }
  try { git(['fetch', '--quiet', '--depth=1', 'origin', ref.replace(/^origin\//, '')]); } catch { /* retry */ }
  try { return show(); } catch (err) {
    if (absent(err)) return null;
    try { git(['rev-parse', '--verify', `${ref}^{commit}`]); return null; } catch { return undefined; }
  }
}

function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'coverage', '.next', 'dist'].includes(ent.name)) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else if (/\.mdc?$/.test(ent.name) && statSync(p).isFile()) acc.push(p);
  }
  return acc;
}

function scan(ref) {
  const exists = (rel) => existsSync(join(ROOT, rel));
  const fresh = [];
  let kept = 0;
  for (const abs of walk(ROOT)) {
    const rel = relative(ROOT, abs);
    const text = readFileSync(abs, 'utf8');
    const hits = missingCitations(rel, text, exists);
    if (!hits.length) continue;
    const base = baseText(ref, rel);
    if (base === undefined) return { unreadable: true, fresh, kept };
    let baseUnreadable = false;
    const existsOnBase = (p) => {
      const text = baseText(ref, p);
      if (text === undefined) { baseUnreadable = true; return false; }
      return text !== null;
    };
    const added = newlyMissing(hits, base, rel, existsOnBase);
    if (baseUnreadable) return { unreadable: true, fresh, kept };
    kept += hits.length - added.length;
    for (const hit of added) {
      fresh.push(`${rel}:${hit.line}: ${hit.path} is cited and does not exist. Add the file or mark the line (planned).`);
    }
  }
  return { unreadable: false, fresh, kept };
}

function selfTest() {
  const failures = [];
  const design = 'Per `tasks/claude-mcp-baseline-benchmark-design.md` §2 and Decision 1.\n';
  const designHits = missingCitations('tests/fixtures/claude-mcp-baseline/baseline/README.md', design, () => false);
  if (!designHits.some((h) => h.path === 'tasks/claude-mcp-baseline-benchmark-design.md')) failures.push('unmarked design-doc citation was not flagged');
  else console.log('✓ unmarked tasks/claude-mcp-baseline-benchmark-design.md is flagged');

  const planned = 'Per `tasks/claude-mcp-baseline-benchmark-design.md` (planned) §2.\n';
  if (missingCitations('tests/fixtures/claude-mcp-baseline/baseline/README.md', planned, () => false).length) failures.push('(planned) design-doc citation was flagged');
  else console.log('✓ the same path marked (planned) is allowed');

  const command = 'This file is the only procedure. `/verify-mindy` (`.claude/commands/verify-mindy.md`) is the Claude Code command.\n';
  const absent = missingCitations('.cursor/skills/mindy-verification/SKILL.md', command, () => false);
  if (!absent.some((h) => h.path === '.claude/commands/verify-mindy.md')) failures.push('missing verify-mindy command file was not flagged');
  else console.log('✓ a citation of .claude/commands/verify-mindy.md is flagged when that file is absent');
  const present = missingCitations('.cursor/skills/mindy-verification/SKILL.md', command, (p) => p === '.claude/commands/verify-mindy.md');
  if (present.length) failures.push('verify-mindy was flagged even though the file exists');
  else console.log('✓ the same citation passes when .claude/commands/verify-mindy.md exists');

  const oldLine = design;
  const again = newlyMissing(missingCitations('docs/example.md', oldLine, () => false), oldLine, 'docs/example.md', () => false);
  if (again.length) failures.push('a missing path already cited on the base was treated as new');
  else console.log('✓ a missing path already cited on the base is not a new violation');
  const deleted = 'See `docs/agents/gone.md`.\n';
  const deletedHits = missingCitations('docs/a.md', deleted, () => false);
  const caught = newlyMissing(deletedHits, deleted, 'docs/a.md', () => true);
  if (!caught.some((h) => h.path === 'docs/agents/gone.md')) failures.push('deleting a doc that exists on the base was grandfathered');
  else console.log('✓ a citation of a doc deleted in this branch is new when the base still has the file');
  const added = missingCitations('docs/example.md', '`docs/agents/not-written-yet.md`\n', () => false);
  if (!added.length) failures.push('a new missing path was allowed');
  else console.log('✓ a missing path the base file does not cite is a new violation');
  const template = 'Copy `PRD-TEMPLATE.md` → `tasks/prd-[feature-name].md` and `docs/research/YYYY-MM-DD-<slug>.md`.\n';
  if (missingCitations('docs/strategy/FEATURE-PIPELINE.md', template, () => false).length) failures.push('a placeholder path was flagged');
  else console.log('✓ placeholder paths (brackets, YYYY-MM-DD) are not files');

  if (failures.length) {
    console.error(`✗ audit-doc-paths self-test: ${failures.length} failure(s)`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log('✓ audit-doc-paths self-test');
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  if (process.argv.includes('--self-test')) selfTest();
  else {
    const ref = 'origin/main';
    const { unreadable, fresh, kept } = scan(ref);
    if (unreadable) {
      console.error(`✗ cannot read ${ref}: the doc-path ratchet cannot be verified`);
      process.exit(1);
    }
    if (fresh.length) {
      console.error(`✗ ${fresh.length} new missing doc or skill path(s)`);
      for (const line of fresh) console.error(`  ${line}`);
      process.exit(1);
    }
    console.log(`✓ doc paths: no new missing citations (${kept} already on ${ref})`);
  }
}

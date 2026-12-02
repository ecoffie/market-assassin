#!/usr/bin/env node
/**
 * audit-test-clock — a near-now date in a test is a time bomb unless the clock is faked or injected.
 *
 * #2903: src/lib/briefings/weekly-contracts.unit.test.ts hard-coded expiration 2026-12-01 and left
 * rankWeeklyContracts's `now` at `new Date()`. The in-market row dropped out once UTC reached
 * 2026-12-02. The file on main passes a fixed Date as `now`.
 *
 * A *.test.ts / *.test.tsx file is clean when it calls useFakeTimers / setSystemTime, or binds a
 * fixed `new Date('YYYY-MM-DD...')` and uses that binding. Otherwise a YYYY-MM-DD literal within
 * NEAR_DAYS of the audit clock is a hit.
 *
 * Existing hits are not new. A hit is new only when origin/main's copy of the file does not already
 * contain that date while itself leaving the clock unwound. Dropping an injected clock, or adding
 * a date, is new. A date that was already in an unwound file stays allowed as the window slides.
 * An unreadable base fails closed.
 *
 * An inline exception: `// date-ok: <why, 10+ chars> (expires YYYY-MM-DD)`.
 *
 * Run:  node scripts/audit-test-clock.mjs
 *       node scripts/audit-test-clock.mjs --self-test
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const NEAR_DAYS = 120;
const PRE_2903 = 'tests/fixtures/correct/weekly-contracts.pre-2903.ts.txt';
const PRE_2903_SHA = '8bbd4ce524c0fc4337eaacf90df96fb18c03acba0f0c62b2421fec22c5e470c0';
const PRE_2903_TODAY = '2026-12-02';
const DATE_OK = /\/\/\s*date-ok:\s*\S.{9,}.*\(expires\s+(\d{4}-\d{2}-\d{2})\)/;

export function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "'" || c === '"' || c === '`') {
      out += copyString(src, i);
      i += copyString(src, i).length;
      continue;
    }
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i = Math.min(n, i + 2);
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function copyString(src, start) {
  const q = src[start];
  let out = q;
  let i = start + 1;
  while (i < src.length) {
    if (src[i] === '\\') {
      out += src[i] + (src[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (q === '`' && src[i] === '$' && src[i + 1] === '{') {
      out += '${';
      i += 2;
      let depth = 1;
      while (i < src.length && depth > 0) {
        if (src[i] === "'" || src[i] === '"' || src[i] === '`') {
          const inner = copyString(src, i);
          out += inner;
          i += inner.length;
          continue;
        }
        if (src[i] === '{') depth++;
        if (src[i] === '}') depth--;
        out += src[i];
        i++;
      }
      continue;
    }
    out += src[i];
    if (src[i] === q) return out;
    if (src[i] === '\n' && q !== '`') return out;
    i++;
  }
  return out;
}

export function clockControlled(src) {
  const code = stripComments(src);
  if (/\buseFakeTimers\s*\(/.test(code) || /\bsetSystemTime\s*\(/.test(code)) return true;
  for (const m of code.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+Date\s*\(\s*['"`]\d{4}-\d{2}-\d{2}/g)) {
    const uses = code.match(new RegExp(`\\b${m[1]}\\b`, 'g'))?.length ?? 0;
    if (uses >= 2) return true;
  }
  return false;
}

function lineHasDate(line, date) {
  return new RegExp(`['"\`]${date}(?=['"\`T])`).test(line);
}

function excused(src, date, todayMs) {
  const lines = src.split('\n');
  let seen = false;
  for (let i = 0; i < lines.length; i++) {
    if (!lineHasDate(lines[i], date)) continue;
    seen = true;
    const blob = `${lines[i - 1] ?? ''}\n${lines[i]}`;
    const m = DATE_OK.exec(blob);
    const exp = m ? Date.parse(`${m[1]}T00:00:00Z`) : NaN;
    if (!m || !(exp >= todayMs)) return false;
  }
  return seen;
}

/** Near-now dates in a file that does not fake or inject the clock. */
export function nearDates(src, today) {
  if (clockControlled(src)) return [];
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  const found = new Map();
  for (const m of stripComments(src).matchAll(/['"`](\d{4}-\d{2}-\d{2})/g)) {
    const ms = Date.parse(`${m[1]}T00:00:00Z`);
    if (!Number.isFinite(ms)) continue;
    const days = Math.round((ms - todayMs) / 86_400_000);
    if (Math.abs(days) > NEAR_DAYS) continue;
    if (excused(src, m[1], todayMs)) continue;
    if (!found.has(m[1])) found.set(m[1], days);
  }
  return [...found].map(([date, days]) => ({ date, days }));
}

/**
 * Hits that are not already on the base file. A base that injects or fakes the clock does not
 * grandfather the date: taking the clock back out is a new bomb (#2903).
 * `baseSrc === undefined` means the base ref could not be read (fail closed). null means the file is new.
 */
export function newNearDates(src, baseSrc, today) {
  const hits = nearDates(src, today);
  if (!hits.length) return { status: 'ok', hits: [] };
  if (baseSrc === undefined) return { status: 'unreadable', hits };
  if (baseSrc == null || clockControlled(baseSrc)) return { status: 'new', hits };
  const baseHas = new Set([...stripComments(baseSrc).matchAll(/['"`](\d{4}-\d{2}-\d{2})/g)].map((m) => m[1]));
  const fresh = hits.filter((h) => !baseHas.has(h.date));
  return { status: fresh.length ? 'new' : 'grandfathered', hits: fresh, kept: hits.length - fresh.length };
}

function walkTests(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'coverage', '.next'].includes(ent.name)) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walkTests(p, acc);
    else if (/\.test\.tsx?$/.test(ent.name)) acc.push(p);
  }
  return acc;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** File text on ref, null when the file is absent, undefined when the ref cannot be read. */
export function baseFile(ref, file) {
  const show = () => git(['show', `${ref}:${file}`]);
  const absent = (err) => /does not exist in|exists on disk, but not in|Path .* does not exist/i.test(String(err?.stderr || err?.message || ''));
  try { return show(); } catch (err) {
    if (absent(err)) return null;
  }
  try { git(['fetch', '--quiet', '--depth=1', 'origin', ref.replace(/^origin\//, '')]); } catch { /* retry show */ }
  try { return show(); } catch (err) {
    if (absent(err)) return null;
    try { git(['rev-parse', '--verify', `${ref}^{commit}`]); return null; } catch { return undefined; }
  }
}

function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

function scanTree(today, ref) {
  const fresh = [];
  let kept = 0;
  let unreadable = false;
  for (const root of ['src', 'tests']) {
    for (const abs of walkTests(join(ROOT, root))) {
      const rel = relative(ROOT, abs);
      const src = readFileSync(abs, 'utf8');
      if (!nearDates(src, today).length) continue;
      const base = baseFile(ref, rel);
      if (base === undefined) { unreadable = true; break; }
      const result = newNearDates(src, base, today);
      kept += result.kept ?? 0;
      for (const hit of result.hits) fresh.push(`${rel}: ${hit.date} (${hit.days >= 0 ? '+' : ''}${hit.days}d from ${today})`);
    }
    if (unreadable) break;
  }
  return { fresh, kept, unreadable };
}

function selfTest() {
  const failures = [];
  const fixture = readFileSync(join(ROOT, PRE_2903), 'utf8');
  if (createHash('sha256').update(fixture).digest('hex') !== PRE_2903_SHA) failures.push(`${PRE_2903} sha256 is not the pre-#2903 file`);
  try {
    git(['cat-file', '-e', '31fc1aa7e^^{commit}']);
    const fromGit = git(['show', '31fc1aa7e^:src/lib/briefings/weekly-contracts.unit.test.ts']);
    if (fromGit !== fixture) failures.push('fixture differs from 31fc1aa7e^:src/lib/briefings/weekly-contracts.unit.test.ts');
    else console.log('✓ fixture matches 31fc1aa7e^ (parent of #2903)');
  } catch {
    console.log('· git object 31fc1aa7e^ not in this clone; pinned sha256 still checked');
  }
  const oldHits = nearDates(fixture, PRE_2903_TODAY);
  if (!oldHits.some((h) => h.date === '2026-12-01')) failures.push(`pre-#2903 file was not flagged, got ${JSON.stringify(oldHits)}`);
  else console.log(`✓ pre-#2903 file flagged: 2026-12-01 is ${oldHits.find((h) => h.date === '2026-12-01').days}d from ${PRE_2903_TODAY} with no injected now`);

  const current = readFileSync(join(ROOT, 'src/lib/briefings/weekly-contracts.unit.test.ts'), 'utf8');
  if (nearDates(current, PRE_2903_TODAY).length) failures.push('current weekly-contracts test was flagged; now is injected');
  else console.log('✓ current weekly-contracts test passes (now is injected)');

  const regressed = newNearDates(fixture, current, PRE_2903_TODAY);
  if (regressed.status !== 'new' || !regressed.hits.some((h) => h.date === '2026-12-01')) failures.push(`dropping the injected clock was not a new hit: ${JSON.stringify(regressed)}`);
  else console.log('✓ the same date is a new hit when the base file injects now and the file under test does not');

  const historical = `const expirationDate = '2015-12-31';\n`;
  if (nearDates(historical, PRE_2903_TODAY).length) failures.push('2015-12-31 was flagged');
  else console.log('✓ 2015-12-31 is outside the near-now window');

  const frozen = `import { vi } from 'vitest';\nvi.useFakeTimers();\nvi.setSystemTime(new Date('${PRE_2903_TODAY}T00:00:00Z'));\nconst expirationDate = '2026-12-01';\n`;
  if (nearDates(frozen, PRE_2903_TODAY).length) failures.push('useFakeTimers file was flagged');
  else console.log('✓ vi.useFakeTimers allows a near-now date');

  const grandfathered = newNearDates(`const posted = '2026-12-01';\n`, `const posted = '2026-12-01';\n`, PRE_2903_TODAY);
  if (grandfathered.status !== 'grandfathered' || grandfathered.hits.length) failures.push(`existing unwound date was treated as new: ${JSON.stringify(grandfathered)}`);
  else console.log('✓ a date already on an unwound base file is not a new violation');

  const added = newNearDates(`const posted = '2026-12-04';\n`, `const posted = '2026-11-01';\n`, PRE_2903_TODAY);
  if (added.status !== 'new') failures.push('a newly added near date was allowed');
  else console.log('✓ a near date that the base file does not contain is a new violation');

  const stamped = `const expiry = '2026-12-01T00:00:00Z'; // date-ok: intentional expiry boundary (expires 2027-01-01)\n`;
  const quoted = `const expiry = "2026-12-01T00:00:00Z"; // date-ok: intentional expiry boundary (expires 2027-01-01)\n`;
  if (nearDates(stamped, PRE_2903_TODAY).length || nearDates(quoted, PRE_2903_TODAY).length) failures.push('a timestamp with a valid date-ok was flagged');
  else console.log('✓ a quoted ISO timestamp with date-ok is excused');
  if (!nearDates(`const expiry = '2026-12-01T00:00:00Z';\n`, PRE_2903_TODAY).some((h) => h.date === '2026-12-01')) failures.push('a timestamp without date-ok was not flagged');
  else console.log('✓ a quoted ISO timestamp without date-ok is flagged');

  if (failures.length) {
    console.error(`✗ audit-test-clock self-test: ${failures.length} failure(s)`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log('✓ audit-test-clock self-test');
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  if (process.argv.includes('--self-test')) selfTest();
  else {
    const today = utcToday();
    const ref = 'origin/main';
    const { fresh, kept, unreadable } = scanTree(today, ref);
    if (unreadable) {
      console.error(`✗ cannot read ${ref}: the near-now date ratchet cannot be verified`);
      process.exit(1);
    }
    if (fresh.length) {
      console.error(`✗ ${fresh.length} new near-now test date(s) within ${NEAR_DAYS} days of ${today} (the clock is not faked or injected)`);
      for (const line of fresh) console.error(`  ${line}`);
      console.error('  Pass a fixed Date as now, or freeze the clock with vi.useFakeTimers() / vi.setSystemTime(). Dates already on origin/main in an unwound file are not new.');
      process.exit(1);
    }
    console.log(`✓ test clocks: no new near-now dates (${kept} already on ${ref}, ${today}, ±${NEAR_DAYS}d)`);
  }
}

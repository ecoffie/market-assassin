#!/usr/bin/env node
/**
 * audit-ops-alert-delivery — an ops alert whose DELIVERY RESULT is thrown away (2026-11-29).
 *
 * sendOpsAlert (src/lib/ops-alert.ts) never throws on a failed Slack post: it RETURNS { ok: false, error }. A caller that
 * writes `await sendOpsAlert({...})` as a bare statement cannot know the alert reached nobody. check-alert-throughput did
 * exactly that (#2749): while weekly alert emails were 0 for two cycles, its regression warning may have gone nowhere and
 * the run still reported success.
 *
 * Flags (comments and strings stripped first): a statement that STARTS with `sendOpsAlert(`, `await sendOpsAlert(` or
 * `void sendOpsAlert(`, i.e. the result is not assigned, returned, awaited into a variable or passed on. A chained
 * `.catch(...)` on a bare call is still flagged (it handles a throw that never comes, not `ok: false`).
 * Not flagged: `const r = await sendOpsAlert(…)`, `return sendOpsAlert(…)`, `x = await sendOpsAlert(…)`, a call inside
 * an argument list (e.g. `Promise.allSettled([sendOpsAlert(…)])`), and src/lib/ops-alert.ts itself. Tests excluded.
 *
 * Grandfathered sites: tests/fixtures/ops-alert-delivery-allowlist.json (file + whitespace-normalised line + reason),
 * with the same RATCHET as audit-unknown-zero: count only goes down, a stale entry fails until --prune, growth needs
 * --allow-growth locally and, in CI, the `allowlist-growth-reviewed` PR label versus origin/main.
 * Inline exception (10+ character reason): `// delivery-ok: <why the result truly does not matter here>`.
 *
 * Run:  node scripts/audit-ops-alert-delivery.mjs                 gate mode
 *       node scripts/audit-ops-alert-delivery.mjs --list          every finding
 *       node scripts/audit-ops-alert-delivery.mjs --prune         drop stale entries
 *       node scripts/audit-ops-alert-delivery.mjs --update-allowlist [--allow-growth]
 *       node scripts/audit-ops-alert-delivery.mjs --ratchet-base origin/main
 *       node scripts/audit-ops-alert-delivery.mjs --self-test
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { baseAllowlist, checkAgainstBase, matchAllowlist, normalise, prLabels, stripCode } from './audit-unknown-zero.mjs';

const ROOTS = ['src'];
const SELF = 'src/lib/ops-alert.ts';
const ALLOWLIST = 'tests/fixtures/ops-alert-delivery-allowlist.json';
const GRANDFATHER_REASON = 'grandfathered 2026-11-29 when the gate shipped: the delivery result is discarded; pre-existing, not yet fixed. Fix: check r.ok (fail the run or record it), then run --prune.';
const BARE = /^\s*(?:await\s+|void\s+)?sendOpsAlert\s*\(/;
const SUPPRESS = /\/\/\s*delivery-ok:\s*\S.{9,}/;

/** Findings in one file's source: [{ line, text }]. */
export function findInSource(src) {
  if (!src.includes('sendOpsAlert')) return [];
  const raw = src.split('\n');
  const code = stripCode(src).split('\n');
  const out = [];
  code.forEach((l, i) => {
    // A statement can also start after `;` or `{` / `}` on the same line.
    const starts = l.split(/[;{}]/);
    if (!starts.some((seg) => BARE.test(seg))) return;
    // A line that only CONTINUES an expression is not a statement: `const f = (…) =>` / `x =` / `return` / an argument
    // list on the previous line means the result is returned or assigned (e.g. stripe-webhook's alertCheckFailed).
    if (BARE.test(starts[0])) {
      let k = i - 1;
      while (k >= 0 && !code[k].trim()) k--;
      // A trailing ':' is a continuation only inside an expression (ternary / object value), never after a `case …:` /
      // `default:` clause or a statement label, which START a statement (Reviewer B on #2751).
      const prev = code[k] ?? '';
      const clauseOrLabel = /^\s*(case\b.*|default\s*|[A-Za-z_$][\w$]*\s*):\s*$/.test(prev);
      if (k >= 0 && !clauseOrLabel && /(=>|[=(,?:]|\breturn)\s*$/.test(prev)) return;
    }
    if (SUPPRESS.test(raw[i] ?? '') || SUPPRESS.test(raw[i - 1] ?? '')) return;
    out.push({ line: i + 1, text: normalise(raw[i]) });
  });
  return out;
}

function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== 'node_modules' && f !== '__fixtures__') walk(p, acc); }
    else if (/\.(ts|tsx|mjs|js)$/.test(f) && !/\.(test|spec)\.(ts|tsx|mjs|js)$/.test(f) && !/\.d\.ts$/.test(f)) acc.push(p);
  }
  return acc;
}

export function scan(root = process.cwd()) {
  const findings = [];
  for (const r of ROOTS) for (const f of walk(join(root, r))) {
    const rel = relative(root, f);
    if (rel === SELF) continue;
    for (const x of findInSource(readFileSync(f, 'utf8'))) findings.push({ file: rel, ...x });
  }
  return findings;
}

function readAllowlist() {
  if (!existsSync(ALLOWLIST)) return { count: 0, entries: [] };
  const j = JSON.parse(readFileSync(ALLOWLIST, 'utf8'));
  return { count: Number.isInteger(j.count) ? j.count : -1, entries: j.entries ?? [] };
}

function writeAllowlist(entries) {
  writeFileSync(ALLOWLIST, `${JSON.stringify({
    about: 'Grandfathered ops alerts whose delivery result (sendOpsAlert → { ok }) is discarded (scripts/audit-ops-alert-delivery.mjs). Match = file + whitespace-normalised line text. RATCHET: `count` may only go down; a stale entry fails the gate. Fixing a site: run --prune.',
    count: entries.length,
    entries,
  }, null, 2)}\n`);
}

function selfTest() {
  const cases = [
    ['await sendOpsAlert({ subject, html });', 1],
    ['  sendOpsAlert({ subject, html }).catch(() => {});', 1],
    ['void sendOpsAlert({ subject, html });', 1],
    ['if (x) { await sendOpsAlert({ subject, html }); }', 1],
    ['const r = await sendOpsAlert({ subject, html });', 0],
    ['return sendOpsAlert({ subject, html });', 0],
    ['delivered = await sendOpsAlert({ subject, html });', 0],
    ['await Promise.allSettled([sendOpsAlert({ subject, html })]);', 0],
    ['// await sendOpsAlert({ subject, html });', 0],
    ["const s = 'await sendOpsAlert(x)';", 0],
    ['await sendOpsAlert({ subject, html }); // delivery-ok: best-effort echo of an alert already recorded elsewhere', 0],
    ['await sendOpsAlert({ subject, html }); // delivery-ok: ok', 1],
    ['const f = (k) =>\n  sendOpsAlert({ subject: k, html });', 0],
    ['return (\n  sendOpsAlert({ subject, html })\n);', 0],
    ['doThing();\nawait sendOpsAlert({ subject, html });', 1],
    ["switch (k) {\n  case 'foo':\n    await sendOpsAlert({ subject, html });\n}", 1],
    ['switch (k) {\n  default:\n    await sendOpsAlert({ subject, html });\n}', 1],
    ['outer:\nawait sendOpsAlert({ subject, html });', 1],
    ['const v = ok ?\n  sendOpsAlert({ subject, html }) : null;', 0],
  ];
  let bad = 0;
  for (const [src, want] of cases) {
    const got = findInSource(src).length;
    if (got !== want) { bad++; console.error(`✗ self-test: expected ${want}, got ${got}: ${src}`); }
  }
  if (bad) process.exit(1);
  console.log(`✓ ops-alert-delivery self-test: ${cases.length} cases`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) return selfTest();
  const bi = args.indexOf('--ratchet-base');
  if (bi >= 0) {
    const ref = args[bi + 1] ?? 'origin/main';
    const r = checkAgainstBase(readAllowlist(), baseAllowlist(ref, undefined, ALLOWLIST), prLabels());
    (r.ok ? console.log : console.error)(r.line.replace('base', `base (${ref})`));
    if (!r.ok) process.exit(1);
    return;
  }
  const findings = scan();
  const { count, entries: allow } = readAllowlist();
  for (const a of allow) if (!a.reason || a.reason.trim().length < 10) { console.error(`✗ allowlist entry without a reason: ${a.file}: ${a.pattern}`); process.exit(1); }
  if (args.includes('--list')) {
    for (const f of findings) console.log(`${f.file}:${f.line}  ${f.text}`);
    console.log(`(${findings.length} finding(s))`);
    return;
  }
  const { fresh, stale } = matchAllowlist(findings, allow);
  if (args.includes('--prune')) {
    const drop = new Set(stale);
    const kept = allow.filter((a) => !drop.has(a));
    writeAllowlist(kept);
    console.log(`pruned ${stale.length} stale entr${stale.length === 1 ? 'y' : 'ies'}; allowlist now ${kept.length}`);
    return;
  }
  if (args.includes('--update-allowlist')) {
    const reasons = new Map(allow.map((a) => [`${a.file}\u0000${a.pattern}`, a.reason]));
    const entries = findings.map((f) => ({ file: f.file, pattern: f.text, reason: reasons.get(`${f.file}\u0000${f.text}`) ?? GRANDFATHER_REASON }));
    if (entries.length > count && !args.includes('--allow-growth')) {
      console.error(`✗ refusing to grow the allowlist from ${count} to ${entries.length}: the ratchet only goes down.`);
      process.exit(1);
    }
    writeAllowlist(entries);
    console.log(`allowlist written: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`);
    return;
  }
  let failed = false;
  if (allow.length > count) { console.error(`\x1b[31m✗ the allowlist has ${allow.length} entries but records count ${count}\x1b[0m: the ratchet only goes down.`); failed = true; }
  if (fresh.length) {
    console.error(`\x1b[31m✗ ${fresh.length} NEW ops alert(s) whose delivery result is discarded\x1b[0m:`);
    for (const f of fresh) console.error(`  ${f.file}:${f.line}  ${f.text}`);
    console.error('\n  sendOpsAlert RETURNS { ok: false } on a failed post (it does not throw). Check it:');
    console.error('    const r = await sendOpsAlert({...}); if (!r.ok) { /* fail the run, or record it */ }');
    console.error('  If the result truly does not matter, say why inline (10+ characters):  // delivery-ok: <reason>');
    failed = true;
  }
  if (stale.length) {
    console.error(`\x1b[31m✗ ${stale.length} stale allowlist entr${stale.length === 1 ? 'y' : 'ies'}\x1b[0m. Remove with: node scripts/audit-ops-alert-delivery.mjs --prune`);
    for (const a of stale.slice(0, 20)) console.error(`  ${a.file}: ${a.pattern}`);
    failed = true;
  }
  if (failed) process.exit(1);
  console.log(`\x1b[32m✓ ops-alert-delivery: no NEW discarded results\x1b[0m (${findings.length} found, all ${allow.length} allowlisted; ratchet count ${count})`);
}

if (process.argv[1]?.endsWith('audit-ops-alert-delivery.mjs')) main();

#!/usr/bin/env node
/**
 * audit-unknown-zero — "Unknown is never zero" as a CI gate (CLAUDE.md safety rule 5; docs/agents/data-integrity.md,
 * Bug Prevention Rule #11).
 *
 * The bug: a count, total or amount read from a database or an API is coalesced to zero — `x.total ?? 0`,
 * `row.count || 0`, `sum ?? 0` — so a failed or missing read is reported as a real 0. That is fabrication: the
 * snapshot-metrics cron recorded a false 0 for nine days this way (190 emails erased).
 *
 * What this flags (comments and strings stripped first):
 *   <expression> ?? 0   or   <expression> || 0
 * where the expression's LAST name is count-like (count, total, sum, amount, obligated, spend, dollars, value,
 * revenue, num…, qty, awards, contracts, n) AND the file reads a database or an API (`.from(`, `.rpc(`, `fetch(`,
 * `bqQuery`, `queryCached`, `searchRecipients`, `usaspending`). Scope: src/lib, src/app/api, src/mcp; tests excluded.
 * It is wider than audit-supabase-errors rule B (which only sees a destructured `count`).
 *
 * Grandfathered sites live in tests/fixtures/unknown-zero-allowlist.json — one entry per site: the file, the exact
 * line text (whitespace-normalised, so moving a line does not break it) and a reason. Only NEW sites fail.
 * A deliberate zero on a new line is allowed with an inline reason: `// zero-ok: <why 0 is the truth here>`.
 * The right fix is usually to keep null ("unknown") and render it as unknown, or bind and check the read's error.
 *
 * Run:  node scripts/audit-unknown-zero.mjs               gate mode (exit 1 on a new site)
 *       node scripts/audit-unknown-zero.mjs --list        every finding, allowlisted or not
 *       node scripts/audit-unknown-zero.mjs --update-allowlist   accept the current set (keeps existing reasons)
 *       node scripts/audit-unknown-zero.mjs --self-test   the detector against fixed examples
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOTS = ['src/lib', 'src/app/api', 'src/mcp'];
const ALLOWLIST = 'tests/fixtures/unknown-zero-allowlist.json';
const GRANDFATHER_REASON = 'grandfathered 2026-11-29 when the gate shipped: pre-existing debt, not yet reviewed (tasks/silent-failure-followups-2026-07-16.md). Fix by keeping null = unknown, then delete this entry.';

const COUNTISH = /(count|total|sum|amount|obligat|spend|dollars|value|revenue|^num(?!ber)|num_|qty|quantity|awards?$|contracts?$|^n$)/i;
// camelCase numFoo is case-sensitive (with /i, num[A-Z] would also match 'Number').
const isCountish = (name) => COUNTISH.test(name) || /num[A-Z]/.test(name);
const READS = /\.from\(|\.rpc\(|\bfetch\(|\bbqQuery\b|\bqueryCached\b|\bsearchRecipients\b|usaspending/i;
// <expr> ?? 0 | <expr> || 0, where expr is a name / property chain / call result; 0 not followed by . or digit.
const PATTERN = /([A-Za-z_$][\w$]*(?:\s*(?:\?\.|\.)\s*[A-Za-z_$][\w$]*|\[[^\]\n]{1,40}\]|\([^()\n]{0,60}\))*)\s*(\?\?|\|\|)\s*0(?![\d.\w])/g;
const SUPPRESS = /\/\/\s*zero-ok:\s*\S.{2,}/;

/** Remove comments and string/template contents so quoted examples never count. Keeps line structure. */
export function stripCode(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ''; i++; } i += 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      const q = c; out += q; i++;
      while (i < n && src[i] !== q) { if (src[i] === '\\') { i += 2; continue; } out += src[i] === '\n' ? '\n' : ''; i++; }
      out += q; i++; continue;
    }
    out += c; i++;
  }
  return out;
}

const lastName = (expr) => {
  const names = expr.replace(/\([^()]*\)/g, '').match(/[A-Za-z_$][\w$]*/g) ?? [];
  return names[names.length - 1] ?? '';
};
export const normalise = (line) => line.trim().replace(/\s+/g, ' ');

/** Findings in one file's source: [{ line, text, expr }]. */
export function findInSource(src) {
  if (!READS.test(src)) return [];
  const raw = src.split('\n');
  const code = stripCode(src).split('\n');
  const out = [];
  code.forEach((l, idx) => {
    if (SUPPRESS.test(raw[idx] ?? '')) return;
    for (const m of l.matchAll(PATTERN)) {
      if (isCountish(lastName(m[1]))) { out.push({ line: idx + 1, text: normalise(raw[idx]), expr: m[1].trim() }); break; }
    }
  });
  return out;
}

function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    const st = statSync(p);
    if (st.isDirectory()) { if (f !== 'node_modules' && f !== '__fixtures__') walk(p, acc); }
    else if (/\.(ts|tsx|mjs|js)$/.test(f) && !/\.(test|spec)\.(ts|tsx|mjs|js)$/.test(f) && !/\.d\.ts$/.test(f)) acc.push(p);
  }
  return acc;
}

export function scan(root = process.cwd()) {
  const findings = [];
  for (const r of ROOTS) for (const f of walk(join(root, r))) {
    for (const x of findInSource(readFileSync(f, 'utf8'))) findings.push({ file: relative(root, f), ...x });
  }
  return findings;
}

/** Allowlist match by (file, normalised text), counting duplicates. Returns the findings NOT covered. */
export function newFindings(findings, allow) {
  const budget = new Map();
  for (const a of allow) { const k = `${a.file}\u0000${a.pattern}`; budget.set(k, (budget.get(k) ?? 0) + 1); }
  return findings.filter((f) => {
    const k = `${f.file}\u0000${f.text}`;
    const left = budget.get(k) ?? 0;
    if (left > 0) { budget.set(k, left - 1); return false; }
    return true;
  });
}

function selfTest() {
  const cases = [
    ["const n = data.total ?? 0; await sb.from('x')", 1],
    // Built by concatenation so audit-supabase-errors (which reads raw text) does not flag this fixture itself.
    ["const { count } = await sb.from('t').select('*', { count: 'exact', head: true }); return count " + '|' + "| 0;", 1],
    ["const r = await fetch(u); const amt = r.awards?.amount ?? 0;", 1],
    ["await sb.from('t'); const page = opts.page ?? 0; const offset = start || 0;", 0],         // not count-like
    ["const total = rows.length ?? 0;", 0],                                                    // no read in file
    ["await sb.from('t'); // const n = data.total ?? 0", 0],                                   // comment
    ["await sb.from('t'); const s = 'x.total ?? 0';", 0],                                      // string
    ["await sb.from('t'); const n = data.total ?? 0; // zero-ok: an empty cohort is a real zero here", 0],
    ["await sb.from('t'); const n = data.total ?? 0.5;", 0],
    ["await sb.from('t'); const n = Number(row.obligated_amount) || 0;", 0],                    // Number(...) result is not a name chain tail match
    ["await sb.from('t'); const n = row.total_obligated || 0;", 1],
  ];
  let bad = 0;
  for (const [src, want] of cases) {
    const got = findInSource(src).length;
    if (got !== want) { bad++; console.error(`✗ self-test: expected ${want}, got ${got}: ${src}`); }
  }
  const allow = [{ file: 'a.ts', pattern: 'x ?? 0', reason: 'r' }];
  const nf = newFindings([{ file: 'a.ts', text: 'x ?? 0' }, { file: 'a.ts', text: 'x ?? 0' }], allow);
  if (nf.length !== 1) { bad++; console.error('✗ self-test: a duplicate line beyond the allowlist count must be NEW'); }
  if (bad) process.exit(1);
  console.log(`✓ unknown-zero self-test: ${cases.length + 1} cases`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) return selfTest();
  const findings = scan();
  const allow = existsSync(ALLOWLIST) ? JSON.parse(readFileSync(ALLOWLIST, 'utf8')).entries ?? [] : [];
  for (const a of allow) if (!a.reason || a.reason.trim().length < 10) { console.error(`✗ allowlist entry without a reason: ${a.file}: ${a.pattern}`); process.exit(1); }

  if (args.includes('--list')) {
    for (const f of findings) console.log(`${f.file}:${f.line}  ${f.text}`);
    console.log(`(${findings.length} finding(s))`);
    return;
  }
  if (args.includes('--update-allowlist')) {
    const reasons = new Map(allow.map((a) => [`${a.file}\u0000${a.pattern}`, a.reason]));
    const entries = findings.map((f) => ({ file: f.file, pattern: f.text, reason: reasons.get(`${f.file}\u0000${f.text}`) ?? GRANDFATHER_REASON }));
    writeFileSync(ALLOWLIST, `${JSON.stringify({ about: 'Grandfathered `?? 0` / `|| 0` on counts/amounts read from a DB or API (scripts/audit-unknown-zero.mjs). Match = file + whitespace-normalised line text. Fixing a site: delete its entry.', count: entries.length, entries }, null, 2)}\n`);
    console.log(`allowlist written: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`);
    return;
  }
  const fresh = newFindings(findings, allow);
  const stale = allow.length - (findings.length - fresh.length);
  if (fresh.length) {
    console.error(`\x1b[31m✗ ${fresh.length} NEW unknown-as-zero site(s)\x1b[0m — a count/total/amount from a read coalesced to 0:`);
    for (const f of fresh) console.error(`  ${f.file}:${f.line}  ${f.text}`);
    console.error('\n  Fix: keep null (= unknown) and show it as unknown, or bind and check the read\'s error.');
    console.error('  If 0 really is the truth on that line, say why inline:  // zero-ok: <reason>');
    process.exit(1);
  }
  console.log(`\x1b[32m✓ unknown-zero: no NEW sites\x1b[0m (${findings.length} found, ${allow.length} allowlisted${stale > 0 ? `, ${stale} allowlist entr${stale === 1 ? 'y' : 'ies'} no longer match — fixed? run --update-allowlist to drop` : ''})`);
}

main();

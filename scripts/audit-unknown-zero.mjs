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
 * `bqQuery`, `queryCached`, `searchRecipients`, `usaspending`). Tests excluded; see SCAN ROOTS below.
 * It is wider than audit-supabase-errors rule B (which only sees a destructured `count`).
 * SCAN ROOTS: src/lib, src/app/api, src/mcp, src/components, and src/app/opportunity-map. The last is scanned in embedded
 * mode (quoted/templated script text is code) and also reads template.html, the Map page's real markup + script
 * (template-html.ts is generated from it and skipped).
 * Also caught: `Number(x.total) || 0` (and parseInt/parseFloat/Math.round… — judged by the ARGUMENT), a coalesce inside a
 * template literal (`${data.total ?? 0}`), and an operator on the line after its expression (`x.total\n  ?? 0`).
 *
 * OUT OF SCOPE (known gaps — review by hand): destructuring defaults (`const { total = 0 } = row`), parameter defaults,
 * ternaries (`x ? x : 0`, `x == null ? 0 : x`), `Math.max(x ?? 0, …)` where the coalesce is on a non-count name,
 * `?? '0'` / `|| 0n` / `?? 0.0`, reduce seeds (`.reduce(fn, 0)`), coalesces on names that are not count-like
 * (`row.v ?? 0`), and files that read data only through a helper this gate does not recognise as a read.
 *
 * RATCHET: the allowlist's `count` may only go down. A stale entry (its site was fixed) fails the gate until removed with
 * --prune, so a fixed site's entry cannot be silently reused by a new site with the same text; an allowlist with more
 * entries than its recorded count fails; --update-allowlist refuses to grow it without --allow-growth (for a reviewed
 * detector change only).
 *
 * Grandfathered sites live in tests/fixtures/unknown-zero-allowlist.json — one entry per site: the file, the exact
 * line text (whitespace-normalised, so moving a line does not break it) and a reason. Only NEW sites fail.
 * A deliberate zero on a new line is allowed with an inline reason of 10+ characters: `// zero-ok: <why 0 is the truth here>`.
 * The right fix is usually to keep null ("unknown") and render it as unknown, or bind and check the read's error.
 *
 * Run:  node scripts/audit-unknown-zero.mjs               gate mode (exit 1 on a new site, a stale entry or growth)
 *       node scripts/audit-unknown-zero.mjs --list        every finding, allowlisted or not
 *       node scripts/audit-unknown-zero.mjs --prune       drop stale entries (only removes; count goes down)
 *       node scripts/audit-unknown-zero.mjs --update-allowlist [--allow-growth]   rewrite from the current set
 *       node scripts/audit-unknown-zero.mjs --self-test   the detector against fixed examples
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOTS = ['src/lib', 'src/app/api', 'src/mcp', 'src/components', 'src/app/opportunity-map'];
/**
 * Roots whose browser code is shipped as JavaScript TEXT (the Map page builds its client script as strings in route.ts
 * and account-menu.ts, and its page markup lives in template.html). Ordinary scanning strips string contents, so a
 * client fallback like `d.totalInView||0` — the #3263 bug, which undid a correct server fix — was invisible. Here
 * backticks, single quotes and double quotes are opened so script text in a template literal, a quoted string or an
 * HTML <script> is scanned as code, and the read check is skipped (the script's data comes from fetches anywhere on the
 * page). Trade-off: ordinary server code in these files is scanned with its strings as code too. Added 2026-12-12
 * (issue #3325).
 */
const EMBEDDED_SCRIPT_ROOTS = ['src/app/opportunity-map'];
const EMBEDDED_EXTS = /\.(ts|tsx|mjs|js|html)$/;
// template-html.ts is generated from template.html (scripts/gen-template-html.mjs; the pre-push gate checks sync). The
// source .html is scanned instead, so one site is never grandfathered twice.
const GENERATED_FILES = new Set(['template-html.ts']);
const ALLOWLIST = 'tests/fixtures/unknown-zero-allowlist.json';
const SCOPE_WIDEN_REASON = 'grandfathered 2026-12-12 when the gate widened to src/components and the Map page embedded script (issue #3325): pre-existing client fallbacks, not yet triaged. Fix by keeping null = unknown and rendering it as unknown, then delete this entry.';
const CLIENT_ROOT = /^src\/(components|app\/opportunity-map)\//;
const GRANDFATHER_REASON = 'grandfathered 2026-11-29 when the gate shipped: pre-existing debt, not yet reviewed (tasks/silent-failure-followups-2026-07-16.md). Fix by keeping null = unknown, then delete this entry.';

const COUNTISH = /(count|total|sum|amount|obligat|spend|dollars|value|revenue|^num(?!ber)|num_|qty|quantity|awards?$|contracts?$|^n$)/i;
// camelCase numFoo is case-sensitive (with /i, num[A-Z] would also match 'Number').
const isCountish = (name) => COUNTISH.test(name) || /num[A-Z]/.test(name);
const READS = /\.from\(|\.rpc\(|\bfetch\(|\bbqQuery\b|\bqueryCached\b|\bsearchRecipients\b|usaspending/i;
// <expr> ?? 0 | <expr> || 0, where expr is a name / property chain / call result; 0 not followed by . or digit.
const PATTERN = /([A-Za-z_$][\w$]*(?:\s*(?:\?\.|\.)\s*[A-Za-z_$][\w$]*|\[[^\]\n]{1,40}\]|\([^()\n]{0,60}\))*)\s*(\?\?|\|\|)\s*0(?![\d.\w])/g;
// The reason must say something (10+ characters): `// zero-ok: ok` does not count.
const SUPPRESS = /\/\/\s*zero-ok:\s*\S.{9,}/;

/**
 * Remove comments and string contents so quoted examples never count. Keeps line structure. Inside a template literal,
 * `${ ... }` expressions are KEPT as code (a `${data.total ?? 0}` in a message is the same fabrication).
 */
export function stripCode(src, opts = {}) {
  let out = '';
  let i = 0;
  const n = src.length;
  const template = () => { // at the char after the opening backtick; consumes through the closing backtick
    out += '`';
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') {
        out += '${'; i += 2;
        code(1);
        continue;
      }
      out += src[i] === '\n' ? '\n' : '';
      i++;
    }
    out += '`'; i++;
  };
  const regexAllowed = () => {
    // Embedded mode has no string delimiters left to protect (quotes are spaces), and a root-relative URL such as
    // `href="/pricing"` looks exactly like a regex start: skipping a "regex" there swallowed live script up to the next `/`.
    if (opts.urlSlashes) return false;
    const prev = out.replace(/\s+$/, '').slice(-1);
    return /[(,=:[!&|?{};+\-*%<>~^]|^$/.test(prev);
  };
  // Copies code until depth returns to 0 on a '}' (depth=0: until end of input).
  const code = (depth) => {
    while (i < n) {
      const c = src[i], d = src[i + 1];
      if (c === '/' && d === '/' && !(opts.urlSlashes && src[i - 1] === ':')) { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ''; i++; } i += 2; continue; }
      // A regex literal (`/"/g`) is skipped whole: its quotes and backticks are not string delimiters. A '/' starts a
      // regex when the previous significant character cannot end an operand.
      if (c === '/' && d !== '/' && d !== '*' && regexAllowed()) {
        let j = i + 1, cls = false;
        while (j < n && src[j] !== '\n') {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; else if (src[j] === '/' && !cls) break;
          j++;
        }
        if (j < n && src[j] === '/') { out += '/r/'; i = j + 1; while (i < n && /[a-z]/i.test(src[i])) i++; continue; }
      }
      if (c === "'" || c === '"') {
        const q = c; out += q; i++;
        while (i < n && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') { i += 2; continue; } i++; }
        // A quote that never closes on its line (e.g. inside a regex literal) ends at the line break, which is KEPT so
        // line numbers stay aligned with the source.
        out += q; if (src[i] === q) i++; continue;
      }
      if (c === '`') { i++; template(); continue; }
      if (depth > 0 && c === '{') depth++;
      if (depth > 0 && c === '}') { depth--; if (depth === 0) { out += '}'; i++; return; } }
      out += c; i++;
    }
  };
  code(0);
  return out;
}

// Number(x.total) || 0 — the most common real form — is judged by its ARGUMENT, not by "Number".
const COERCE = /^(?:Number|parseInt|parseFloat|toNumber|Math\s*\.\s*(?:round|floor|ceil|abs|trunc))\s*\(([\s\S]*)\)$/;
const lastName = (expr) => {
  const e = expr.trim();
  const c = COERCE.exec(e);
  if (c) return lastName(c[1].split(',')[0]);
  const names = e.replace(/\([^()]*\)/g, '').match(/[A-Za-z_$][\w$]*/g) ?? [];
  return names[names.length - 1] ?? '';
};
export const normalise = (line) => line.trim().replace(/\s+/g, ' ');

/**
 * Findings in one file's source: [{ line, text, expr }], at most one per line. Matched over the whole stripped file, so
 * an operator on the line after its expression (`x.total\n  ?? 0`) is caught; the finding's line is the operator's.
 */
export function findInSource(src, opts = {}) {
  if (!opts.embeddedScript && !READS.test(src)) return [];
  const raw = src.split('\n');
  // Embedded mode: replace every quote and backtick with a space (same length, so lines stay aligned) so script text
  // held in a template literal, a single- or double-quoted string, or an HTML <script> is code. `//` right after a
  // colon is a URL, not a comment.
  const code = stripCode(opts.embeddedScript ? src.replace(/[`'"]/g, ' ') : src, { urlSlashes: opts.embeddedScript });
  const lineAt = (idx) => { let l = 1; for (let k = 0; k < idx; k++) if (code.charCodeAt(k) === 10) l++; return l; };
  const seen = new Set();
  const out = [];
  for (const m of code.matchAll(PATTERN)) {
    if (!isCountish(lastName(m[1]))) continue;
    const opLine = lineAt(m.index + m[0].length - 1);
    const exprLine = lineAt(m.index);
    if (seen.has(opLine)) continue;
    if (SUPPRESS.test(raw[opLine - 1] ?? '') || SUPPRESS.test(raw[exprLine - 1] ?? '')) continue;
    seen.add(opLine);
    out.push({ line: opLine, text: normalise(raw[opLine - 1] ?? ''), expr: m[1].trim().replace(/\s+/g, ' ') });
  }
  return out;
}

function walk(dir, acc = [], exts = /\.(ts|tsx|mjs|js)$/) {
  if (!existsSync(dir)) return acc;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    const st = statSync(p);
    if (st.isDirectory()) { if (f !== 'node_modules' && f !== '__fixtures__') walk(p, acc, exts); }
    else if (GENERATED_FILES.has(f)) continue;
    else if (exts.test(f) && !/\.(test|spec)\.(ts|tsx|mjs|js)$/.test(f) && !/\.d\.ts$/.test(f)) acc.push(p);
  }
  return acc;
}

export function scan(root = process.cwd()) {
  const findings = [];
  for (const r of ROOTS) {
    const embeddedScript = EMBEDDED_SCRIPT_ROOTS.includes(r);
    for (const f of walk(join(root, r), [], embeddedScript ? EMBEDDED_EXTS : undefined)) {
      for (const x of findInSource(readFileSync(f, 'utf8'), { embeddedScript })) findings.push({ file: relative(root, f), ...x });
    }
  }
  return findings;
}

/** Allowlist match by (file, normalised text), counting duplicates. */
export function matchAllowlist(findings, allow) {
  const budget = new Map();
  for (const a of allow) { const k = `${a.file}\u0000${a.pattern}`; budget.set(k, (budget.get(k) ?? 0) + 1); }
  const fresh = findings.filter((f) => {
    const k = `${f.file}\u0000${f.text}`;
    const left = budget.get(k) ?? 0;
    if (left > 0) { budget.set(k, left - 1); return false; }
    return true;
  });
  // Entries left over match nothing any more: the site was fixed (or its line changed). They must be removed, or a
  // fixed site's entry could be silently reused by a NEW site with the same text.
  const stale = [];
  const left = new Map(budget);
  for (const a of allow) {
    const k = `${a.file}\u0000${a.pattern}`;
    if ((left.get(k) ?? 0) > 0) { stale.push(a); left.set(k, left.get(k) - 1); }
  }
  return { fresh, stale };
}
export const newFindings = (findings, allow) => matchAllowlist(findings, allow).fresh;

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
    ["await sb.from('t'); const n = Number(row.obligated_amount) || 0;", 1],                    // judged by its argument
    ["await sb.from('t'); const n = parseInt(r.award_count, 10) || 0;", 1],
    ["await sb.from('t'); const n = Number(opts.page) || 0;", 0],                               // argument not count-like
    ["await sb.from('t'); const msg = `paid ${data.total ?? 0} dollars`;", 1],                 // inside a template literal
    ["await sb.from('t'); const msg = `paid ${'x.total ?? 0'}`;", 0],                          // a string inside ${}
    ["await sb.from('t');\nconst n = data.total\n  ?? 0;", 1],                                // operator on the next line
    ["await sb.from('t'); const n = data.total ?? 0; // zero-ok: ok", 1],                      // reason too short
    ["await sb.from('t'); const re = /'/;\nconst n = data.total ?? 0;", 1],                     // an unclosed quote must not shift lines
    ["await sb.from('t'); const q = `${v.replace(/\"/g, '')}`;\nconst n = data.total ?? 0;", 1], // regex literal with a quote inside ${}
    ["await sb.from('t'); const half = a / b; const n = data.total ?? 0;", 1],                 // division is not a regex
    ["await sb.from('t'); const n = row.total_obligated || 0;", 1],
  ];
  let bad = 0;
  for (const [src, want] of cases) {
    const got = findInSource(src).length;
    if (got !== want) { bad++; console.error(`✗ self-test: expected ${want}, got ${got}: ${src}`); }
  }
  const allow = [{ file: 'a.ts', pattern: 'x ?? 0', reason: 'r' }];
  const nf = newFindings([{ file: 'a.ts', text: 'x ?? 0' }, { file: 'a.ts', text: 'x ?? 0' }], allow);
  const shifted = findInSource("await sb.from('t'); const re = /'/;\nconst n = data.total ?? 0;");
  if (shifted[0]?.line !== 2) { bad++; console.error('✗ self-test: the finding must stay on line 2 after an unclosed quote'); }
  if (nf.length !== 1) { bad++; console.error('✗ self-test: a duplicate line beyond the allowlist count must be NEW'); }
  const two = [{ file: 'a.ts', pattern: 'x ?? 0', reason: 'r' }, { file: 'a.ts', pattern: 'x ?? 0', reason: 'r' }, { file: 'b.ts', pattern: 'y ?? 0', reason: 'r' }];
  const m = matchAllowlist([{ file: 'a.ts', text: 'x ?? 0' }], two);
  if (m.fresh.length !== 0 || m.stale.length !== 2) { bad++; console.error(`✗ self-test: fixed sites must surface as stale (got ${m.stale.length})`); }
  const ratchet = [
    [checkAgainstBase(561, 561, []), true], [checkAgainstBase(560, 561, []), true], [checkAgainstBase(562, 561, []), false],
    [checkAgainstBase(562, 561, [GROWTH_LABEL]), true], [checkAgainstBase(10, null, []), false],
  ];
  ratchet.forEach(([r, want], k) => { if (r.ok !== want) { bad++; console.error(`✗ self-test: base ratchet case ${k} expected ok=${want}`); } });
  const L = (n, extra = []) => ({ count: n, entries: [...Array.from({ length: n - extra.length }, (_, i) => ({ file: 'a.ts', pattern: `x${i}` })), ...extra] });
  const swap = checkAgainstBase(L(3, [{ file: 'b.ts', pattern: 'new' }]), L(3), []);
  if (swap.ok) { bad++; console.error('✗ self-test: a swapped-in entry at the same count must fail without the label'); }
  if (!checkAgainstBase(L(3, [{ file: 'b.ts', pattern: 'new' }]), L(3), [GROWTH_LABEL]).ok) { bad++; console.error('✗ self-test: the label allows a new entry'); }
  if (!checkAgainstBase(L(2), L(3), []).ok) { bad++; console.error('✗ self-test: a pruned allowlist must pass'); }
  const fake = (files) => (args) => {
    if (args[0] === 'show') { if (args[1] in files) return files[args[1]]; throw new Error('missing'); }
    if (args[0] === 'rev-parse') { if (files.__ref) return 'sha'; throw new Error('no ref'); }
    return '';
  };
  if (baseCount('origin/main', fake({ [`origin/main:${ALLOWLIST}`]: '{"count":7}' })) !== 7) { bad++; console.error('✗ self-test: baseCount read'); }
  if (baseCount('origin/main', fake({ __ref: true })) !== 'absent') { bad++; console.error('✗ self-test: allowlist absent on base = absent'); }
  if (!checkAgainstBase(561, 'absent', []).ok) { bad++; console.error('✗ self-test: introducing the allowlist must pass'); }
  if (baseCount('origin/main', fake({})) !== null) { bad++; console.error('✗ self-test: unreadable base = null'); }
  // Issue #3325: client fallbacks. (1) A component under src/components that fetches and coalesces a count is scanned.
  const tmp = mkdtempSync(join(tmpdir(), 'uz-'));
  mkdirSync(join(tmp, 'src/components'), { recursive: true });
  writeFileSync(join(tmp, 'src/components/Panel.tsx'), "const d = await (await fetch(u)).json(); setTotal(d.count " + '|' + "| 0);\n");
  const compHits = scan(tmp).filter((f) => f.file === join('src/components', 'Panel.tsx'));
  if (compHits.length !== 1) { bad++; console.error(`✗ self-test: a component's client fallback must be flagged (got ${compHits.length})`); }
  // (2) The Map page's client script lives inside template strings: the #3263 form must be flagged there, and only there.
  const embedded = "const JS = `fetch(u).then(function(d){ var inview = d.totalInView" + '|' + "|0; })`;";
  if (findInSource(embedded, { embeddedScript: true }).length !== 1) { bad++; console.error('✗ self-test: an embedded-script fallback must be flagged'); }
  if (findInSource(embedded).length !== 0) { bad++; console.error('✗ self-test: outside embedded roots, template text stays a string'); }
  mkdirSync(join(tmp, 'src/app/opportunity-map'), { recursive: true });
  writeFileSync(join(tmp, 'src/app/opportunity-map/route.ts'), embedded + '\n');
  if (scan(tmp).filter((f) => f.file.startsWith(join('src/app/opportunity-map'))).length !== 1) { bad++; console.error('✗ self-test: the Map route must be scanned in embedded mode'); }
  // (3) Map script held in a single- or double-quoted string (PIN_JS, ACCOUNT_MENU_JS build the script that way) is scanned.
  const quotedSingle = "const PIN_JS = '<script>' + 'var n=d.totalInView" + '|' + "|0;' + '</script>';";
  const quotedDouble = 'const T = "<script>var v=Number(o.valueNum)' + '|' + '|0;</script>";';
  if (findInSource(quotedSingle, { embeddedScript: true }).length !== 1) { bad++; console.error('✗ self-test: a single-quoted Map script must be scanned'); }
  if (findInSource(quotedDouble, { embeddedScript: true }).length !== 1) { bad++; console.error('✗ self-test: a double-quoted Map script must be scanned'); }
  if (findInSource(quotedSingle).length !== 0) { bad++; console.error('✗ self-test: outside embedded roots, quoted text stays a string'); }
  writeFileSync(join(tmp, 'src/app/opportunity-map/quoted.ts'), quotedSingle + '\n');
  if (scan(tmp).filter((f) => f.file === join('src/app/opportunity-map', 'quoted.ts')).length !== 1) { bad++; console.error('✗ self-test: a quoted Map script file must be scanned by scan()'); }
  // Quoting does not hide a URL or HTML from the scan, and does not eat the rest of the line.
  if (findInSource("const T = '<a href=\"https://x.test/a\">' + 'x</a>' + (d.total" + '|' + "|0);", { embeddedScript: true }).length !== 1) { bad++; console.error('✗ self-test: https:// in a string is not a comment'); }
  if (findInSource("const T = '<div>' + (d.total" + '|' + "|0) + '</div>';", { embeddedScript: true }).length !== 1) { bad++; console.error('✗ self-test: </div> in a string is not a regex'); }
  // Root-relative URLs (`href="/pricing"`) must not open a bogus regex that swallows live script up to the next `/`.
  const rootRel = [
    '<a href="/opportunity-map">${d.total ' + '|' + '| 0}</a>',
    "'<a href=\"/map\">' + (d.total " + '|' + "| 0) + '</a>'",
    'location.href="/pricing"; var n=d.total' + '|' + '|0; location.href="/app";',
    "fetch('/api').then(d => d.total " + '|' + "| 0); // comment",
  ];
  rootRel.forEach((src, k) => { if (findInSource(src, { embeddedScript: true }).length !== 1) { bad++; console.error(`✗ self-test: root-relative URL case ${k} must still flag the fallback: ${src}`); } });
  // (4) The Map page's real script is template.html (template-html.ts is generated from it and is skipped, so a site is
  // never grandfathered twice).
  writeFileSync(join(tmp, 'src/app/opportunity-map/template.html'), '<html><body><script>\nfunction f(o){\n  var v=Number(o.valueNum)' + '|' + '|0;\n}\n</script></body></html>\n');
  writeFileSync(join(tmp, 'src/app/opportunity-map/template-html.ts'), 'export const T = "<script>var v=Number(o.valueNum)' + '|' + '|0;</script>";\n');
  const tplHits = scan(tmp).filter((f) => /template/.test(f.file));
  if (tplHits.length !== 1 || tplHits[0].file !== join('src/app/opportunity-map', 'template.html') || tplHits[0].line !== 3) { bad++; console.error(`✗ self-test: template.html must be scanned (once, at its own line) and template-html.ts skipped (got ${JSON.stringify(tplHits)})`); }
  rmSync(tmp, { recursive: true, force: true });
  // The exit check comes LAST so every case above can fail the run (the #3325 cases once ran after it and could not).
  if (bad) process.exit(1);
  console.log(`✓ unknown-zero self-test: ${cases.length + 3 + ratchet.length + 7 + 15} cases`);
}

function readAllowlist() {
  if (!existsSync(ALLOWLIST)) return { count: 0, entries: [] };
  const j = JSON.parse(readFileSync(ALLOWLIST, 'utf8'));
  return { count: Number.isInteger(j.count) ? j.count : -1, entries: j.entries ?? [] };
}

function writeAllowlist(entries) {
  writeFileSync(ALLOWLIST, `${JSON.stringify({
    about: 'Grandfathered `?? 0` / `|| 0` on counts/amounts read from a DB or API (scripts/audit-unknown-zero.mjs). Match = file + whitespace-normalised line text. RATCHET: `count` may only go down; a stale entry fails the gate. Fixing a site: run --prune.',
    count: entries.length,
    entries,
  }, null, 2)}\n`);
}

export const GROWTH_LABEL = 'allowlist-growth-reviewed';

/**
 * The allowlist on the base branch (default origin/main): { count, entries }, 'absent' when the base has no allowlist yet
 * (this PR introduces it), or null when it cannot be read. Fetches the base once (CI checks out a shallow clone).
 */
export function baseAllowlist(ref = 'origin/main', git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }), file = ALLOWLIST) {
  const show = () => git(['show', `${ref}:${file}`]);
  let text;
  try { text = show(); } catch {
    try { git(['fetch', '--quiet', '--depth=1', 'origin', ref.replace(/^origin\//, '')]); } catch { /* fall through */ }
    try { text = show(); } catch {
      // Distinguish "file not on base" (new allowlist) from "base unreadable" (unknown → null).
      try { git(['rev-parse', '--verify', ref]); return 'absent'; } catch { return null; }
    }
  }
  try {
    const j = JSON.parse(text);
    return Number.isInteger(j.count) ? { count: j.count, entries: Array.isArray(j.entries) ? j.entries : [] } : null;
  } catch { return null; }
}

/** Back-compat: the base count only (number), 'absent' or null. */
export function baseCount(ref, git, file = ALLOWLIST) {
  const b = baseAllowlist(ref, git, file);
  return b && typeof b === 'object' ? b.count : b;
}

/** Entries in `local` that the base does not have (multiset: a duplicated line counts twice). */
export function entriesNotOnBase(local, base) {
  const budget = new Map();
  for (const e of base) { const k = `${e.file}\u0000${e.pattern}`; budget.set(k, (budget.get(k) ?? 0) + 1); }
  return local.filter((e) => {
    const k = `${e.file}\u0000${e.pattern}`;
    const left = budget.get(k) ?? 0;
    if (left > 0) { budget.set(k, left - 1); return false; }
    return true;
  });
}

/** PR labels from the GitHub Actions event payload (empty outside a pull_request event). */
export function prLabels() {
  try {
    const ev = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8'));
    return (ev.pull_request?.labels ?? []).map((l) => l.name);
  } catch { return []; }
}

/**
 * Cross-branch ratchet. Without it, --allow-growth or a hand edit could grow the allowlist inside one PR.
 *   - the count may not exceed the base's;
 *   - (Reviewer B, S2 on #2747) no ENTRY may appear that the base does not have: comparing counts alone let a PR fix one
 *     site and reuse its slot for a new one.
 * Either needs the PR label `allowlist-growth-reviewed`, which only the release controller adds after a HIGH review (gate
 * allowlists are HIGH risk, #2734). A line edited elsewhere (same site, new text) also counts as a new entry: re-baselining
 * it needs the label, or fix the site. An unreadable base is UNKNOWN and fails closed.
 * `local` / `base` may be counts (numbers) or { count, entries }.
 */
export function checkAgainstBase(local, base, labels) {
  if (base == null) return { ok: false, line: `✗ cannot read the allowlist on the base branch: the ratchet cannot be verified (unknown is not a pass)` };
  const localCount = typeof local === 'number' ? local : local.count;
  if (base === 'absent') return { ok: true, line: `⚠ no allowlist on the base branch yet: this change introduces it with ${localCount} entries (reviewed with the gate itself)` };
  const baseCountN = typeof base === 'number' ? base : base.count;
  const added = typeof local === 'object' && typeof base === 'object' ? entriesNotOnBase(local.entries, base.entries) : [];
  const labelled = labels.includes(GROWTH_LABEL);
  const problems = [];
  if (localCount > baseCountN) problems.push(`count grows ${baseCountN} → ${localCount}`);
  if (added.length) problems.push(`${added.length} entr${added.length === 1 ? 'y' : 'ies'} not on the base: ${added.slice(0, 5).map((e) => `${e.file}: ${e.pattern.slice(0, 80)}`).join(' | ')}`);
  if (!problems.length) return { ok: true, line: `✓ allowlist ratchet: ${localCount} ≤ base ${baseCountN}, no new entries` };
  if (labelled) return { ok: true, line: `⚠ allowlist change allowed by the '${GROWTH_LABEL}' label (HIGH review): ${problems.join('; ')}` };
  return { ok: false, line: `✗ allowlist versus the base branch: ${problems.join('; ')}. Fix the site(s) instead; a reviewed detector change needs the '${GROWTH_LABEL}' PR label (release controller, HIGH review).` };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) return selfTest();
  const bi = args.indexOf('--ratchet-base');
  if (bi >= 0) {
    const ref = args[bi + 1] ?? 'origin/main';
    const r = checkAgainstBase(readAllowlist(), baseAllowlist(ref), prLabels());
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
    // Only REMOVES entries that match nothing; never adds. The recorded count goes down with them.
    const drop = new Set(stale);
    const kept = allow.filter((a) => !drop.has(a));
    writeAllowlist(kept);
    console.log(`pruned ${stale.length} stale entr${stale.length === 1 ? 'y' : 'ies'}; allowlist now ${kept.length}`);
    return;
  }
  if (args.includes('--update-allowlist')) {
    const reasons = new Map(allow.map((a) => [`${a.file}\u0000${a.pattern}`, a.reason]));
    const entries = findings.map((f) => ({ file: f.file, pattern: f.text, reason: reasons.get(`${f.file}\u0000${f.text}`) ?? (CLIENT_ROOT.test(f.file) ? SCOPE_WIDEN_REASON : GRANDFATHER_REASON) }));
    if (entries.length > count && !args.includes('--allow-growth')) {
      console.error(`✗ refusing to grow the allowlist from ${count} to ${entries.length}: the ratchet only goes down.`);
      console.error('  Fix the new site(s), mark a true zero with // zero-ok: <reason>, or (detector change only, reviewed) pass --allow-growth.');
      process.exit(1);
    }
    writeAllowlist(entries);
    console.log(`allowlist written: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`);
    return;
  }

  let failed = false;
  if (allow.length > count) {
    console.error(`\x1b[31m✗ the allowlist has ${allow.length} entries but records count ${count}\x1b[0m: entries were added by hand. The ratchet only goes down.`);
    failed = true;
  }
  if (fresh.length) {
    console.error(`\x1b[31m✗ ${fresh.length} NEW unknown-as-zero site(s)\x1b[0m — a count/total/amount from a read coalesced to 0:`);
    for (const f of fresh) console.error(`  ${f.file}:${f.line}  ${f.text}`);
    console.error('\n  Fix: keep null (= unknown) and show it as unknown, or bind and check the read\'s error.');
    console.error('  If 0 really is the truth on that line, say why inline (10+ characters):  // zero-ok: <reason>');
    failed = true;
  }
  if (stale.length) {
    console.error(`\x1b[31m✗ ${stale.length} stale allowlist entr${stale.length === 1 ? 'y' : 'ies'}\x1b[0m (the site was fixed or its line changed). Remove with: node scripts/audit-unknown-zero.mjs --prune`);
    for (const a of stale.slice(0, 20)) console.error(`  ${a.file}: ${a.pattern}`);
    failed = true;
  }
  if (failed) process.exit(1);
  console.log(`\x1b[32m✓ unknown-zero: no NEW sites\x1b[0m (${findings.length} found, all ${allow.length} allowlisted; ratchet count ${count})`);
}

if (process.argv[1]?.endsWith('audit-unknown-zero.mjs')) main();

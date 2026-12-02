#!/usr/bin/env node
/**
 * audit-view-shape — a view that passes a toy test can still double-count or nested-loop on real rows.
 *
 * PR #2844's pilot_standard_evidence view did both, and its tests stayed green:
 *   - 83b96dc3e^ grouped DISTINCT ON by the candidate's own standard_ref, so
 *     real §12 → demo → real §9 counted both standards. 83b96dc3e walks each chain
 *     to one tip (DISTINCT ON (tip.root_id)) before that grouping.
 *   - 83b96dc3e then ORed `r.id = t.id` with one-sided predicates. That join cannot be
 *     hashed, so an all-real table nested-looped every row. a7156c833 orders the tip
 *     id first instead.
 *
 * The gate scans CREATE VIEW bodies in supabase/migrations. A hit already present in the
 * same file on origin/main is not new. An unreadable base fails closed. The self-test runs
 * the raw detector on the verbatim pre-fix and fixed views.
 *
 * Run:  node scripts/audit-view-shape.mjs
 *       node scripts/audit-view-shape.mjs --self-test
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = {
  chain: ['tests/fixtures/correct/view-chain-tip-83b96dc3e-parent.sql', 'b8d5666c1493af2c4720ca5d16f5fe6e31e86fb5ff83b56802cffe46f630bdfb', '83b96dc3e^'],
  or: ['tests/fixtures/correct/view-or-join-83b96dc3e.sql', '4eba9710efcd39458482527b3f82949ef0243423d148fbd9596b550805d39818', '83b96dc3e'],
  fixed: ['tests/fixtures/correct/view-fixed-a7156c833.sql', '4818178408591ea653dac741854c2c843a516551e64c173a32af1ed802d77c6a', 'a7156c833'],
};

export function stripSql(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '-' && src[i + 1] === '-') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (src[i] === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (src[i] === "'") {
      out += "'";
      i++;
      while (i < src.length) {
        if (src[i] === "'" && src[i + 1] === "'") { out += "''"; i += 2; continue; }
        out += src[i];
        if (src[i] === "'") { i++; break; }
        i++;
      }
      continue;
    }
    out += src[i];
    i++;
  }
  return out;
}

function matchParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function viewBodies(sql) {
  const text = stripSql(sql);
  const views = [];
  const re = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+([^\s(]+)/gi;
  for (const m of text.matchAll(re)) {
    const rest = text.slice(m.index);
    const as = /\bAS\b/i.exec(rest);
    if (!as) continue;
    const start = m.index + as.index + as[0].length;
    let depth = 0;
    let j = start;
    for (; j < text.length; j++) {
      if (text[j] === '(') depth++;
      else if (text[j] === ')') depth--;
      else if (text[j] === ';' && depth === 0) break;
    }
    views.push({ name: m[1], body: text.slice(start, j) });
  }
  return views;
}

function isTipIdentity(keys) {
  if (/\bstandard_ref\b/i.test(keys)) return false;
  return /\b(?:root_id|tip_id)\b/i.test(keys);
}

/** DISTINCT ON the candidate's own standard before the chain is one tip per root. */
export function chainTipHits(body) {
  if (!/\bWITH\s+RECURSIVE\b/i.test(body) || !/\bsupersedes_id\b/i.test(body)) return [];
  const distincts = [];
  for (const m of body.matchAll(/DISTINCT\s+ON\s*\(([^)]*)\)/gi)) distincts.push({ index: m.index, keys: m[1] });
  const hits = [];
  for (const d of distincts) {
    if (!/\bstandard_ref\b/i.test(d.keys)) continue;
    const reduced = distincts.some((earlier) => earlier.index < d.index && isTipIdentity(earlier.keys));
    if (!reduced) hits.push(`chain-tip: DISTINCT ON includes standard_ref before the chain is reduced to one tip (${d.keys.replace(/\s+/g, ' ').trim().slice(0, 120)}). Walk to the terminal row first — DISTINCT ON (tip.root_id) — then group by that row's standard. #2844, fixed at 83b96dc3e.`);
  }
  return hits;
}

/** Drop `(SELECT ...)` bodies. A correlated subquery is not the join being planned. */
function stripSubqueries(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(' && /^\(\s*select\b/i.test(text.slice(i))) {
      const close = matchParen(text, i);
      if (close < 0) { out += text.slice(i); break; }
      out += '(select)';
      i = close;
      continue;
    }
    out += text[i];
  }
  return out;
}

function hasCrossAliasEq(text) {
  const flat = stripSubqueries(text);
  for (const m of flat.matchAll(/\b([A-Za-z_][\w]*)\.([A-Za-z_][\w]*)\s*=\s*([A-Za-z_][\w]*)\.([A-Za-z_][\w]*)/g)) {
    if (m[1].toLowerCase() !== m[3].toLowerCase()) return true;
  }
  return false;
}

function splitOr(text) {
  const parts = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (depth === 0 && /^or\b/i.test(text.slice(i)) && (i === 0 || !/[A-Za-z0-9_]/i.test(text[i - 1]))) {
      parts.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function filterSpans(body) {
  const spans = [];
  for (const m of body.matchAll(/\bFILTER\s*\(/gi)) {
    const open = m.index + m[0].length - 1;
    const close = matchParen(body, open);
    if (close > open) spans.push([open, close]);
  }
  return spans;
}

function prevWord(body, index) {
  let i = index - 1;
  while (i >= 0 && /\s/.test(body[i])) i--;
  const end = i;
  while (i >= 0 && /[A-Za-z_]/.test(body[i])) i--;
  return body.slice(i + 1, end + 1).toUpperCase();
}

function wordEndingAt(body, index) {
  if (!/[A-Za-z_]/.test(body[index] ?? '')) return '';
  if (index + 1 < body.length && /[A-Za-z0-9_]/.test(body[index + 1])) return '';
  let i = index;
  while (i >= 0 && /[A-Za-z_]/.test(body[i])) i--;
  return body.slice(i + 1, index + 1);
}

/** Drop parenthesized OR groups so a leftover equality is one the planner can still hash. */
function withoutOrGroups(text) {
  const flat = stripSubqueries(text);
  let out = '';
  for (let i = 0; i < flat.length; i++) {
    if (flat[i] === '(') {
      const close = matchParen(flat, i);
      if (close > i && splitOr(flat.slice(i + 1, close)).length >= 2) {
        i = close;
        continue;
      }
    }
    out += flat[i];
  }
  return out;
}

/**
 * The ON/WHERE/HAVING text around this paren, with the paren itself removed.
 * A cross-alias equality that remains is an independent hash key.
 */
function hasIndependentHashKey(body, open, close) {
  let depth = 0;
  let start = 0;
  for (let i = open - 1; i >= 0; i--) {
    if (body[i] === ')') depth++;
    else if (body[i] === '(') {
      if (depth === 0) { start = i + 1; break; }
      depth--;
    } else if (depth === 0 && /^(WHERE|ON|HAVING|JOIN|SELECT|FROM|GROUP|ORDER|LIMIT|UNION|WINDOW)$/i.test(wordEndingAt(body, i))) {
      start = i + 1;
      break;
    }
  }
  depth = 0;
  let end = body.length;
  for (let i = close + 1; i < body.length; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')') {
      if (depth === 0) { end = i; break; }
      depth--;
    } else if (depth === 0 && /^(JOIN|WHERE|ON|HAVING|GROUP|ORDER|LIMIT|UNION|WINDOW|SELECT)\b/i.test(body.slice(i)) && (i === 0 || !/[A-Za-z0-9_]/.test(body[i - 1]))) {
      end = i;
      break;
    }
  }
  const remainder = `${body.slice(start, open)} ${body.slice(close + 1, end)}`;
  if (hasCrossAliasEq(withoutOrGroups(remainder))) return true;
  const clause = wordEndingAt(body, start - 1).toUpperCase();
  if (clause !== 'WHERE' && clause !== 'HAVING') return false;
  return priorOnHashes(body, start, aliasPairs(body.slice(open, close + 1)));
}

function aliasPairs(text) {
  const pairs = new Set();
  for (const m of stripSubqueries(text).matchAll(/\b([A-Za-z_][\w]*)\.[A-Za-z_][\w]*\s*=\s*([A-Za-z_][\w]*)\.[A-Za-z_][\w]*/g)) {
    if (m[1].toLowerCase() === m[2].toLowerCase()) continue;
    pairs.add([m[1].toLowerCase(), m[2].toLowerCase()].sort().join('\0'));
  }
  return pairs;
}

/** An ON equality between the same two aliases can hash the join a WHERE residual filters. A later join's key does not. */
function priorOnHashes(body, before, pairs) {
  if (!pairs.size) return false;
  const re = /\bON\b/gi;
  for (const m of body.matchAll(re)) {
    if (m.index >= before || parenDepth(body, m.index) !== 0) continue;
    const clause = readUntilClause(body, m.index + m[0].length);
    const keys = aliasPairs(clause);
    for (const pair of pairs) if (keys.has(pair)) return true;
  }
  return false;
}

function readUntilClause(body, start) {
  let depth = 0;
  for (let i = start; i < body.length; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')') {
      if (depth === 0) return body.slice(start, i);
      depth--;
    } else if (depth === 0 && /^(JOIN|WHERE|ON|HAVING|GROUP|ORDER|LIMIT|UNION|WINDOW|SELECT)\b/i.test(body.slice(i)) && !/[A-Za-z0-9_]/.test(body[i - 1] ?? '')) {
      return body.slice(start, i);
    }
  }
  return body.slice(start);
}

/**
 * An OR whose equality `a.col = b.col` is only in some branches cannot be hashed when that OR
 * is the join's only cross-table equality (WHERE / AND / OR / ON / HAVING / NOT). A separate
 * `a.id = b.id AND (a.category = b.category OR a.active)` keeps the hash key. A SELECT-list
 * expression such as `(a.id = b.id OR a.active) AS matches` is not a join predicate.
 * FILTER (WHERE ...) is a row predicate.
 */
export function orJoinHits(body) {
  const spans = filterSpans(body);
  const inFilter = (i) => spans.some(([a, b]) => i >= a && i <= b);
  const predicate = new Set(['WHERE', 'AND', 'OR', 'ON', 'HAVING', 'NOT']);
  const hits = [];
  const seen = new Set();
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '(' || inFilter(i) || !predicate.has(prevWord(body, i))) continue;
    const close = matchParen(body, i);
    if (close < 0) continue;
    const inner = body.slice(i + 1, close);
    const parts = splitOr(inner);
    if (parts.length < 2) continue;
    const flags = parts.map(hasCrossAliasEq);
    if (!(flags.some(Boolean) && flags.some((f) => !f))) continue;
    if (hasIndependentHashKey(body, i, close)) continue;
    const sample = inner.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (seen.has(sample)) continue;
    seen.add(sample);
    hits.push(orJoinMessage(sample));
  }
  for (const sample of bareOrSamples(body)) {
    if (seen.has(sample)) continue;
    seen.add(sample);
    hits.push(orJoinMessage(sample));
  }
  return hits;
}

function orJoinMessage(sample) {
  return `or-join: this OR keeps a cross-alias equality in only some branches (${sample}). The planner nested-loops that join. Order the chosen row first (ORDER BY (r.id = tip.tip_id) DESC) instead of OR-ing the join. #2844, fixed at a7156c833.`;
}

/** An OR written without parentheses, at the top of one ON/WHERE/HAVING clause. The next JOIN is a different clause. */
function bareOrSamples(body) {
  const samples = [];
  const re = /\b(ON|WHERE|HAVING)\b/gi;
  for (const m of body.matchAll(re)) {
    if (parenDepth(body, m.index) !== 0) continue;
    const start = m.index + m[0].length;
    let depth = 0;
    let end = body.length;
    for (let i = start; i < body.length; i++) {
      if (body[i] === '(') depth++;
      else if (body[i] === ')') {
        if (depth === 0) { end = i; break; }
        depth--;
      } else if (depth === 0 && /^(JOIN|WHERE|ON|HAVING|GROUP|ORDER|LIMIT|UNION|WINDOW|SELECT)\b/i.test(body.slice(i)) && !/[A-Za-z0-9_]/.test(body[i - 1] ?? '')) {
        end = i;
        break;
      }
    }
    const clause = body.slice(start, end);
    const parts = splitOr(clause);
    if (parts.length < 2) continue;
    const flags = parts.map(hasCrossAliasEq);
    if (!(flags.some(Boolean) && flags.some((f) => !f))) continue;
    if (/^(WHERE|HAVING)$/i.test(m[1]) && priorOnHashes(body, m.index, aliasPairs(clause))) continue;
    samples.push(clause.replace(/\s+/g, ' ').trim().slice(0, 160));
  }
  return samples;
}

function parenDepth(body, index) {
  let depth = 0;
  for (let i = 0; i < index; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')') depth--;
  }
  return depth;
}

export function viewHits(sql) {
  const hits = [];
  for (const view of viewBodies(sql)) {
    for (const hit of [...chainTipHits(view.body), ...orJoinHits(view.body)]) {
      hits.push({ view: view.name, hit });
    }
  }
  return hits;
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

function scanMigrations(ref) {
  const dir = join(ROOT, 'supabase/migrations');
  const fresh = [];
  let kept = 0;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.sql')) continue;
    const rel = `supabase/migrations/${name}`;
    const hits = viewHits(readFileSync(join(ROOT, rel), 'utf8'));
    if (!hits.length) continue;
    const base = baseText(ref, rel);
    if (base === undefined) return { unreadable: true, fresh, kept };
    const baseKeys = new Set((base == null ? [] : viewHits(base)).map((h) => `${h.view}\u0000${h.hit}`));
    for (const h of hits) {
      if (baseKeys.has(`${h.view}\u0000${h.hit}`)) kept++;
      else fresh.push(`${rel}: ${h.view}: ${h.hit}`);
    }
  }
  return { unreadable: false, fresh, kept };
}

function selfTest() {
  const failures = [];
  const load = (key) => readFileSync(join(ROOT, FIXTURES[key][0]), 'utf8');
  for (const [key, [file, sha, rev]] of Object.entries(FIXTURES)) {
    const text = load(key);
    if (createHash('sha256').update(text).digest('hex') !== sha) failures.push(`${file} sha256 changed`);
    try {
      git(['cat-file', '-e', `${rev}^{commit}`]);
      const sql = git(['show', `${rev}:supabase/migrations/20261201_pilot_outcomes_upgrade.sql`]);
      const start = sql.indexOf('CREATE VIEW public.pilot_standard_evidence');
      const fixtureStart = text.indexOf('CREATE VIEW public.pilot_standard_evidence');
      if (start < 0 || fixtureStart < 0 || sql.slice(start) !== text.slice(fixtureStart)) {
        // The migration continues after the view. Compare only the view statement.
        const view = sql.slice(start, sql.indexOf(';', start) + 1);
        const fixtureView = text.slice(fixtureStart, text.indexOf(';', fixtureStart) + 1);
        if (view !== fixtureView) failures.push(`${file} view text differs from ${rev}`);
        else console.log(`✓ ${file} matches ${rev}`);
      } else console.log(`✓ ${file} matches ${rev}`);
    } catch {
      console.log(`· ${rev} not in this clone; pinned sha256 still checked for ${file}`);
    }
  }
  const chain = viewHits(load('chain'));
  const or = viewHits(load('or'));
  const fixed = viewHits(load('fixed'));
  if (!chain.some((h) => h.hit.startsWith('chain-tip'))) failures.push(`chain-tip fixture was not flagged: ${JSON.stringify(chain)}`);
  else console.log('✓ 83b96dc3e^ view flagged: chain-tip');
  if (chain.some((h) => h.hit.startsWith('or-join'))) failures.push('chain-tip fixture was also flagged as or-join');
  if (!or.some((h) => h.hit.startsWith('or-join'))) failures.push(`OR-join fixture was not flagged: ${JSON.stringify(or)}`);
  else console.log('✓ 83b96dc3e view flagged: or-join');
  if (or.some((h) => h.hit.startsWith('chain-tip'))) failures.push('OR-join fixture was also flagged as chain-tip (the tip reduction should pass)');
  if (fixed.length) failures.push(`fixed view was flagged:\n${fixed.map((h) => h.hit).join('\n')}`);
  else console.log('✓ a7156c833 view passes both checks');

  const projection = `CREATE VIEW public.example AS
SELECT a.id, (a.id = b.id OR a.active) AS matches
FROM a
JOIN b ON a.id = b.a_id;`;
  if (viewHits(projection).length) failures.push('a SELECT-list OR was flagged as an or-join');
  else console.log('✓ a SELECT-list (a.id = b.id OR a.active) is not a join predicate');

  const hashed = `CREATE VIEW public.example AS
SELECT a.id
FROM a
JOIN b ON a.id = b.a_id AND (a.category = b.category OR a.active);`;
  if (viewHits(hashed).some((h) => h.hit.startsWith('or-join'))) failures.push('an OR beside an independent join equality was flagged');
  else console.log('✓ ON a.id = b.a_id AND (a.category = b.category OR a.active) keeps its hash key');

  const onlyOr = `CREATE VIEW public.example AS
SELECT a.id
FROM a
JOIN b ON (a.id = b.a_id OR a.active);`;
  if (!viewHits(onlyOr).some((h) => h.hit.startsWith('or-join'))) failures.push('an OR that is the whole join condition was not flagged');
  else console.log('✓ ON (a.id = b.a_id OR a.active) is flagged');

  const bare = [
    'SELECT a.id FROM a JOIN b ON a.id = b.id OR a.active',
    'SELECT a.id FROM a JOIN b ON a.active OR a.id = b.id',
    'SELECT a.id FROM a, b WHERE a.id = b.id OR a.active',
    'SELECT a.id FROM a JOIN b ON a.k = b.k AND a.id = b.id OR a.active',
  ];
  for (const sql of bare) {
    const view = `CREATE VIEW public.example AS ${sql};`;
    if (!viewHits(view).some((h) => h.hit.startsWith('or-join'))) failures.push(`unparenthesised OR was not flagged: ${sql}`);
  }
  if (!failures.some((f) => f.startsWith('unparenthesised'))) console.log('✓ unparenthesised OR join conditions are flagged');

  const laterJoin = `CREATE VIEW public.example AS
SELECT a.id FROM a JOIN b ON (a.id = b.id OR a.active) JOIN c ON c.id = a.id;`;
  const laterWhere = `CREATE VIEW public.example AS
SELECT a.id FROM a JOIN b ON (a.id = b.id OR a.active) WHERE a.k = c.k;`;
  if (!viewHits(laterJoin).some((h) => h.hit.startsWith('or-join'))) failures.push('an OR join followed by another JOIN was not flagged');
  else console.log('✓ JOIN b ON (a.id = b.id OR a.active) JOIN c is flagged');
  if (!viewHits(laterWhere).some((h) => h.hit.startsWith('or-join'))) failures.push('an OR join followed by WHERE was not flagged');
  else console.log('✓ JOIN b ON (a.id = b.id OR a.active) WHERE a.k = c.k is flagged');

  const whereResidual = `CREATE VIEW public.example AS
SELECT a.id FROM a JOIN b ON a.id = b.a_id WHERE (a.category = b.category OR a.active);`;
  const bareResidual = `CREATE VIEW public.example AS
SELECT a.id FROM a JOIN b ON a.id = b.a_id WHERE a.category = b.category OR a.active;`;
  if (viewHits(whereResidual).some((h) => h.hit.startsWith('or-join')) || viewHits(bareResidual).some((h) => h.hit.startsWith('or-join'))) {
    failures.push('a WHERE residual beside its own ON hash key was flagged');
  } else console.log('✓ WHERE (a.category = b.category OR a.active) keeps the ON a.id = b.a_id hash key');

  if (failures.length) {
    console.error(`✗ audit-view-shape self-test: ${failures.length} failure(s)`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log('✓ audit-view-shape self-test');
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  if (process.argv.includes('--self-test')) selfTest();
  else {
    const ref = 'origin/main';
    const { unreadable, fresh, kept } = scanMigrations(ref);
    if (unreadable) {
      console.error(`✗ cannot read ${ref}: the view-shape ratchet cannot be verified`);
      process.exit(1);
    }
    if (fresh.length) {
      console.error(`✗ ${fresh.length} new view shape hit(s)`);
      for (const line of fresh) console.error(`  ${line}`);
      process.exit(1);
    }
    console.log(`✓ view shape: no new chain-tip or OR-join hits (${kept} already on ${ref})`);
  }
}

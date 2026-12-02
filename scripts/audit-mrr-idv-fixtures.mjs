#!/usr/bin/env node
/**
 * audit-mrr-idv-fixtures — an MRR regression base-IDV fixture must look like a live IDV row.
 *
 * searchIDVContracts (src/lib/idv-search.ts) copies USASpending 'End Date' into endDate and
 * 'Award Amount' into awardAmount. On a base IDV those fields come back '' and 0. The ordering
 * deadline is 'Last Date to Order' (src/lib/recompete/usaspending-sync.ts), and that mapper does
 * not copy it. MRR-09's idv() helper filled both fields, so §16 treated a vehicle as dated and
 * priced. A later PR corrects the fixtures. This guard does not edit them. The self-test uses
 * pinned copies under tests/fixtures/correct/, so correcting the live files does not fail --self-test.
 *
 * A hit is a search_idv_contracts contract whose generatedId starts with CONT_IDV_ and whose
 * endDate is non-empty or whose awardAmount is not 0, or the idv() builder in build-fixtures.py
 * passing a date and an amount through. Task orders and definitive contracts are not base IDVs.
 *
 * Existing hits are not new. A hit whose award id (or the idv() builder) is already on
 * origin/main stays allowed. An unreadable base fails closed.
 *
 * Run:  node scripts/audit-mrr-idv-fixtures.mjs
 *       node scripts/audit-mrr-idv-fixtures.mjs --self-test
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = 'src/lib/mrr/__fixtures__/regression';
const BUILDER = `${FIXTURE_DIR}/build-fixtures.py`;

export function builderHits(src) {
  const start = src.search(/^def idv\(/m);
  if (start < 0) return [];
  const rest = src.slice(start + 1);
  const next = rest.search(/^def /m);
  const body = next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
  const end = body.match(/['"]endDate['"]\s*:\s*([^,\n]+)/);
  const amt = body.match(/['"]awardAmount['"]\s*:\s*([^,\n]+)/);
  const badEnd = end && !/^['"]{2}$/.test(end[1].trim());
  const badAmt = amt && amt[1].trim() !== '0';
  if (!badEnd && !badAmt) return [];
  const parts = [];
  if (badEnd) parts.push(`endDate is ${end[1].trim()}, not ''`);
  if (badAmt) parts.push(`awardAmount is ${amt[1].trim()}, not 0`);
  return [{
    key: 'idv',
    message: `${BUILDER}: idv() ${parts.join(' and ')}. Live searchIDVContracts copies USASpending 'End Date' ('') and 'Award Amount' (0). The ordering end is 'Last Date to Order', which that mapper does not copy into endDate.`,
  }];
}

export function contractHits(json, file) {
  let data;
  try { data = JSON.parse(json); } catch { return []; }
  const contracts = data?.tools?.search_idv_contracts?.contracts;
  if (!Array.isArray(contracts)) return [];
  const hits = [];
  for (const c of contracts) {
    const generated = String(c?.generatedId ?? '');
    if (!generated.startsWith('CONT_IDV_')) continue;
    const end = c.endDate;
    const amt = c.awardAmount;
    const badEnd = typeof end === 'string' && end !== '';
    const badAmt = typeof amt === 'number' && amt !== 0;
    if (!badEnd && !badAmt) continue;
    const id = String(c.awardId || generated);
    const parts = [];
    if (badEnd) parts.push(`endDate ${JSON.stringify(end)}`);
    if (badAmt) parts.push(`awardAmount ${amt}`);
    hits.push({
      key: id,
      message: `${file}: base IDV ${id} sets ${parts.join(' and ')}. Live rows from search_idv_contracts have endDate '' and awardAmount 0; ordering end is 'Last Date to Order'.`,
    });
  }
  return hits;
}

export function newHits(hits, baseHits) {
  if (baseHits === undefined) return { status: 'unreadable', hits };
  const known = new Set((baseHits ?? []).map((h) => h.key));
  const fresh = hits.filter((h) => !known.has(h.key));
  return { status: fresh.length ? 'new' : 'ok', hits: fresh, kept: hits.length - fresh.length };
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

function scan(ref) {
  const dir = join(ROOT, FIXTURE_DIR);
  const fresh = [];
  let kept = 0;
  const files = [BUILDER, ...readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => `${FIXTURE_DIR}/${d.name}/tools.json`)];
  for (const rel of files) {
    let src;
    try { src = readFileSync(join(ROOT, rel), 'utf8'); } catch { continue; }
    const hits = rel.endsWith('.py') ? builderHits(src) : contractHits(src, rel);
    if (!hits.length) continue;
    const base = baseText(ref, rel);
    if (base === undefined) return { unreadable: true, fresh, kept };
    const baseHits = base == null ? [] : (rel.endsWith('.py') ? builderHits(base) : contractHits(base, rel));
    const result = newHits(hits, baseHits);
    kept += result.kept ?? 0;
    for (const h of result.hits) fresh.push(h.message);
  }
  return { unreadable: false, fresh, kept };
}

function selfTest() {
  const failures = [];
  const builder = readFileSync(join(ROOT, 'tests/fixtures/correct/idv-builder-invented.py'), 'utf8');
  const built = builderHits(builder);
  if (!built.length) failures.push('pinned idv() was not flagged');
  else console.log(`✓ pinned idv() flagged: ${built[0].message}`);
  const fixedBuilder = builder
    .replace("'awardAmount': amount", "'awardAmount': 0")
    .replace("'endDate': end", "'endDate': ''");
  if (builderHits(fixedBuilder).length) failures.push('a builder that sets endDate \'\' and awardAmount 0 was flagged');
  else console.log('✓ idv() with endDate \'\' and awardAmount 0 passes');

  const tools = readFileSync(join(ROOT, 'tests/fixtures/correct/idv-contract-invented.json'), 'utf8');
  const rows = contractHits(tools, 'tests/fixtures/correct/idv-contract-invented.json');
  if (!rows.some((h) => h.key === 'SYNIDV0001')) failures.push(`SYNIDV0001 was not flagged: ${JSON.stringify(rows.map((h) => h.key))}`);
  else console.log('✓ pinned SYNIDV0001 flagged (endDate and awardAmount filled in)');
  const corrected = JSON.parse(tools);
  for (const c of corrected.tools.search_idv_contracts.contracts) {
    c.endDate = '';
    c.awardAmount = 0;
  }
  if (contractHits(JSON.stringify(corrected), 'tools.json').length) failures.push('empty endDate and 0 awardAmount was flagged');
  else console.log('✓ the same contracts with endDate \'\' and awardAmount 0 pass');

  const definitive = { tools: { search_past_contracts: { awards: [{ awardId: 'SYNAWD00001', awardType: 'DEFINITIVE CONTRACT', endDate: '2026-09-30', awardAmount: 100 }] }, search_idv_contracts: { contracts: [] } } };
  if (contractHits(JSON.stringify(definitive), 'tools.json').length) failures.push('a definitive contract was flagged');
  else console.log('✓ a definitive-contract endDate is not a base IDV');

  const same = newHits(rows, rows);
  if (same.hits.length) failures.push('an IDV already on the base was treated as new');
  else console.log(`✓ ${rows.length} base IDVs already on the base file are not new`);
  const extra = newHits([{ key: 'SYNIDV9999', message: 'new' }], rows);
  if (extra.status !== 'new') failures.push('a new base IDV was allowed');
  else console.log('✓ a base IDV the base file does not have is a new violation');

  if (failures.length) {
    console.error(`✗ audit-mrr-idv-fixtures self-test: ${failures.length} failure(s)`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log('✓ audit-mrr-idv-fixtures self-test');
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  if (process.argv.includes('--self-test')) selfTest();
  else {
    const ref = 'origin/main';
    const { unreadable, fresh, kept } = scan(ref);
    if (unreadable) {
      console.error(`✗ cannot read ${ref}: the IDV-fixture ratchet cannot be verified`);
      process.exit(1);
    }
    if (fresh.length) {
      console.error(`✗ ${fresh.length} new base-IDV fixture(s) invent endDate or awardAmount`);
      for (const line of fresh) console.error(`  ${line}`);
      process.exit(1);
    }
    console.log(`✓ MRR IDV fixtures: no new invented endDate or awardAmount (${kept} already on ${ref})`);
  }
}

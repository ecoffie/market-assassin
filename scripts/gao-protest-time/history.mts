/**
 * Study 5 v2 step 2: the full action history (with each action's period-of-performance current end date) for every
 * identified incumbent award, from USAspending's public per-award download (/download/contract or /download/idv).
 * Jobs are submitted together and polled; zips are kept in docs/research/gao-protest-time/cache-v2/downloads/ (git-ignored).
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/gao-protest-time/history.mts [--max-wait-min 90]
 *
 * Writes docs/research/gao-protest-time/history-<pass>.json (history-v2.json, or history-v2b.json with --pass b, seeded from
 * history-v2.json so first-pass histories are reused): { [generated_id]: { complete, reason, actions[] } }.
 * A job that fails, times out or yields no TransactionHistory file is `complete: false` (never an empty history).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Action } from './decide';

const ROOT = resolve(import.meta.dirname, '..', '..');
// --pass b = protocol v2 amendment 1 (v2b); --pass c = protocol v3 amendment 2 (v3).
const PASS = process.argv.includes('--pass') ? process.argv[process.argv.indexOf('--pass') + 1] : '';
const SUF = PASS === 'b' ? 'v2b' : PASS === 'c' ? 'v3' : 'v2';
const STUDY = join(ROOT, 'docs', 'research', 'gao-protest-time');
const DL = join(STUDY, 'cache-v2', 'downloads');
mkdirSync(DL, { recursive: true });
const API = 'https://api.usaspending.gov/api/v2';
const argv = process.argv.slice(2);
// Default 90. (indexOf -1 used to read argv[0], e.g. "--pass" -> NaN, so downloads were never collected.)
const mwIdx = argv.indexOf('--max-wait-min');
const maxWaitMin = mwIdx >= 0 ? Number(argv[mwIdx + 1]) : 90;
if (!Number.isFinite(maxWaitMin) || maxWaitMin <= 0) throw new Error('--max-wait-min must be a positive number of minutes');

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const head = rows[0].map((h) => h.replace(/^﻿/, ''));
  return rows.slice(1).filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

function readZip(zipPath: string): { complete: boolean; reason: string; actions: Action[] } {
  const dir = `${zipPath}.d`;
  try { if (!existsSync(dir)) { mkdirSync(dir); execFileSync('unzip', ['-o', '-q', zipPath, '-d', dir]); } } catch (e) { return { complete: false, reason: `unzip failed: ${(e as Error).message.slice(0, 80)}`, actions: [] }; }
  const files = readdirSync(dir).filter((f) => /TransactionHistory_\d+\.csv$/.test(f));
  if (!files.length) return { complete: false, reason: 'no TransactionHistory file in download', actions: [] };
  const actions: Action[] = [];
  for (const f of files) for (const r of parseCsv(readFileSync(join(dir, f), 'utf8'))) {
    actions.push({ date: r.action_date, mod: r.modification_number || '0', end: r.period_of_performance_current_end_date || null, actionType: r.action_type || null, description: r.transaction_description || '' });
  }
  return actions.length ? { complete: true, reason: `${actions.length} actions from ${files.length} file(s)`, actions } : { complete: false, reason: 'TransactionHistory file empty', actions: [] };
}

async function post(path: string, body: unknown): Promise<any> {
  for (let i = 0; i < 4; i++) {
    try { const r = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (r.ok) return r.json(); } catch { /* retry */ }
    await new Promise((s) => setTimeout(s, 3000 * (i + 1)));
  }
  return null;
}
async function get(url: string): Promise<any> {
  try { const r = await fetch(url); return r.ok ? r.json() : null; } catch { return null; }
}

async function main() {
  const ident = JSON.parse(readFileSync(join(STUDY, `identified-${SUF}.json`), 'utf8')).rows as any[];
  const awards = [...new Map(ident.filter((r) => r.award?.generated_id).map((r) => [r.award.generated_id, r.award])).values()];
  // Each pass owns its history file, so a pass is reproducible from the branch as committed.
  const outPath = join(STUDY, `history-${SUF}.json`);
  // A later pass starts from the previous pass's histories (v3 <- v2b <- v2), so nothing already downloaded is fetched again.
  const seed = [SUF === 'v3' ? 'history-v2b.json' : '', 'history-v2.json'].filter(Boolean).map((f) => join(STUDY, f)).find((f) => existsSync(f)) ?? join(STUDY, 'history-v2.json');
  const out: Record<string, any> = existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : SUF !== 'v2' && existsSync(seed) ? JSON.parse(readFileSync(seed, 'utf8')) : {};
  const jobs: Array<{ gid: string; file: string; zip: string }> = [];
  for (const a of awards) {
    const gid = a.generated_id as string;
    if (out[gid]?.complete) continue;
    const zip = join(DL, `${gid.replace(/[^A-Za-z0-9_-]/g, '_')}.zip`);
    if (existsSync(zip)) { out[gid] = readZip(zip); continue; }
    const j = await post(gid.startsWith('CONT_IDV') ? '/download/idv/' : '/download/contract/', { award_id: gid });
    await new Promise((s) => setTimeout(s, 550)); // pace <= 2 req/s per protocol v3 ground rule 7
    if (!j?.file_name) { out[gid] = { complete: false, reason: 'download request failed', actions: [] }; continue; }
    jobs.push({ gid, file: j.file_name, zip });
  }
  console.log(`${awards.length} awards; ${jobs.length} download jobs submitted`);
  const deadline = Date.now() + maxWaitMin * 60_000;
  const pending = new Set(jobs.map((j) => j.gid));
  while (pending.size && Date.now() < deadline) {
    for (const j of jobs.filter((x) => pending.has(x.gid))) {
      const s = await get(`${API}/download/status?file_name=${encodeURIComponent(j.file)}`);
      if (s?.status === 'finished') {
        const r = await fetch(s.file_url);
        if (r.ok) { writeFileSync(j.zip, Buffer.from(await r.arrayBuffer())); out[j.gid] = readZip(j.zip); }
        else out[j.gid] = { complete: false, reason: `zip fetch HTTP ${r.status}`, actions: [] };
        pending.delete(j.gid);
      } else if (s?.status === 'failed') { out[j.gid] = { complete: false, reason: `download failed: ${s.message ?? ''}`.slice(0, 120), actions: [] }; pending.delete(j.gid); }
    }
    writeFileSync(outPath, JSON.stringify(out) + '\n');
    console.log(`${new Date().toISOString().slice(11, 19)} pending ${pending.size}`);
    if (pending.size) await new Promise((s) => setTimeout(s, 60_000));
  }
  for (const gid of pending) out[gid] = { complete: false, reason: `download not finished within ${maxWaitMin} min`, actions: [] };
  writeFileSync(outPath, JSON.stringify(out) + '\n');
  const ok = Object.values(out).filter((x: any) => x.complete).length;
  console.log(`done: ${ok} of ${Object.keys(out).length} histories complete`);
}
await main();

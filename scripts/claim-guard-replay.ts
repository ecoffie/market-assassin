/**
 * Read-only: run the Ask Mindy post-answer claim check over exported turns and print how often it would fire.
 *   npx tsx scripts/claim-guard-replay.ts <dir-or-file.json> [--today YYYY-MM-DD] [--json]
 * A file may hold one turn, an array of turns, or { turns: [...] }. A directory is read for *.json files.
 * Nothing is written anywhere; no network. Exports may hold customer-adjacent data: keep them out of the repo.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { toTurn, replayClaims, type ReplayTurn } from '../src/lib/ask-mindy/claim-guard-replay';

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--'));
const today = (() => { const i = args.indexOf('--today'); return i >= 0 ? args[i + 1] : new Date().toISOString().slice(0, 10); })();
if (!target) { console.error('usage: npx tsx scripts/claim-guard-replay.ts <dir-or-file.json> [--today YYYY-MM-DD] [--json]'); process.exit(2); }

const files = statSync(target).isDirectory() ? readdirSync(target).filter((f) => f.endsWith('.json')).map((f) => join(target, f)) : [target];
const turns: ReplayTurn[] = [];
for (const f of files) {
  let data: unknown;
  try { data = JSON.parse(readFileSync(f, 'utf8')); } catch { console.error(`skip ${f}: not JSON`); continue; }
  const list = Array.isArray(data) ? data : (data && typeof data === 'object' && Array.isArray((data as { turns?: unknown }).turns)) ? (data as { turns: unknown[] }).turns : [data];
  list.forEach((raw, i) => { const t = toTurn(raw, `${f}#${i}`, today); if (t) turns.push(t); });
}

const r = replayClaims(turns);
if (args.includes('--json')) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }
console.log(`Turns: ${r.turns} · flagged: ${r.turnsFlagged} (${r.turns ? Math.round((100 * r.turnsFlagged) / r.turns) : 0}%)`);
for (const [k, n] of Object.entries(r.byKind).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${n}`);
for (const h of r.hits) console.log(`\n[${h.id}] ${h.kind}${h.contract ? ` ${h.contract}` : ''}\n  says: ${h.sentence || '(no single sentence)'}\n  records: ${h.correction}`);

/**
 * T4 as-of facts: rebuild each scored contract's record from the transactions that existed on the prediction date.
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/incumbent-eval/build-asof.mts --parents <parents.json> --labels <labels.json> \
 *     --out-dir <dir> [--fetch]
 *
 * Why: the T4 prompt says the record is "as it stood about six months before the contract ended", but the first
 * runs took facts from the CURRENT award snapshot (latest end date, latest total value with options, latest
 * transaction's competition fields). A contract extended after that date showed the extension, which leaks the
 * answer to the models and to the numeric baseline (e.g. 1231ME18C0005: snapshot end 2023-08-31, but six months
 * before it ended the record said 2023-03-31).
 *
 * Prediction date (as-of) = final end date (latest transaction's current end) − 182 days. From the transactions
 * signed on or before as-of: end = current end on the latest one; incumbent and place as of then. "Value with all
 * options at award", competition, offers and set-aside come from the base (earliest) transaction, as the prompt
 * says. A contract awarded inside the six-month window has no record on the as-of date: its base transaction is
 * used and the case is counted (`awarded_inside_window`), never silently mixed in.
 *
 * --fetch downloads each award's public USAspending transaction file (free, no model; files can take 30+ minutes
 * to build, so every request is submitted first and then collected) into <out-dir>/tx/<piid>.json. Without
 * --fetch it only builds from the cached files. A case whose file is missing is reported and left out of
 * parents.json, so run-eval fails loudly on its label rather than scoring stale facts.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { arg, LABELS_PATH, OUT_DIR, writeJson } from './common.mjs';

const parentsPath = arg('parents');
if (!parentsPath) throw new Error('--parents <parents.json> is required (needs piid + id = generated_internal_id)');
const labels: Record<string, { outcome: string; followon_signed?: string }> = JSON.parse(readFileSync(LABELS_PATH, 'utf8')).labels;
const byPiid = new Map<string, { piid: string; id: string }>();
for (const p of JSON.parse(readFileSync(parentsPath, 'utf8')).parents) byPiid.set(p.piid, p);
const scored = Object.entries(labels).filter(([, l]) => l.outcome === 'KEPT' || l.outcome === 'LOST').map(([piid]) => {
  const p = byPiid.get(piid);
  if (!p?.id) throw new Error(`label ${piid} has no parent with an award id in ${parentsPath}`);
  return { piid, id: p.id };
});
const TX = join(OUT_DIR, 'tx');
mkdirSync(TX, { recursive: true });

const COLS = [
  'modification_number', 'action_date', 'period_of_performance_start_date', 'period_of_performance_current_end_date',
  'period_of_performance_potential_end_date', 'potential_total_value_of_award', 'current_total_value_of_award',
  'awarding_agency_name', 'awarding_sub_agency_name', 'awarding_office_name', 'recipient_name', 'recipient_uei',
  'recipient_parent_name', 'product_or_service_code', 'naics_code', 'extent_competed', 'number_of_offers_received',
  'type_of_set_aside', 'primary_place_of_performance_state_code', 'transaction_description',
  'prime_award_base_transaction_description',
] as const;
type Tx = Partial<Record<(typeof COLS)[number], string>>;

// Minimal CSV parser (quoted fields, doubled quotes).
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function saveTx(piid: string, id: string, zip: Buffer): void {
  const dir = mkdtempSync(join(tmpdir(), 'asof-'));
  try {
    writeFileSync(join(dir, 'a.zip'), zip);
    execFileSync('unzip', ['-q', '-o', join(dir, 'a.zip'), '-d', dir]);
    const csv = readdirSync(dir).find((f) => /(TransactionHistory|PrimeTransactions)/i.test(f) && f.endsWith('.csv'));
    if (!csv) throw new Error('no transactions csv');
    const [head, ...rows] = parseCsv(readFileSync(join(dir, csv), 'utf8'));
    for (const need of ['action_date', 'period_of_performance_current_end_date']) if (!head.includes(need)) throw new Error(`missing column ${need}`);
    // A row with too few fields is a truncated or malformed line: count it so a damaged file is visible, never silent.
    const full = rows.filter((r) => r.length >= head.length - 1);
    const shortRows = rows.filter((r) => r.length < head.length - 1 && r.some((v) => v !== '')).length;
    if (shortRows) console.error(`${piid}: ${shortRows} short row(s) dropped`);
    const tx: Tx[] = full.map((r) => Object.fromEntries(COLS.flatMap((c) => (head.includes(c) ? [[c, r[head.indexOf(c)] ?? '']] : []))));
    writeJson(join(TX, `${piid}.json`), { piid, award_id: id, fetched_at: new Date().toISOString(), missing_columns: COLS.filter((c) => !head.includes(c)), short_rows_dropped: shortRows, tx });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv.includes('--fetch')) {
  const PENDING = join(TX, '_pending.json');
  const pending: Record<string, string> = existsSync(PENDING) ? JSON.parse(readFileSync(PENDING, 'utf8')) : {};
  for (const c of scored) {
    if (existsSync(join(TX, `${c.piid}.json`)) || pending[c.piid]) continue;
    const r = await fetch('https://api.usaspending.gov/api/v2/download/contract/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ award_id: c.id, file_format: 'csv' }) }).catch((e) => e as Error);
    if (r instanceof Response && r.ok) pending[c.piid] = ((await r.json()) as { file_name: string }).file_name;
    else console.error(`${c.piid}: request ${r instanceof Response ? `HTTP ${r.status}` : r.message}`);
    writeFileSync(PENDING, JSON.stringify(pending, null, 1));
  }
  console.log(`submitted; ${Object.keys(pending).length} pending`);
  const tries: Record<string, number> = {};
  const deadline = Date.now() + Number(arg('minutes') ?? 120) * 60_000;
  while (Object.keys(pending).length && Date.now() < deadline) {
    for (const [piid, name] of Object.entries(pending)) {
      // The status endpoint sometimes answers with an error page; treat that as 'not ready' and retry next pass.
      const s = (await fetch(`https://api.usaspending.gov/api/v2/download/status?file_name=${name}`).then((r) => r.json()).catch(() => ({ status: 'unknown' }))) as { status: string };
      if (s.status === 'failed') {
        // USAspending's queue fails builds under load; the same award usually builds on resubmission.
        tries[piid] = (tries[piid] ?? 1) + 1;
        delete pending[piid];
        const id = scored.find((c) => c.piid === piid)!.id;
        const r = tries[piid] <= 3 ? await fetch('https://api.usaspending.gov/api/v2/download/contract/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ award_id: id, file_format: 'csv' }) }).catch(() => null) : null;
        if (r?.ok) pending[piid] = ((await r.json()) as { file_name: string }).file_name;
        else console.error(`${piid}: build failed (attempt ${tries[piid] - 1}${tries[piid] > 3 ? ', giving up' : ', resubmit refused'})`);
        writeFileSync(PENDING, JSON.stringify(pending, null, 1));
        continue;
      }
      if (s.status !== 'finished') continue;
      const z = await fetch(`https://files.usaspending.gov/generated_downloads/${name}`).catch(() => null);
      const buf = z ? Buffer.from(await z.arrayBuffer().catch(() => new ArrayBuffer(0))) : Buffer.alloc(0);
      if (!z?.ok || buf.subarray(0, 2).toString() !== 'PK') continue; // not served yet; retry next pass
      try { saveTx(piid, scored.find((c) => c.piid === piid)!.id, buf); process.stdout.write('.'); } catch (e) { console.error(`${piid}: ${(e as Error).message}`); }
      delete pending[piid];
      writeFileSync(PENDING, JSON.stringify(pending, null, 1));
    }
    if (Object.keys(pending).length) await new Promise((ok) => setTimeout(ok, 30_000));
  }
  console.log(`\n${Object.keys(pending).length} still pending (rerun --fetch to collect)`);
}

// ---- build ----
const d10 = (s?: string) => (s ? s.slice(0, 10) : '');
const minusDays = (iso: string, n: number) => new Date(Date.parse(iso) - n * 86_400_000).toISOString().slice(0, 10);
const nz = (s?: string) => (s && s.trim() ? s.trim() : null);
const lastNonEmpty = (rows: Tx[], k: keyof Tx) => { for (let i = rows.length - 1; i >= 0; i--) if (nz(rows[i][k])) return nz(rows[i][k]); return null; };
const firstNonEmpty = (rows: Tx[], k: keyof Tx) => { for (const r of rows) if (nz(r[k])) return nz(r[k]); return null; };

const parents: Record<string, unknown>[] = [];
const meta: Record<string, unknown>[] = [];
const missing: string[] = [];
let shortTotal: number | null = 0; // rows dropped as truncated; null (unknown) when a file was cached before this count existed
for (const c of scored) {
  const f = join(TX, `${c.piid}.json`);
  if (!existsSync(f)) { missing.push(c.piid); continue; }
  // Order by signing date, base award first on ties (mod "0" sorts before "P0000x").
  const file = JSON.parse(readFileSync(f, 'utf8')) as { tx: Tx[]; short_rows_dropped?: number };
  shortTotal = shortTotal == null || file.short_rows_dropped == null ? null : shortTotal + file.short_rows_dropped;
  const all: Tx[] = file.tx.filter((t) => d10(t.action_date))
    .sort((a, b) => d10(a.action_date).localeCompare(d10(b.action_date)) || String(a.modification_number).localeCompare(String(b.modification_number)));
  if (!all.length) { missing.push(c.piid); continue; }
  const finalEnd = lastNonEmpty(all, 'period_of_performance_current_end_date');
  if (!finalEnd) { missing.push(c.piid); continue; }
  const asof = minusDays(d10(finalEnd), 182);
  const known = all.filter((t) => d10(t.action_date) <= asof);
  const inside = known.length === 0;
  const view = inside ? all.slice(0, 1) : known;
  const base = all[0];
  const num = (s: string | null) => (s == null || !Number.isFinite(Number(s)) ? null : Number(s));
  // Fallbacks read only what was on file by the as-of date (view), never a later transaction.
  const desc = nz(base.prime_award_base_transaction_description) ?? firstNonEmpty(view, 'transaction_description') ?? '';
  const p = {
    piid: c.piid, id: c.id,
    agency: lastNonEmpty(view, 'awarding_agency_name'), sub_agency: lastNonEmpty(view, 'awarding_sub_agency_name'), office: lastNonEmpty(view, 'awarding_office_name'),
    description: desc, full_description: desc,
    psc: lastNonEmpty(view, 'product_or_service_code'), naics: lastNonEmpty(view, 'naics_code'),
    start: d10(firstNonEmpty(view, 'period_of_performance_start_date') ?? undefined) || null,
    end: d10(lastNonEmpty(view, 'period_of_performance_current_end_date') ?? undefined) || null,
    base_and_all_options: num(nz(base.potential_total_value_of_award)),
    set_aside: nz(base.type_of_set_aside) ?? firstNonEmpty(view, 'type_of_set_aside'),
    extent_competed: nz(base.extent_competed) ?? firstNonEmpty(view, 'extent_competed'),
    offers: nz(base.number_of_offers_received) ?? firstNonEmpty(view, 'number_of_offers_received'),
    recipient: lastNonEmpty(view, 'recipient_name') ?? '', uei: lastNonEmpty(view, 'recipient_uei'), parent_name: lastNonEmpty(view, 'recipient_parent_name'),
    pop_state: lastNonEmpty(view, 'primary_place_of_performance_state_code'),
  };
  parents.push(p);
  const fs = labels[c.piid].followon_signed;
  meta.push({
    piid: c.piid, asof, final_end: d10(finalEnd), end_asof: p.end, end_changed: p.end !== d10(finalEnd),
    value_snapshot: num(lastNonEmpty(all, 'potential_total_value_of_award')), value_at_award: p.base_and_all_options,
    transactions: all.length, known_at_asof: known.length, awarded_inside_window: inside,
    followon_signed_before_asof: fs ? d10(fs) <= asof : null,
  });
}

const changed = meta.filter((m) => m.end_changed).length;
const summary = {
  cases: scored.length, built: parents.length, missing_files: missing, short_rows_dropped: parents.length ? shortTotal : null,
  end_date_differs_from_snapshot: changed,
  value_differs_from_snapshot: meta.filter((m) => m.value_snapshot !== m.value_at_award).length,
  awarded_inside_window: meta.filter((m) => m.awarded_inside_window).length,
  // Labels without a follow-on signing date are unknown here, never counted as 'not before as-of'.
  followon_signed_before_asof: {
    yes: meta.filter((m) => m.followon_signed_before_asof === true).length,
    no: meta.filter((m) => m.followon_signed_before_asof === false).length,
    unknown: meta.filter((m) => m.followon_signed_before_asof == null).length,
  },
};
// Guard: a yes/no field with any unknown case must not be summarised as a bare count (unknown is never zero).
for (const k of Object.keys(meta[0] ?? {})) {
  const vals = meta.map((m) => m[k]);
  if (!vals.every((v) => v === true || v === false || v == null) || !vals.some((v) => v == null)) continue;
  if (typeof (summary as Record<string, unknown>)[k] === 'number') throw new Error(`summary.${k} is a bare count but ${vals.filter((v) => v == null).length} case(s) are unknown`);
}
writeJson(join(OUT_DIR, 'parents.json'), { built_at: new Date().toISOString(), rule: 'facts as of final end − 182 days (scripts/incumbent-eval/build-asof.mts)', parents });
writeJson(join(OUT_DIR, 'asof-meta.json'), { summary, cases: meta });
console.log(JSON.stringify(summary, null, 1));

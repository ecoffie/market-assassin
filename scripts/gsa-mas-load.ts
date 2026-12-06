/**
 * Load GSA MAS holders from GSA eLibrary's public bulk file into Supabase.
 *
 *   npx tsx scripts/gsa-mas-load.ts                 # DRY RUN (default): download/parse, print counts + a sample
 *   npx tsx scripts/gsa-mas-load.ts --file <path>   # dry run from a local copy (no download)
 *   npx tsx scripts/gsa-mas-load.ts --go            # WRITE (needs Eric's approval + the 20261129 migration applied)
 *
 * Writes (only with --go): upserts gsa_mas_contracts and gsa_mas_contract_sins in batches; never deletes. A contract
 * missing from the newest file keeps its old last_seen_at (that IS the "dropped out" signal). Counts come from
 * `{ count: 'exact' }`, never from returned rows.
 *
 * ⛔ Do not run --go without Eric's explicit approval (CLAUDE.md rule 11: bulk write).
 */
import { readFileSync } from 'node:fs';
import { addWriteCount, masLoadRefusal, decodeElibraryCsv, MAS_CSV_URL, parseMasCsv, rollUpMasContracts } from '../src/lib/gsa/mas-parse';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const GO = process.argv.includes('--go');
const BATCH = 500;

async function load(): Promise<{ text: string; lastModified: string | null; source: string }> {
  const file = arg('file');
  if (file) return { text: decodeElibraryCsv(readFileSync(file)), lastModified: null, source: file };
  const res = await fetch(MAS_CSV_URL, { headers: { 'User-Agent': 'Mindy-GovConGiants data loader' } });
  if (!res.ok) throw new Error(`eLibrary download failed: HTTP ${res.status}`);
  return { text: decodeElibraryCsv(new Uint8Array(await res.arrayBuffer())), lastModified: res.headers.get('last-modified'), source: MAS_CSV_URL };
}

async function main() {
  const { text, lastModified, source } = await load();
  const parsed = parseMasCsv(text);
  // Checked BEFORE any write: missing columns, truncated rows, or a zero-row file never load (or report) as data.
  const refusal = masLoadRefusal(parsed);
  if (refusal) throw new Error(`refusing: ${refusal}`);
  const contracts = rollUpMasContracts(parsed.rows);
  const sins = new Set(parsed.rows.map((r) => r.sin));
  console.log(`source          ${source}`);
  console.log(`last-modified   ${lastModified ?? '(local file)'}`);
  console.log(`contract×SIN    ${parsed.rows.length} rows (${parsed.dropped_rows} footer/blank rows dropped, ${parsed.truncated_rows} truncated)`);
  console.log(`contracts       ${contracts.length}   SINs ${sins.size}   without UEI ${contracts.filter((c) => !c.uei).length}`);
  console.log(`closed (all SINs) ${contracts.filter((c) => c.closed_for_new_award).length}`);
  console.log('sample          ' + JSON.stringify(contracts[0]));

  if (!GO) {
    console.log('\nDRY RUN: nothing written. Re-run with --go only after Eric approves and the migration is applied.');
    return;
  }

  const { createClient } = await import('@supabase/supabase-js');
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase env not set');
  const sb = createClient(url, key);
  const now = new Date().toISOString();
  let upsertedContracts: number | null = 0; // null = unknown (a receipt came back without a count)
  let upsertedSins: number | null = 0;
  for (let i = 0; i < contracts.length; i += BATCH) {
    const chunk = contracts.slice(i, i + BATCH).map((c) => ({ ...c, last_seen_at: now, source_last_modified: lastModified ? new Date(lastModified).toISOString() : null }));
    const { error, count } = await sb.from('gsa_mas_contracts').upsert(chunk, { onConflict: 'contract_key', count: 'exact' });
    if (error) throw new Error(`gsa_mas_contracts upsert failed at ${i}: ${error.message}`);
    upsertedContracts = addWriteCount(upsertedContracts, count);
  }
  for (let i = 0; i < parsed.rows.length; i += BATCH) {
    const chunk = parsed.rows.slice(i, i + BATCH).map((r) => ({
      contract_key: r.contract_key, sin: r.sin, large_category: r.large_category, sub_category: r.sub_category,
      closed_for_new_award: r.closed_for_new_award, current_option_period_end: r.current_option_period_end,
      ultimate_contract_end: r.ultimate_contract_end, eight_a_sole_source_exit: r.eight_a_sole_source_exit, last_seen_at: now,
    }));
    const { error, count } = await sb.from('gsa_mas_contract_sins').upsert(chunk, { onConflict: 'contract_key,sin', count: 'exact' });
    if (error) throw new Error(`gsa_mas_contract_sins upsert failed at ${i}: ${error.message}`);
    upsertedSins = addWriteCount(upsertedSins, count);
  }
  console.log(`\nWROTE contracts ${upsertedContracts ?? 'unknown'}, contract×SIN ${upsertedSins ?? 'unknown'}`);
}

main().catch((e) => { console.error('LOAD FAILED:', e instanceof Error ? e.message : e); process.exit(1); });

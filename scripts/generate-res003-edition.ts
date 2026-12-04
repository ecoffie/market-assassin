/**
 * Generate a FROZEN RES-003 edition (OBS-001 v1.1) as ONE JSON snapshot. Read-only against the database; it writes only
 * the snapshot file. The snapshot is NOT rendered until Eric approves it and it is registered in
 * src/lib/analytics/editions/res-003.ts (approvedBy / approvedOn).
 *
 *   npx tsx scripts/generate-res003-edition.ts --edition 2026
 *   → src/lib/analytics/editions/res-003-<edition>-v1.1-<YYYY-MM-DD>.json
 *
 * Aggregates only: department names and counts, no customer data.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { computeSbBenchmark, MIN_ACTIVE, TOP_N } from '../src/lib/analytics/sb-participation-benchmark';
import { OBS001_NOTICE_TYPES, STALE_AFTER_DAYS } from '../src/lib/analytics/obs001-denominator';
import type { SbBenchmarkSnapshot } from '../src/lib/analytics/editions/res-003';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };

async function main() {
  const edition = arg('--edition') ?? String(new Date().getUTCFullYear());
  if (!/^\d{4}$/.test(edition)) throw new Error('--edition must be a 4-digit year');
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('missing Supabase env');
  const asOf = new Date().toISOString();
  const benchmark = await computeSbBenchmark(createClient(url, key), asOf, 'v1.1');
  // Never freeze a failed or empty read: an edition is a public, citable artifact.
  if (benchmark.error || !benchmark.rows.length) throw new Error(`benchmark not freezable: ${benchmark.error ?? 'no rows'}`);
  const snapshot: SbBenchmarkSnapshot = {
    publication: 'RES-003', edition, methodologyVersion: 'v1.1', citesMetrics: ['OBS-001'], asOf,
    queryDefinition: {
      noticeTypes: [...OBS001_NOTICE_TYPES],
      staleRule: `excluded: active rows not re-synced for ${STALE_AFTER_DAYS} days whose response deadline and archive date are both past or absent`,
      minActive: MIN_ACTIVE, topN: TOP_N,
    },
    benchmark,
    approvedBy: null, approvedOn: null,
  };
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const file = resolve(root, 'src/lib/analytics/editions', `res-003-${edition}-v1.1-${asOf.slice(0, 10)}.json`);
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(JSON.stringify({ wrote: file.slice(root.length + 1), fleetActive: benchmark.fleetActive, fleetPct: benchmark.fleetPct, agenciesRanked: benchmark.agenciesRanked, approved: false }, null, 2));
}

main().catch((e) => { console.error('edition FAILED:', e instanceof Error ? e.message : e); process.exit(1); });

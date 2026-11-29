#!/usr/bin/env node
/**
 * Repair recompete_opportunities rows whose naics_code is not a NAICS code ("[object Object]",
 * written by follow-on capture before #2776). Copies the code from the parent row
 * (predecessor_piid = parent.piid) when that is unambiguous; everything else is reported and left alone.
 * Plan logic: scripts/lib/recompete-naics-repair.mjs (PGlite-tested).
 *
 * DRY RUN BY DEFAULT. One transaction; counts are re-measured inside it and the transaction ROLLS BACK
 * unless every pin matches.
 *
 *   node scripts/repair-recompete-followon-naics.mjs
 *       → prints total bad rows, the status split, the plan hash, samples. Writes nothing.
 *   node scripts/repair-recompete-followon-naics.mjs --go --expect-count=<total> --plan-hash=<hash>
 *       → applies ONLY if the live total and plan hash still equal the pinned ones (Eric approves the
 *         dry-run output first), then re-checks that every resolvable row is now valid.
 *
 * Touches ONLY naics_code on resolvable rows. Never sets a guessed code. contract_id is the conflict key, so
 * each guarded UPDATE touches at most one row; a non-unique contract_id would make the updated count differ
 * from the plan and the postcondition rolls back.
 *
 * PROVENANCE: the repaired code is INFERRED from the parent, and the table has no column to say so. Before
 * any row is updated, --go writes tasks/repairs/<date>-recompete-naics-<hash>.json (every row: contract_id,
 * parent PIID, prior and new NAICS, plan hash). If that file cannot be written, nothing is updated. A
 * successful run prints the repair-ledger row; commit it together with the provenance file.
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { buildPlan, applyPlan, ledgerRow, writeProvenanceFile, VALID_NAICS } from './lib/recompete-naics-repair.mjs';

const require = createRequire(import.meta.url);
dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env.local'), quiet: true });
const { getDatabaseUrl } = require('./lib/db-url.js');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const GO = process.argv.includes('--go');
const EXPECT = arg('expect-count');
const HASH = arg('plan-hash');

async function main() {
  if (GO && (!EXPECT || !HASH)) {
    console.error('✗ --go needs --expect-count=<n> and --plan-hash=<h> from an approved dry run.');
    process.exit(2);
  }
  const client = new pg.Client({ connectionString: getDatabaseUrl(), ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query('BEGIN');
    const plan = await buildPlan(client);

    console.log(`mode         : ${GO ? 'GO (writing)' : 'DRY RUN (no writes)'}`);
    console.log(`bad rows     : ${plan.total}   (naics_code !~ '${VALID_NAICS}')`);
    console.log(`by status    : ${JSON.stringify(plan.byStatus)}`);
    console.log(`would update : ${plan.resolvable.length}`);
    console.log(`plan hash    : ${plan.hash}`);
    for (const r of plan.resolvable.slice(0, 5)) {
      console.log(`  sample     : ${r.contract_id}  ${JSON.stringify(r.bad_value)} -> ${r.new_naics}  (parent ${r.predecessor_piid})`);
    }

    if (!GO) {
      await client.query('ROLLBACK');
      console.log(`\nDry run only. To apply, after approval:\n  node scripts/repair-recompete-followon-naics.mjs --go --expect-count=${plan.total} --plan-hash=${plan.hash}`);
      return;
    }
    if (String(plan.total) !== EXPECT || plan.hash !== HASH) {
      await client.query('ROLLBACK');
      console.error(`✗ pins do not match the live plan (total ${plan.total} vs ${EXPECT}, hash ${plan.hash} vs ${HASH}). Rolled back; re-run the dry run.`);
      process.exit(3);
    }

    const runAt = new Date().toISOString();
    let provenanceRel;
    try {
      provenanceRel = writeProvenanceFile(plan, runAt, join(dirname(fileURLToPath(import.meta.url)), '..'));
    } catch (e) {
      await client.query('ROLLBACK');
      console.error(`✗ could not write the provenance file (${e.message}). Nothing was updated.`);
      process.exit(5);
    }
    console.log(`provenance   : ${provenanceRel} (written before any update)`);
    const updated = await applyPlan(client, plan);
    const after = await buildPlan(client);
    const stillBad = after.rows.filter((r) => plan.resolvable.some((p) => p.contract_id === r.contract_id)).length;
    if (updated !== plan.resolvable.length || stillBad !== 0) {
      await client.query('ROLLBACK');
      console.error(`✗ postcondition failed (updated ${updated} of ${plan.resolvable.length}, ${stillBad} still bad). Rolled back; ${provenanceRel} describes a plan that was NOT applied, so delete it.`);
      process.exit(4);
    }
    await client.query('COMMIT');
    console.log(`✓ committed: ${updated} rows repaired; ${after.total} non-NAICS rows remain (unresolvable, left as they are).`);
    console.log(`\nCommit ${provenanceRel} and add this row to docs/repair-ledger/ (a new <date>-recompete-naics-repair.md with the table header):`);
    console.log(ledgerRow(plan, updated, runAt, provenanceRel));
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error('✗', e.message);
  process.exit(1);
});

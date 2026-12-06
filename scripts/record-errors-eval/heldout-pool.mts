/**
 * Held-out record-error sample (2026-12-06), step 2: build the blind labelling set by POOLING.
 *
 *   npx tsx scripts/record-errors-eval/heldout-pool.mts [--size 150] [--checks <path to record-checks.ts>]
 *
 * Input: out/heldout-pool.json from `mine.mts --fy 2026 --seed record-errors-heldout-v1 --detail 1500 --out heldout-pool.json`
 * (contracts signed in FY2026, after Mindy's record checks were written, sampled at random, not by any rule).
 * Errors are rare (~2% of records), so a purely random 150 holds almost no errors. Pooling, stratified: every record
 * Mindy's record checks flag, a seeded sample of records only the model flagged (--flags <json {id: true}> from
 * heldout-model-flags.mts; Haiku flags ~29%, too many to read), and a seeded sample of unflagged records. Writes out/heldout-label-set.json, shuffled, WITHOUT the flags, so the
 * hand labels are blind to which system flagged a record. The flag key is written separately (heldout-flag-key.json).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seededRandom } from '../../src/lib/evals/gao-protest/cases';
import { arg, OUT_DIR, writeJson } from './common.mjs';

const size = Number(arg('size') ?? 150);
const checksPath = arg('checks') ?? join(import.meta.dirname, '..', '..', 'src', 'lib', 'usaspending', 'record-checks.ts');
const { checkAwardRecord } = (await import(checksPath)) as typeof import('../../src/lib/usaspending/record-checks');
const { records } = JSON.parse(readFileSync(join(OUT_DIR, 'heldout-pool.json'), 'utf8')) as { records: any[] };
const extra: Record<string, boolean> = arg('flags') && existsSync(arg('flags')!) ? JSON.parse(readFileSync(arg('flags')!, 'utf8')) : {};

const key: Record<string, string[]> = {};
for (const r of records) {
  const c = checkAwardRecord({
    description: r.description, naicsCode: r.naics, naicsDescription: r.naics_description, pscCode: r.psc, pscDescription: r.psc_description,
    recipientName: r.recipient, recipientState: r.recipient_state, popCity: r.pop_city, popState: r.pop_state, awardingOffice: r.office,
    offersReceived: r.number_of_offers,
  });
  const by = [...(c.issues.length ? ['mindy'] : []), ...(extra[r.id] ? ['model'] : [])];
  if (by.length) key[r.id] = by;
}
// Strata (weights let recall be estimated for the whole pool): every Mindy flag; a seeded sample of model-only flags
// (--model-sample, default 60); a seeded sample of unflagged records (--unflagged, default size minus the rest).
const draw = <T,>(xs: T[], n: number, tag: string) => { const r = seededRandom(`record-errors-heldout-v1/${tag}`); return xs.map((x) => [r(), x] as const).sort((a, b) => a[0] - b[0]).slice(0, Math.max(0, n)).map(([, x]) => x); };
const mindyFlagged = records.filter((r) => key[r.id]?.includes('mindy'));
const modelOnlyAll = records.filter((r) => key[r.id] && !key[r.id].includes('mindy'));
const modelOnly = draw(modelOnlyAll, Number(arg('model-sample') ?? 60), 'model');
const unflaggedAll = records.filter((r) => !key[r.id]);
const fill = draw(unflaggedAll, Number(arg('unflagged') ?? size - mindyFlagged.length - modelOnly.length), 'fill');
const flagged = [...mindyFlagged, ...modelOnly];
const strata = {
  mindy_flagged: { pool: mindyFlagged.length, sampled: mindyFlagged.length },
  model_only_flagged: { pool: modelOnlyAll.length, sampled: modelOnly.length },
  unflagged: { pool: unflaggedAll.length, sampled: fill.length },
};
const shuffle = seededRandom('record-errors-heldout-v1/order');
const set = [...flagged, ...fill].map((r) => [shuffle(), r] as const).sort((a, b) => a[0] - b[0]).map(([, r]) => {
  const { flags: _ignored, ...rest } = r;
  return rest;
});
writeJson(join(OUT_DIR, 'heldout-label-set.json'), { meta: { size: set.length, pool: records.length, built_at: new Date().toISOString(), note: 'blind: no flags in this file' }, records: set });
writeJson(join(OUT_DIR, 'heldout-flag-key.json'), { strata, flagged: key, model_only_sample: modelOnly.map((r) => r.id), random_fill: fill.map((r) => r.id) });
console.log(`pool ${records.length} · set ${set.length} · strata ${JSON.stringify(strata)}`);

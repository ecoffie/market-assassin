/**
 * Fresh record-error sample (2026-12-11), step 2: build a BLIND labelling set from a new FY2026 draw, to score record
 * checks on records no rule was written from (the 2026-12-06 held-out set has been seen since).
 *
 *   npx tsx scripts/record-errors-eval/mine.mts --fy 2026 --seed record-errors-fresh-v1 --per-month 120 --detail 1000 --out fresh-pool.json
 *   npx tsx scripts/record-errors-eval/fresh-pool.mts [--old <path to the old record-checks.ts>] [--unflagged 60]
 *     [--pool fresh-pool.json] [--tag record-errors-fresh-v1] [--name fresh]   (v3 draw: --pool fresh-v3-pool.json --tag record-errors-fresh-v3 --name fresh-v3)
 *
 * Drops every record already in heldout-labels.json or labels.json. Strata: every record the NEW checks flag, every
 * record only the OLD checks flag (so both versions are scored on the same labels), and a seeded random sample of
 * records neither flags (for recall). Writes out/fresh-label-set.json, shuffled and WITHOUT flags (labels are blind
 * to which version flagged a record), and out/fresh-flag-key.json (strata sizes for weighting).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seededRandom } from '../../src/lib/evals/gao-protest/cases';
import { checkAwardRecord as checkNew } from '../../src/lib/usaspending/record-checks';
import { arg, OUT_DIR, writeJson } from './common.mjs';

const oldPath = arg('old') ?? join(OUT_DIR, 'record-checks.old.ts');
const POOL = arg('pool') ?? 'fresh-pool.json';
const TAG = arg('tag') ?? 'record-errors-fresh-v1';
const NAME = arg('name') ?? 'fresh';
const { checkAwardRecord: checkOld } = (await import(oldPath)) as typeof import('../../src/lib/usaspending/record-checks');
const seen = new Set<string>([
  ...JSON.parse(readFileSync(join(import.meta.dirname, 'heldout-labels.json'), 'utf8')).cases.map((c: { id: string }) => c.id),
  ...JSON.parse(readFileSync(join(import.meta.dirname, 'labels.json'), 'utf8')).cases.map((c: { id: string }) => c.id),
  // Every earlier fresh sample is seen too.
  ...(existsSync(join(import.meta.dirname, 'fresh-labels.json')) ? JSON.parse(readFileSync(join(import.meta.dirname, 'fresh-labels.json'), 'utf8')).cases.map((c: { id: string }) => c.id) : []),
  ...(existsSync(join(import.meta.dirname, 'fresh-v3-labels.json')) ? JSON.parse(readFileSync(join(import.meta.dirname, 'fresh-v3-labels.json'), 'utf8')).cases.map((c: { id: string }) => c.id) : []),
  ...(existsSync(join(import.meta.dirname, 'fresh-v4-labels.json')) ? JSON.parse(readFileSync(join(import.meta.dirname, 'fresh-v4-labels.json'), 'utf8')).cases.map((c: { id: string }) => c.id) : []),
]);
const { records } = JSON.parse(readFileSync(join(OUT_DIR, POOL), 'utf8')) as { records: any[] };
const pool = records.filter((r) => !seen.has(r.id));
const input = (r: any) => ({
  description: r.description, naicsCode: r.naics, naicsDescription: r.naics_description, pscCode: r.psc, pscDescription: r.psc_description,
  recipientName: r.recipient, recipientState: r.recipient_state, popCity: r.pop_city, popState: r.pop_state, awardingOffice: r.office,
  offersReceived: r.number_of_offers,
});
const key: Record<string, string[]> = {};
for (const r of pool) {
  const by = [...(checkNew(input(r)).issues.length ? ['new'] : []), ...(checkOld(input(r)).issues.length ? ['old'] : [])];
  if (by.length) key[r.id] = by;
}
const draw = <T,>(xs: T[], n: number, tag: string) => { const rnd = seededRandom(`${TAG}/${tag}`); return xs.map((x) => [rnd(), x] as const).sort((a, b) => a[0] - b[0]).slice(0, Math.max(0, n)).map(([, x]) => x); };
const flagged = pool.filter((r) => key[r.id]);
const unflaggedAll = pool.filter((r) => !key[r.id]);
const fill = draw(unflaggedAll, Number(arg('unflagged') ?? 60), 'fill');
const strata = {
  flagged: { pool: flagged.length, sampled: flagged.length },
  unflagged: { pool: unflaggedAll.length, sampled: fill.length },
};
const order = seededRandom(`${TAG}/order`);
const set = [...flagged, ...fill].map((r) => [order(), r] as const).sort((a, b) => a[0] - b[0]).map(([, r]) => { const { flags: _f, ...rest } = r; return rest; });
writeJson(join(OUT_DIR, `${NAME}-label-set.json`), { meta: { size: set.length, pool: pool.length, dropped_already_labelled: records.length - pool.length, built_at: new Date().toISOString(), note: 'blind: no flags in this file' }, records: set });
writeJson(join(OUT_DIR, `${NAME}-flag-key.json`), { strata, flagged: key, random_fill: fill.map((r) => r.id) });
console.log(`pool ${pool.length} (dropped ${records.length - pool.length} already labelled) · set ${set.length} · strata ${JSON.stringify(strata)}`);
console.log(`flagged by new ${Object.values(key).filter((v) => v.includes('new')).length}, by old ${Object.values(key).filter((v) => v.includes('old')).length}`);

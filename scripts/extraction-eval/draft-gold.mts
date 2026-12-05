/**
 * Extraction eval STEP 3: draft an answer key for each snapshot. No model, no network.
 *
 * Proposes ~20 obligation sentences per solicitation with a deterministic filter,
 * spread across the documents the extractor reads and across each document's length.
 * The result is a DRAFT: a person must review it (step 4 in README.md) before any
 * report calls it gold. Existing gold files are never overwritten.
 *
 *   npx tsx scripts/extraction-eval/draft-gold.mts                 # every snapshot without gold
 *   TARGET=25 npx tsx scripts/extraction-eval/draft-gold.mts
 *   npx tsx scripts/extraction-eval/draft-gold.mts --from-anchors scripts/acceptance/fixtures/compliance-matrix-completeness-anchors-36C24226Q0857.json --notice <notice_id>
 *     converts the existing hand-made VA benchmark into a gold file (already reviewed).
 */
import { existsSync, readdirSync } from 'node:fs';
import { planPackageExtraction } from '../../src/lib/proposal/compliance-matrix';
import { COMMITTED_BENCHMARK_SOURCE, draftGold, sha256, validateGold, type GoldFile, type PackageSnapshot } from '../../src/lib/evals/extraction/gold';
import { SNAP_DIR, arg, goldPath, readJson, writeJson, loadSnapshot } from './common.mjs';

const TARGET = parseInt(process.env.TARGET || '20', 10);
const today = new Date().toISOString().slice(0, 10);

/** Only documents the production plan sends to the model. Excluded documents can't be "missed". */
function readable(snap: PackageSnapshot) {
  const plan = planPackageExtraction(
    snap.documents.map((d) => ({ document_id: d.document_id, filename: d.filename, text: d.text, doc_kind: d.doc_kind })),
    { solicitationNumber: snap.solicitation_number },
  );
  const extract = new Set(plan.documents.filter((d) => d.disposition === 'extract').map((d) => d.document_id));
  return snap.documents.filter((d) => extract.has(d.document_id));
}

const fromAnchors = arg('from-anchors');
if (fromAnchors) {
  const notice = arg('notice');
  if (!notice) throw new Error('--from-anchors needs --notice <notice_id> (the snapshot to pin against)');
  const snap = loadSnapshot(notice);
  if (!snap) throw new Error(`no snapshot for ${notice}; run snapshot.ts first`);
  const bench = readJson<{ notice: string; built: string; method: string; anchors: Array<{ id: string; document_id: string; category: GoldFile['anchors'][number]['category']; sentence: string; region?: string }> }>(fromAnchors);
  const used = new Set(bench.anchors.map((a) => a.document_id));
  const gold: GoldFile = {
    notice_id: notice,
    solicitation_number: snap.solicitation_number,
    label: `${snap.title ?? bench.notice} (completeness benchmark)`,
    notice_type: snap.notice_type,
    built: bench.built,
    selection: { source: COMMITTED_BENCHMARK_SOURCE, rule: `hand-made completeness benchmark committed at ${fromAnchors}` },
    method: `Converted from ${fromAnchors}: ${bench.method}`,
    reviewed_by: 'hand-selected (2026-09-22 completeness benchmark)',
    reviewed_at: bench.built,
    documents: snap.documents.filter((d) => used.has(d.document_id)).map((d) => ({ document_id: d.document_id, filename: d.filename, sha256: sha256(d.text), chars: d.text.length })),
    anchors: bench.anchors.map(({ id, document_id, category, sentence, region }) => ({ id, document_id, category, sentence, ...(region ? { region } : {}) })),
  };
  const v = validateGold(gold, snap);
  if (!v.ok) { console.error(v.errors.join('\n')); process.exit(1); }
  writeJson(goldPath(notice), gold);
  console.log(`wrote ${goldPath(notice)} (${gold.anchors.length} anchors)`);
  process.exit(0);
}

if (!existsSync(SNAP_DIR)) throw new Error('no snapshots yet; run snapshot.ts first');
let wrote = 0;
for (const f of readdirSync(SNAP_DIR).filter((x) => x.endsWith('.json')).sort()) {
  const snap = readJson<PackageSnapshot>(`${SNAP_DIR}/${f}`);
  if (existsSync(goldPath(snap.notice_id))) continue;
  if (!snap.selection) {
    console.log(`SKIP ${snap.notice_id}: snapshot has no selection provenance; re-pick it with pick-cases.mts (public sample) and re-snapshot`);
    continue;
  }
  const gold = draftGold(snap, readable(snap), TARGET, today);
  if (gold.anchors.length < 5) {
    console.log(`SKIP ${snap.notice_id}: only ${gold.anchors.length} obligation sentences found (${snap.title})`);
    continue;
  }
  writeJson(goldPath(snap.notice_id), gold);
  wrote++;
  console.log(`DRAFT ${snap.notice_id}  ${gold.anchors.length} anchors from ${gold.documents.length} doc(s)  ${snap.title}`);
}
console.log(`\n${wrote} draft(s) written to scripts/extraction-eval/gold/. Review each before trusting a score (README step 4).`);

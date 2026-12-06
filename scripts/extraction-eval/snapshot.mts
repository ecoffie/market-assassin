/**
 * Extraction eval STEP 2: freeze each case's package text. READ-ONLY.
 *
 * Loads the package exactly as the hosted extract_compliance_matrix tool does
 * (textFromNotice, the same function) with SAM_DOCS_READONLY=on, so nothing is
 * persisted. Every model in a run then reads these same bytes.
 *
 *   npx tsx --env-file=.env.local scripts/extraction-eval/snapshot.mts            # every case without a snapshot
 *   npx tsx --env-file=.env.local scripts/extraction-eval/snapshot.mts --refresh  # re-fetch all (gold whose text changed will then fail validation)
 */
process.env.SAM_DOCS_READONLY = 'on';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, flag, readJson, snapshotPath, writeJson } from './common.mjs';
import type { GoldSelection, PackageSnapshot, SnapshotDocument } from '../../src/lib/evals/extraction/gold';

const { textFromNotice } = await import('../../src/mcp/tools/compliance-matrix');

interface Case { notice_id: string; label: string; notice_type: string | null; selection?: GoldSelection }
const { cases, target } = readJson<{ cases: Case[]; target?: number }>(join(ROOT, 'cases.json'));
/** Package sizes the extractor actually sees in production. */
const MIN_CHARS = 10_000;
const MAX_CHARS = 400_000;

let wrote = 0;
let have = cases.filter((c) => existsSync(snapshotPath(c.notice_id))).length;
for (const c of cases) {
  if (existsSync(snapshotPath(c.notice_id)) && !flag('refresh')) continue;
  if (target && have >= target && !flag('refresh')) break;
  const got = await textFromNotice(c.notice_id);
  if (got.degraded || !got.packageDocs.length) {
    console.log(`SKIP ${c.notice_id}: ${got.degraded ? 'fetch degraded' : 'no readable text'}`);
    continue;
  }
  const roles = new Map(got.docs.map((d) => [d.document_id, d.role]));
  const documents: SnapshotDocument[] = got.packageDocs.map((d) => ({
    document_id: d.document_id,
    filename: d.filename,
    text: d.text,
    doc_kind: d.doc_kind ?? null,
    role: roles.get(d.document_id) === 'notice_description' ? 'notice_description' : 'attachment',
  }));
  const size = got.packageDocs.reduce((n, d) => n + d.text.length, 0);
  if (size < MIN_CHARS || size > MAX_CHARS) {
    console.log(`SKIP ${c.notice_id}: package is ${size.toLocaleString()} chars (outside ${MIN_CHARS.toLocaleString()}-${MAX_CHARS.toLocaleString()})`);
    continue;
  }
  const snap: PackageSnapshot = {
    notice_id: got.resolved_notice_id || c.notice_id,
    solicitation_number: got.solicitationNumber,
    title: c.label,
    notice_type: c.notice_type,
    fetched_at: new Date().toISOString(),
    documents,
    ...(c.selection ? { selection: c.selection } : {}),
  };
  if (snap.notice_id !== c.notice_id) console.log(`NOTE ${c.notice_id} resolved to ${snap.notice_id}; snapshot kept under the case id`);
  snap.notice_id = c.notice_id;
  writeJson(snapshotPath(c.notice_id), snap);
  wrote++;
  have++;
  const total = documents.reduce((n, d) => n + d.text.length, 0);
  console.log(`OK   ${c.notice_id}  ${documents.length} docs  ${total.toLocaleString()} chars  ${c.label}`);
}
console.log(`\n${wrote} snapshot(s) written`);

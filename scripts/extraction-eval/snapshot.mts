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
import type { PackageSnapshot, SnapshotDocument } from '../../src/lib/evals/extraction/gold';

const { textFromNotice } = await import('../../src/mcp/tools/compliance-matrix');

interface Case { notice_id: string; label: string; notice_type: string | null }
const { cases } = readJson<{ cases: Case[] }>(join(ROOT, 'cases.json'));

let wrote = 0;
for (const c of cases) {
  if (existsSync(snapshotPath(c.notice_id)) && !flag('refresh')) continue;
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
  const snap: PackageSnapshot = {
    notice_id: got.resolved_notice_id || c.notice_id,
    solicitation_number: got.solicitationNumber,
    title: c.label,
    notice_type: c.notice_type,
    fetched_at: new Date().toISOString(),
    documents,
  };
  if (snap.notice_id !== c.notice_id) console.log(`NOTE ${c.notice_id} resolved to ${snap.notice_id}; snapshot kept under the case id`);
  snap.notice_id = c.notice_id;
  writeJson(snapshotPath(c.notice_id), snap);
  wrote++;
  const total = documents.reduce((n, d) => n + d.text.length, 0);
  console.log(`OK   ${c.notice_id}  ${documents.length} docs  ${total.toLocaleString()} chars  ${c.label}`);
}
console.log(`\n${wrote} snapshot(s) written`);

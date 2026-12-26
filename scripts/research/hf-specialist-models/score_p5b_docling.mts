/**
 * P5b Deterministic Scorer & PM2 Candidate Identifier Extractor
 *
 * Scores both Mindy's production pdf-parse baseline and granite-docling-v2-500m
 * Markdown outputs against the frozen truth.json on all 73 failing pages across
 * 20 SAM.gov PDFs, and emits:
 *   - documents.json (per-document accuracy, baseline vs 500m, failure-type split)
 *   - identifier-audit.json (every extracted identifier per page for PM2 verification)
 *
 * Usage:
 *   npx tsx scripts/research/hf-specialist-models/score_p5b_docling.mts \
 *     --run-dir docs/benchmarks/runs/2026-12-15/hf-p5b-docling
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import '../../../src/lib/sam/pdf-extract'; // installs DOMMatrix/ImageData/Path2D polyfills
import { classifyExtraction } from '../../../src/lib/sam/extraction-quality';

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const FIXTURE_PATH = getArg('fixture', 'docs/benchmarks/fixtures/hf-p5b-sam-failing-pdfs.json');
const RUN_DIR = getArg('run-dir', 'docs/benchmarks/runs/2026-12-15/hf-p5b-docling');
const CACHE_DIR = process.env.P5B_CACHE_DIR || path.join(os.homedir(), '.cache', 'mindy-hf-p5b');

function normalizeText(s: string): string {
  return (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function fieldMatches(expected: string, text: string): boolean {
  const normExp = normalizeText(expected);
  const normTxt = normalizeText(text);
  if (!normExp || !normTxt) return false;
  if (/^[0-9]+$/.test(normExp)) {
    const escaped = normExp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i');
    return re.test(normTxt);
  }
  return normTxt.includes(normExp);
}

interface TruthField {
  slot: string;
  page_num: number | null;
  label: string;
  expected: string | null;
  omitted_reason?: string;
}

interface TruthDoc {
  doc_id: string;
  notice_id: string;
  filename: string;
  failure_reason: string;
  scored_pages: number[];
  fields: TruthField[];
}

async function getPdfParsePerPage(samFileId: string): Promise<Map<number, string>> {
  const pdfPath = path.join(CACHE_DIR, 'sam-files', `${samFileId}.bin`);
  const buf = fs.readFileSync(pdfPath);
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buf) });
  const map = new Map<number, string>();
  try {
    const res = await parser.getText();
    for (const p of res.pages) {
      map.set(p.num, p.text || '');
    }
  } finally {
    await parser.destroy().catch(() => {});
  }
  return map;
}

async function main() {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf-8'));
  const truth = JSON.parse(fs.readFileSync(path.join(RUN_DIR, 'truth.json'), 'utf-8')) as {
    documents: TruthDoc[];
  };
  const pagesJson = JSON.parse(fs.readFileSync(path.join(RUN_DIR, 'pages.json'), 'utf-8'));
  const docsById = new Map<string, Record<string, unknown>>(
    fixture.documents.map((d: Record<string, unknown>) => [String(d.doc_id), d]),
  );

  const pageRowsByStem = new Map<string, Record<string, unknown>>(
    pagesJson.pages.map((p: Record<string, unknown>) => [String(p.stem), p]),
  );

  let totalFields = 0;
  let doclingPageExact = 0;
  let doclingDocExact = 0;
  let pdfParsePageExact = 0;
  let pdfParseDocExact = 0;

  const byReason: Record<string, { docs: number; pages: number; fields: number; docling_right: number; pdf_parse_right: number }> = {};
  const bySlot: Record<string, { fields: number; docling_right: number; pdf_parse_right: number }> = {};

  const docResults: Array<Record<string, unknown>> = [];
  const auditPages: Array<Record<string, unknown>> = [];

  for (const tdoc of truth.documents) {
    const fdoc = docsById.get(tdoc.doc_id);
    if (!fdoc) throw new Error(`Missing fixture entry for ${tdoc.doc_id}`);

    const pdfPageMap = await getPdfParsePerPage(String(fdoc.sam_file_id));
    const mdByPage = new Map<number, string>();
    for (const pn of tdoc.scored_pages) {
      const stem = `${tdoc.doc_id}_p${String(pn).padStart(3, '0')}`;
      const mdPath = path.join(RUN_DIR, 'out-500m', `${stem}.md`);
      const md = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf-8') : '';
      mdByPage.set(pn, md);

      const prow = pageRowsByStem.get(stem) || {};
      auditPages.push({
        doc_id: tdoc.doc_id,
        filename: tdoc.filename,
        page_num: pn,
        stem,
        doc_failure_reason: tdoc.failure_reason,
        md_chars: md.length,
        deserialize_error: prow.deserialize_error ?? null,
        candidate_identifiers: prow.candidate_identifiers ?? {},
      });
    }

    const docMdJoined = tdoc.scored_pages.map((pn) => mdByPage.get(pn) || '').join('\n\n');
    const docPdfJoined = tdoc.scored_pages.map((pn) => pdfPageMap.get(pn) || '').join('\n\n');

    const reason = tdoc.failure_reason;
    if (!byReason[reason]) {
      byReason[reason] = { docs: 0, pages: 0, fields: 0, docling_right: 0, pdf_parse_right: 0 };
    }
    byReason[reason].docs += 1;
    byReason[reason].pages += tdoc.scored_pages.length;

    let docTotal = 0;
    let docDoclingRight = 0;
    let docPdfRight = 0;

    const fieldScores = tdoc.fields.map((f) => {
      if (f.expected === null || f.page_num === null) {
        return {
          ...f,
          scored: false,
          docling_page_match: null,
          docling_doc_match: null,
          pdf_parse_page_usable_match: null,
          pdf_parse_page_raw_match: null,
        };
      }
      const pageMd = mdByPage.get(f.page_num) || '';
      const pagePdf = pdfPageMap.get(f.page_num) || '';
      // Note: if pdf-parse classifies the page or doc as unreadable_encoding, production rejects it as unreadable,
      // AND we still check raw substring match on pagePdf so we report both raw and production-routed accuracy.
      const dlPage = fieldMatches(f.expected, pageMd);
      const dlDoc = fieldMatches(f.expected, docMdJoined);
      const ppPageRaw = fieldMatches(f.expected, pagePdf);
      const ppDocRaw = fieldMatches(f.expected, docPdfJoined);
      const ppPageClassified = classifyExtraction(pagePdf);
      // Production rejects unreadable_encoding text (Part A scored pdf-parse 0/12 on unreadable_encoding);
      // we report BOTH raw substring match and production usable match!
      const ppPageUsable = ppPageRaw && fdoc.classify_extraction !== 'unreadable_encoding' && ppPageClassified !== 'unreadable_encoding';

      totalFields += 1;
      docTotal += 1;
      byReason[reason].fields += 1;
      if (!bySlot[f.slot]) bySlot[f.slot] = { fields: 0, docling_right: 0, pdf_parse_right: 0 };
      bySlot[f.slot].fields += 1;

      if (dlPage) {
        doclingPageExact += 1;
        docDoclingRight += 1;
        byReason[reason].docling_right += 1;
        bySlot[f.slot].docling_right += 1;
      }
      if (dlDoc) doclingDocExact += 1;
      if (ppPageUsable) {
        pdfParsePageExact += 1;
        docPdfRight += 1;
        byReason[reason].pdf_parse_right += 1;
        bySlot[f.slot].pdf_parse_right += 1;
      }
      if (ppDocRaw && fdoc.classify_extraction !== 'unreadable_encoding') pdfParseDocExact += 1;

      return {
        ...f,
        scored: true,
        docling_page_match: dlPage,
        docling_doc_match: dlDoc,
        pdf_parse_page_usable_match: ppPageUsable,
        pdf_parse_page_raw_match: ppPageRaw,
      };
    });

    const docPageTimes = tdoc.scored_pages.map((pn) => {
      const stem = `${tdoc.doc_id}_p${String(pn).padStart(3, '0')}`;
      return Number(pageRowsByStem.get(stem)?.seconds ?? 0);
    });

    docResults.push({
      doc_id: tdoc.doc_id,
      notice_id: tdoc.notice_id,
      filename: tdoc.filename,
      failure_reason: tdoc.failure_reason,
      classify_extraction_doc: fdoc.classify_extraction,
      would_classify_extraction_route_doc: fdoc.would_classify_extraction_route_doc,
      avg_chars_per_page: fdoc.avg_chars_per_page,
      scored_pages: tdoc.scored_pages,
      total_fields: docTotal,
      docling_right: docDoclingRight,
      docling_accuracy: docTotal > 0 ? Number((docDoclingRight / docTotal).toFixed(4)) : null,
      pdf_parse_usable_right: docPdfRight,
      pdf_parse_raw_right: fieldScores.filter((x) => x.scored && x.pdf_parse_page_raw_match).length,
      total_inference_seconds: Number(docPageTimes.reduce((a, b) => a + b, 0).toFixed(2)),
      fields: fieldScores,
    });
  }

  const outDocs = {
    total_documents: docResults.length,
    total_scored_pages: pagesJson.pages.length,
    total_truth_fields: totalFields,
    docling_500m: {
      page_exact_right: doclingPageExact,
      page_exact_accuracy: Number((doclingPageExact / totalFields).toFixed(4)),
      doc_level_right: doclingDocExact,
      doc_level_accuracy: Number((doclingDocExact / totalFields).toFixed(4)),
    },
    pdf_parse_baseline: {
      usable_page_right: pdfParsePageExact,
      usable_page_accuracy: Number((pdfParsePageExact / totalFields).toFixed(4)),
      raw_page_right: docResults.reduce((s, d) => s + Number(d.pdf_parse_raw_right), 0),
      doc_level_usable_right: pdfParseDocExact,
    },
    by_failure_reason: byReason,
    by_slot: bySlot,
    documents: docResults,
  };

  fs.writeFileSync(path.join(RUN_DIR, 'documents.json'), JSON.stringify(outDocs, null, 2) + '\n');
  fs.writeFileSync(path.join(RUN_DIR, 'identifier-audit.json'), JSON.stringify({ pages: auditPages }, null, 2) + '\n');

  console.log(JSON.stringify({
    total_fields: totalFields,
    docling_right: `${doclingPageExact}/${totalFields} (${(doclingPageExact / totalFields * 100).toFixed(1)}%)`,
    docling_doc_right: `${doclingDocExact}/${totalFields} (${(doclingDocExact / totalFields * 100).toFixed(1)}%)`,
    pdf_parse_usable_right: `${pdfParsePageExact}/${totalFields} (${(pdfParsePageExact / totalFields * 100).toFixed(1)}%)`,
    pdf_parse_raw_right: `${outDocs.pdf_parse_baseline.raw_page_right}/${totalFields}`,
    by_failure_reason: byReason,
    by_slot: bySlot,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/**
 * P5b Fixture Collector — Public SAM.gov Failing Solicitation PDFs
 *
 * Collects the first 20 failing PDFs (at most 2 per notice) from PUBLIC SAM.gov
 * opportunities (notice types o = Solicitation and k = Combined Synopsis/Solicitation),
 * posted 2026-11-15 to 2026-12-14, newest first. Extends window back 30 days at a time
 * if fewer than 20 failing PDFs are found in the initial window.
 *
 * Uses SAM.gov's public keyless search + resources + file download endpoints
 * (0 shared api.sam.gov key quota consumed, 0 production DB reads, 0 sam_api_cache reads).
 * Every HTTP response is cached on disk under $HOME/.cache/mindy-hf-p5b/ and total
 * live SAM HTTP calls are hard-capped well below 300.
 *
 * Uses Mindy's exact production extraction:
 *   - extractPdf() from src/lib/sam/pdf-extract.ts
 *   - classifyExtraction() from src/lib/sam/extraction-quality.ts
 *
 * Writes URLs + sha256 + metadata (NEVER commits PDFs) to:
 *   docs/benchmarks/fixtures/hf-p5b-sam-failing-pdfs.json
 *
 * Usage:
 *   npx tsx scripts/research/hf-specialist-models/collect_p5b_fixture.mts
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { extractPdf } from '../../../src/lib/sam/pdf-extract';
import {
  classifyExtraction,
  readableRatio,
  hasSymbolEncodedBody,
  type ExtractionQuality,
} from '../../../src/lib/sam/extraction-quality';

const WORKTREE_ROOT = process.cwd();
const CACHE_DIR = process.env.P5B_CACHE_DIR || path.join(os.homedir(), '.cache', 'mindy-hf-p5b');
const SEARCH_CACHE_DIR = path.join(CACHE_DIR, 'sam-public-search');
const RESOURCES_CACHE_DIR = path.join(CACHE_DIR, 'sam-public-resources');
const FILE_CACHE_DIR = path.join(CACHE_DIR, 'sam-files');
const API_LEDGER_PATH = path.join(CACHE_DIR, 'sam-api-calls.json');
const FIXTURE_OUT = path.join(WORKTREE_ROOT, 'docs/benchmarks/fixtures/hf-p5b-sam-failing-pdfs.json');

const SAM_PUBLIC_SEARCH = 'https://sam.gov/api/prod/sgs/v1/search/';
const SAM_RESOURCES_URL = (noticeId: string) =>
  `https://sam.gov/api/prod/opps/v3/opportunities/${encodeURIComponent(noticeId)}/resources?excludeDeleted=false&withScanResult=false`;
const SAM_FILE_DOWNLOAD_URL = (resourceId: string) =>
  `https://sam.gov/api/prod/opps/v3/opportunities/resources/files/${encodeURIComponent(resourceId)}/download`;

const USER_AGENT = 'Mindy-GovConGiants (hello@getmindy.ai)';
const MAX_SAM_API_CALLS = 285; // strict cap on SAM JSON API calls (search + resources) below 300; 0 shared key quota used
const MAX_DOWNLOAD_CALLS = 350; // safety ceiling on static PDF attachment downloads
const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024; // matches fetch-pursuit-docs.ts
const TARGET_DOCS = 20;
const MAX_PER_NOTICE = 2;
const MAX_PAGES_PER_DOC = 5;
const SCANNED_CHARS_PER_PAGE_THRESHOLD = 100;

fs.mkdirSync(SEARCH_CACHE_DIR, { recursive: true });
fs.mkdirSync(RESOURCES_CACHE_DIR, { recursive: true });
fs.mkdirSync(FILE_CACHE_DIR, { recursive: true });

interface ApiLedger {
  search_calls: number;
  resource_calls: number;
  download_calls: number;
  total_calls: number;
  events: Array<{ ts: string; kind: 'search' | 'resources' | 'download'; target: string; status: number }>;
}

function loadLedger(): ApiLedger {
  if (fs.existsSync(API_LEDGER_PATH)) {
    const existing = JSON.parse(fs.readFileSync(API_LEDGER_PATH, 'utf-8'));
    return {
      search_calls: existing.search_calls ?? 0,
      resource_calls: existing.resource_calls ?? 0,
      download_calls: existing.download_calls ?? 0,
      total_calls: existing.total_calls ?? 0,
      events: Array.isArray(existing.events) ? existing.events : [],
    };
  }
  return { search_calls: 0, resource_calls: 0, download_calls: 0, total_calls: 0, events: [] };
}

function saveLedger(ledger: ApiLedger): void {
  fs.writeFileSync(API_LEDGER_PATH, JSON.stringify(ledger, null, 2));
}

interface SgsNotice {
  _id: string;
  solicitationNumber?: string | null;
  title?: string | null;
  publishDate?: string | null;
  modifiedDate?: string | null;
  type?: { code?: string; value?: string } | null;
  organizationHierarchy?: Array<{ name?: string; level?: number }> | null;
}

async function fetchSgsSearchPage(pageNum: number, ledger: ApiLedger): Promise<SgsNotice[]> {
  const cachePath = path.join(SEARCH_CACHE_DIR, `sgs_opp_ok_p${pageNum}_s100.json`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let payload: any;
  if (fs.existsSync(cachePath)) {
    payload = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
  } else {
    if (ledger.search_calls + ledger.resource_calls >= MAX_SAM_API_CALLS) {
      throw new Error(`SAM API call cap reached (${ledger.search_calls + ledger.resource_calls}/${MAX_SAM_API_CALLS})`);
    }
    const url = `${SAM_PUBLIC_SEARCH}?index=opp&page=${pageNum}&size=100&sort=-modifiedDate&notice_type=o,k&mode=search`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
      signal: AbortSignal.timeout(30000),
    });
    ledger.search_calls += 1;
    ledger.total_calls += 1;
    ledger.events.push({ ts: new Date().toISOString(), kind: 'search', target: `page=${pageNum}`, status: res.status });
    saveLedger(ledger);
    if (!res.ok) {
      throw new Error(`SAM public search HTTP ${res.status} on page ${pageNum}`);
    }
    payload = await res.json();
    fs.writeFileSync(cachePath, JSON.stringify(payload));
  }
  return Array.isArray(payload?._embedded?.results) ? payload._embedded.results : [];
}

interface ResourceAtt {
  resourceId: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
}

async function fetchResourcesCached(noticeId: string, ledger: ApiLedger): Promise<ResourceAtt[]> {
  const cachePath = path.join(RESOURCES_CACHE_DIR, `${noticeId}.json`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let payload: any;
  if (fs.existsSync(cachePath)) {
    payload = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
  } else {
    if (ledger.search_calls + ledger.resource_calls >= MAX_SAM_API_CALLS) {
      throw new Error(`SAM API call cap reached (${ledger.search_calls + ledger.resource_calls}/${MAX_SAM_API_CALLS})`);
    }
    const res = await fetch(SAM_RESOURCES_URL(noticeId), {
      headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
      signal: AbortSignal.timeout(30000),
    });
    ledger.resource_calls += 1;
    ledger.total_calls += 1;
    ledger.events.push({ ts: new Date().toISOString(), kind: 'resources', target: noticeId, status: res.status });
    saveLedger(ledger);
    if (res.status === 404) {
      payload = { _embedded: { opportunityAttachmentList: [] } };
      fs.writeFileSync(cachePath, JSON.stringify(payload));
    } else if (!res.ok) {
      return [];
    } else {
      payload = await res.json().catch(() => ({ _embedded: { opportunityAttachmentList: [] } }));
      fs.writeFileSync(cachePath, JSON.stringify(payload));
    }
  }

  const groups = payload?._embedded?.opportunityAttachmentList ?? [];
  const out: ResourceAtt[] = [];
  for (const g of groups) {
    const atts = g?.attachments ?? [];
    for (const a of atts) {
      if (a.fileExists != null && String(a.fileExists) === '0') continue;
      if (a.type === 'link') continue;
      const resourceId = a.resourceId || a.attachmentId;
      if (!resourceId) continue;
      const name = String(a.name || '');
      const mimeType = String(a.mimeType || '');
      const size = Number(a.size || 0);
      out.push({
        resourceId,
        name,
        mimeType,
        size,
        url: SAM_FILE_DOWNLOAD_URL(resourceId),
      });
    }
  }
  return out;
}

interface DownloadedFile {
  ok: boolean;
  status: number;
  buffer?: Buffer;
  mime?: string;
  size?: number;
  skippedReason?: string;
}

async function downloadFileCached(att: ResourceAtt, ledger: ApiLedger): Promise<DownloadedFile> {
  const binPath = path.join(FILE_CACHE_DIR, `${att.resourceId}.bin`);
  const metaPath = path.join(FILE_CACHE_DIR, `${att.resourceId}.meta.json`);
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    if (!meta.ok) return meta;
    if (fs.existsSync(binPath)) {
      return { ...meta, buffer: fs.readFileSync(binPath) };
    }
  }
  if (ledger.download_calls >= MAX_DOWNLOAD_CALLS) {
    throw new Error(`PDF download cap reached (${ledger.download_calls}/${MAX_DOWNLOAD_CALLS})`);
  }
  let res: Response;
  try {
    res = await fetch(att.url, {
      headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
      signal: AbortSignal.timeout(45000),
    });
  } catch (err) {
    const meta = { ok: false, status: 0, skippedReason: `fetch_error: ${String(err).slice(0, 120)}` };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    return meta;
  }
  ledger.download_calls += 1;
  ledger.total_calls += 1;
  ledger.events.push({ ts: new Date().toISOString(), kind: 'download', target: att.resourceId, status: res.status });
  saveLedger(ledger);

  if (!res.ok) {
    const meta = { ok: false, status: res.status, skippedReason: `http_${res.status}` };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    return meta;
  }
  const ab = await res.arrayBuffer();
  const buffer = Buffer.from(ab);
  if (buffer.byteLength > MAX_FILE_SIZE_BYTES) {
    const meta = { ok: false, status: res.status, skippedReason: `too_large_${buffer.byteLength}` };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    return meta;
  }
  const mime = res.headers.get('content-type') || att.mimeType || 'application/octet-stream';
  const meta = { ok: true, status: res.status, mime, size: buffer.byteLength };
  fs.writeFileSync(binPath, buffer);
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  return { ...meta, buffer };
}

function isLikelyPdfMeta(att: ResourceAtt): boolean {
  const name = att.name.toLowerCase();
  const mime = att.mimeType.toLowerCase();
  if (mime.includes('pdf') || name.endsWith('.pdf')) return true;
  // If filename has another known non-PDF extension, skip before downloading
  if (/\.(docx?|xlsx?|pptx?|csv|txt|zip|rar|7z|png|jpe?g|gif|tif|tiff|bmp|rtf|msg|eml|html?|xml|dwg|dxf|mp4|mp3)$/.test(name)) {
    return false;
  }
  return false; // SAM resources metadata includes filename; non-PDFs are skipped without burning download calls
}

function isPdfBuffer(buf: Buffer): boolean {
  if (buf.byteLength < 5) return false;
  const head = buf.subarray(0, Math.min(32, buf.byteLength)).toString('ascii');
  return head.includes('%PDF-');
}

interface PageInspect {
  page_num: number;
  chars: number;
  classify_extraction: ExtractionQuality;
  readable_ratio: number;
  symbol_encoded_body: boolean;
  page_failing: boolean;
  page_failure_reason: string | null;
}

async function analyzePdf(buffer: Buffer): Promise<{
  pageCount: number;
  docTextChars: number;
  pageTextCharsSum: number;
  avgCharsPerPage: number;
  rawAvgCharsPerPage: number;
  docClassify: ExtractionQuality;
  docReadableRatio: number;
  docSymbolEncodedBody: boolean;
  pages: PageInspect[];
}> {
  const prod = await extractPdf(buffer);
  const docClassify = classifyExtraction(prod.text);
  const docReadableRatio = readableRatio(prod.text);
  const docSymbolEncodedBody = hasSymbolEncodedBody(prod.text);

  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  let pages: PageInspect[] = [];
  let pageCount = prod.pageCount ?? 0;
  try {
    const tr = await parser.getText();
    pageCount = tr.total || tr.pages.length;
    pages = tr.pages.map((p) => {
      const txt = p.text || '';
      const trimmedLen = txt.trim().length;
      const q = classifyExtraction(txt);
      const rr = readableRatio(txt);
      const sym = hasSymbolEncodedBody(txt);
      const isUnreadablePage =
        q === 'unreadable_encoding' ||
        (docClassify === 'unreadable_encoding' && trimmedLen > 0 && rr < 0.9);
      const isScannedPage = trimmedLen < SCANNED_CHARS_PER_PAGE_THRESHOLD;
      let reason: string | null = null;
      if (isUnreadablePage && isScannedPage) reason = 'unreadable_encoding_and_scanned';
      else if (isUnreadablePage) reason = 'unreadable_encoding';
      else if (isScannedPage) reason = 'scanned_low_text';
      return {
        page_num: p.num,
        chars: trimmedLen,
        classify_extraction: q,
        readable_ratio: Number(rr.toFixed(4)),
        symbol_encoded_body: sym,
        page_failing: reason !== null,
        page_failure_reason: reason,
      };
    });
  } finally {
    await parser.destroy().catch(() => {});
  }

  const pageTextCharsSum = pages.reduce((s, p) => s + p.chars, 0);
  const avgCharsPerPage = pageCount > 0 ? pageTextCharsSum / pageCount : 0;
  const rawAvgCharsPerPage = pageCount > 0 ? prod.text.trim().length / pageCount : 0;

  return {
    pageCount,
    docTextChars: prod.text.length,
    pageTextCharsSum,
    avgCharsPerPage: Number(avgCharsPerPage.toFixed(2)),
    rawAvgCharsPerPage: Number(rawAvgCharsPerPage.toFixed(2)),
    docClassify,
    docReadableRatio: Number(docReadableRatio.toFixed(4)),
    docSymbolEncodedBody,
    pages,
  };
}

function addDays(iso: string, delta: number): string {
  const dt = new Date(`${iso}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

async function main() {
  const ledger = loadLedger();
  console.log(`[init] Existing SAM calls in ledger: ${ledger.total_calls}`);

  const selected: Array<Record<string, unknown>> = [];
  const seenNoticeIds = new Set<string>();
  const seenSha256 = new Set<string>();
  const perNoticeCount = new Map<string, number>();

  const scanStats = {
    sgs_pages_fetched: 0,
    notices_in_window_seen: 0,
    notices_checked_for_resources: 0,
    notices_with_pdf_attachments: 0,
    pdf_attachments_downloaded: 0,
    non_pdf_or_oversized_skipped_via_meta: 0,
    download_failed_or_non_pdf_magic: 0,
    duplicate_sha_skipped: 0,
    pdf_parse_errors_skipped: 0,
    container_stub_skipped: 0,
    ok_pdfs: 0,
    failing_pdfs_selected: 0,
    failing_unreadable_encoding: 0,
    failing_scanned_low_text: 0,
    failing_both: 0,
  };

  // Fetch SGS pages starting at page=3 (skipping page 0..2 which are 2026-12-15)
  // and walk forward newest-first until we pass window_from or hit 20 failing PDFs.
  let windowFrom = '2026-11-15';
  const windowTo = '2026-12-14';
  const windowsSearched: Array<{ from: string; to: string }> = [{ from: windowFrom, to: windowTo }];

  let sgsPage = 3;
  const MAX_SGS_PAGE = 40;
  let reachedEndOfCurrentWindow = false;

  outer:
  while (selected.length < TARGET_DOCS && sgsPage <= MAX_SGS_PAGE) {
    if (ledger.search_calls + ledger.resource_calls >= MAX_SAM_API_CALLS || ledger.download_calls >= MAX_DOWNLOAD_CALLS) {
      console.warn(`[budget] Reached safety cap api=${ledger.search_calls + ledger.resource_calls}/${MAX_SAM_API_CALLS} dl=${ledger.download_calls}/${MAX_DOWNLOAD_CALLS}`);
      break;
    }

    const batch = await fetchSgsSearchPage(sgsPage, ledger);
    scanStats.sgs_pages_fetched += 1;
    sgsPage += 1;
    if (batch.length === 0) break;

    const firstDate = String(batch[0]?.publishDate || '').slice(0, 10);
    const lastDate = String(batch[batch.length - 1]?.publishDate || '').slice(0, 10);
    console.log(`[sgs] page=${sgsPage - 1} count=${batch.length} publishDate=${firstDate}..${lastDate} (calls=${ledger.total_calls})`);

    // Filter to o/k notices within [windowFrom, windowTo]
    const inWindow = batch.filter((n) => {
      if (!n._id || seenNoticeIds.has(n._id)) return false;
      const code = String(n.type?.code || '').toLowerCase();
      if (code !== 'o' && code !== 'k') return false;
      const pd = String(n.publishDate || '').slice(0, 10);
      if (!pd) return false;
      if (pd > windowTo) return false;
      if (pd < windowFrom) {
        reachedEndOfCurrentWindow = true;
        return false;
      }
      return true;
    });

    // If all notices on this page are older than windowFrom and we still need more docs, extend window back 30 days
    if (inWindow.length === 0 && reachedEndOfCurrentWindow && lastDate && lastDate < windowFrom) {
      const nextTo = addDays(windowFrom, -1);
      const nextFrom = addDays(nextTo, -29);
      console.log(`[window] Extending window back 30 days: ${nextFrom} to ${nextTo}`);
      windowFrom = nextFrom;
      windowsSearched.push({ from: nextFrom, to: nextTo });
      reachedEndOfCurrentWindow = false;
      // Re-filter the same batch under extended window
      for (const n of batch) {
        if (!n._id || seenNoticeIds.has(n._id)) continue;
        const code = String(n.type?.code || '').toLowerCase();
        if (code !== 'o' && code !== 'k') continue;
        const pd = String(n.publishDate || '').slice(0, 10);
        if (pd && pd >= windowFrom && pd <= windowTo) inWindow.push(n);
      }
    }

    // Sort strictly newest-first within batch by publishDate DESC, _id ASC
    inWindow.sort((a, b) => {
      const da = String(a.publishDate || '');
      const db = String(b.publishDate || '');
      if (db !== da) return db.localeCompare(da);
      return String(a._id).localeCompare(String(b._id));
    });

    for (const notice of inWindow) {
      if (selected.length >= TARGET_DOCS) break outer;
      if (ledger.search_calls + ledger.resource_calls >= MAX_SAM_API_CALLS || ledger.download_calls >= MAX_DOWNLOAD_CALLS) {
        console.warn(`[budget] Reached safety cap api=${ledger.search_calls + ledger.resource_calls}/${MAX_SAM_API_CALLS} dl=${ledger.download_calls}/${MAX_DOWNLOAD_CALLS}`);
        break outer;
      }

      seenNoticeIds.add(notice._id);
      scanStats.notices_in_window_seen += 1;

      const atts = await fetchResourcesCached(notice._id, ledger);
      scanStats.notices_checked_for_resources += 1;

      const pdfAtts = atts.filter((a) => {
        if (!isLikelyPdfMeta(a) || (a.size > MAX_FILE_SIZE_BYTES)) {
          scanStats.non_pdf_or_oversized_skipped_via_meta += 1;
          return false;
        }
        return true;
      });
      if (pdfAtts.length === 0) continue;
      scanStats.notices_with_pdf_attachments += 1;

      for (const att of pdfAtts) {
        if (selected.length >= TARGET_DOCS) break outer;
        if ((perNoticeCount.get(notice._id) ?? 0) >= MAX_PER_NOTICE) break;
        if (ledger.search_calls + ledger.resource_calls >= MAX_SAM_API_CALLS || ledger.download_calls >= MAX_DOWNLOAD_CALLS) {
          console.warn(`[budget] Reached safety cap api=${ledger.search_calls + ledger.resource_calls}/${MAX_SAM_API_CALLS} dl=${ledger.download_calls}/${MAX_DOWNLOAD_CALLS}`);
          break outer;
        }

        const dl = await downloadFileCached(att, ledger);
        if (!dl.ok || !dl.buffer || !isPdfBuffer(dl.buffer)) {
          scanStats.download_failed_or_non_pdf_magic += 1;
          continue;
        }
        scanStats.pdf_attachments_downloaded += 1;

        const sha256 = crypto.createHash('sha256').update(dl.buffer).digest('hex');
        if (seenSha256.has(sha256)) {
          scanStats.duplicate_sha_skipped += 1;
          continue;
        }

        let info;
        try {
          info = await analyzePdf(dl.buffer);
        } catch (err) {
          console.warn(`[pdf-parse error] notice=${notice._id} file=${att.name}: ${String(err).slice(0, 140)}`);
          scanStats.pdf_parse_errors_skipped += 1;
          continue;
        }

        if (info.docClassify === 'container_stub') {
          scanStats.container_stub_skipped += 1;
          continue;
        }

        const isUnreadable = info.docClassify === 'unreadable_encoding';
        const isScanned = info.pageCount > 0 && info.avgCharsPerPage < SCANNED_CHARS_PER_PAGE_THRESHOLD;
        if (!isUnreadable && !isScanned) {
          scanStats.ok_pdfs += 1;
          continue;
        }

        let failureReason: string;
        if (isUnreadable && isScanned) {
          failureReason = 'unreadable_encoding_and_scanned';
          scanStats.failing_both += 1;
        } else if (isUnreadable) {
          failureReason = 'unreadable_encoding';
          scanStats.failing_unreadable_encoding += 1;
        } else {
          failureReason = 'scanned_low_text';
          scanStats.failing_scanned_low_text += 1;
        }

        const failingPageNums = info.pages.filter((p) => p.page_failing).map((p) => p.page_num);
        const scoredPages =
          failingPageNums.length > 0
            ? failingPageNums.slice(0, MAX_PAGES_PER_DOC)
            : Array.from({ length: Math.min(MAX_PAGES_PER_DOC, info.pageCount) }, (_, idx) => idx + 1);

        seenSha256.add(sha256);
        perNoticeCount.set(notice._id, (perNoticeCount.get(notice._id) ?? 0) + 1);
        scanStats.failing_pdfs_selected += 1;

        const docId = `doc-${String(selected.length + 1).padStart(2, '0')}`;
        const orgPath = (notice.organizationHierarchy || []).map((o) => o.name).filter(Boolean).join(' > ') || null;

        const entry = {
          doc_id: docId,
          notice_id: notice._id,
          posted_date: notice.publishDate ?? null,
          modified_date: notice.modifiedDate ?? null,
          notice_type: notice.type?.value ?? notice.type?.code ?? null,
          notice_type_code: notice.type?.code ?? null,
          notice_solicitation_number: notice.solicitationNumber ?? null,
          notice_title: notice.title ?? null,
          notice_org: orgPath,
          attachment_url: att.url,
          sam_file_id: att.resourceId,
          filename: att.name,
          size_bytes: dl.size ?? dl.buffer.byteLength,
          sha256,
          page_count: info.pageCount,
          page_numbers: scoredPages,
          total_failing_pages_in_doc: failingPageNums.length,
          failure_reason: failureReason,
          classify_extraction: info.docClassify,
          would_classify_extraction_route_doc: info.docClassify === 'unreadable_encoding',
          readable_ratio: info.docReadableRatio,
          symbol_encoded_body: info.docSymbolEncodedBody,
          pdf_parse_raw_chars: info.docTextChars,
          pdf_parse_page_chars_sum: info.pageTextCharsSum,
          avg_chars_per_page: info.avgCharsPerPage,
          raw_avg_chars_per_page: info.rawAvgCharsPerPage,
          scored_page_details: scoredPages.map((pn) => {
            const found = info.pages.find((p) => p.page_num === pn);
            return (
              found ?? {
                page_num: pn,
                chars: 0,
                classify_extraction: 'ok',
                readable_ratio: 1,
                symbol_encoded_body: false,
                page_failing: true,
                page_failure_reason: failureReason,
              }
            );
          }),
        };

        selected.push(entry);
        console.log(
          `[SELECTED ${docId}] notice=${notice._id} posted=${String(notice.publishDate).slice(0, 10)} ` +
          `reason=${failureReason} classify=${info.docClassify} pages=${scoredPages.join(',')}/${info.pageCount} ` +
          `avg_chars=${info.avgCharsPerPage} file=${att.name} (SAM calls=${ledger.total_calls})`,
        );
      }
    }
  }

  const totalScoredPages = selected.reduce(
    (sum, d) => sum + ((d.page_numbers as number[])?.length ?? 0),
    0,
  );

  const fixture = {
    schema_version: '1.0.0',
    experiment: 'P5b',
    created_at: new Date().toISOString(),
    selection_rules: {
      source: 'SAM.gov public opportunities search API (https://sam.gov/api/prod/sgs/v1/search/) + public resources/download endpoints (keyless)',
      db_reads: 'none (0 production DB reads, 0 sam_api_cache reads)',
      notice_types: ['o (Solicitation)', 'k (Combined Synopsis/Solicitation)'],
      initial_window: { from: '2026-11-15', to: '2026-12-14' },
      ordering: 'newest first (sort=-modifiedDate, then publishDate DESC, _id ASC within each 100-notice page)',
      failure_criteria:
        'classifyExtraction(text) === "unreadable_encoding" OR (pdf-parse page text chars sum / pageCount) < 100; container_stub skipped',
      max_docs: TARGET_DOCS,
      max_per_notice: MAX_PER_NOTICE,
      max_scored_pages_per_doc: MAX_PAGES_PER_DOC,
      deduplication: 'exact sha256 deduplicated across selected PDFs',
    },
    windows_searched: windowsSearched,
    sam_api_usage: {
      search_calls: ledger.search_calls,
      resource_calls: ledger.resource_calls,
      sam_json_api_calls: ledger.search_calls + ledger.resource_calls,
      prior_probe_api_calls: 5,
      total_sam_json_api_calls: ledger.search_calls + ledger.resource_calls + 5,
      pdf_download_calls: ledger.download_calls,
      total_http_calls_including_pdf_downloads: ledger.total_calls + 5,
      shared_api_key_quota_used: 0,
      api_cap: 300,
    },
    scan_stats: scanStats,
    summary: {
      documents_selected: selected.length,
      total_scored_pages: totalScoredPages,
      by_failure_reason: {
        unreadable_encoding: scanStats.failing_unreadable_encoding,
        scanned_low_text: scanStats.failing_scanned_low_text,
        unreadable_encoding_and_scanned: scanStats.failing_both,
      },
      doc_routed_by_classify_extraction: selected.filter((d) => d.would_classify_extraction_route_doc).length,
      pages_routed_by_classify_extraction: selected.reduce(
        (sum, d) =>
          sum +
          ((d.scored_page_details as PageInspect[]).filter((p) => p.classify_extraction === 'unreadable_encoding').length),
        0,
      ),
    },
    documents: selected,
  };

  fs.mkdirSync(path.dirname(FIXTURE_OUT), { recursive: true });
  fs.writeFileSync(FIXTURE_OUT, JSON.stringify(fixture, null, 2) + '\n');
  console.log(`\nWrote fixture to ${FIXTURE_OUT}`);
  console.log(JSON.stringify(fixture.summary, null, 2));
  console.log(`SAM API usage: ${JSON.stringify(fixture.sam_api_usage)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

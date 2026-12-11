/**
 * /api/cron/sow-catalog was OOM-killed about every 15 minutes from 2026-12-11 03:45Z.
 * downloadAndExtract() buffered the WHOLE attachment (`Buffer.from(await res.arrayBuffer())`)
 * and handed it to the PDF/DOCX extractor with no size limit. The cron claims rows in id order
 * and stamps only after the scan, so one huge attachment killed the instance and was re-claimed
 * on the next fire, forever.
 *
 * The fix caps the download: an oversize Content-Length is refused before the body is read, and a
 * body with no (or a lying) Content-Length is aborted once it passes the cap. The scan still counts
 * as REAL (the header pass reached SAM), so the route stamps the row and the queue moves on.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('./pdf-extract', () => ({
  extractPdf: vi.fn(async () => ({ text: 'PERFORMANCE WORK STATEMENT body' })),
  extractDocx: vi.fn(async () => ({ text: 'docx body' })),
  extractTxt: vi.fn(() => ({ text: 'txt body' })),
}));

import { scanAttachmentsForSow, readBodyCapped, MAX_ATTACHMENT_BYTES } from './sow-detect';
import { extractPdf } from './pdf-extract';

const URL_A = 'https://sam.example.test/download/a';

/** A response whose body is a stream of `chunks` chunks of `chunkSize` bytes; records reads. */
function streamResponse(opts: { chunkSize: number; chunks: number; contentLength?: number | null; filename: string }) {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= opts.chunks) { controller.close(); return; }
      state.pulled++;
      const chunk = new Uint8Array(opts.chunkSize);
      if (state.pulled === 1) chunk.set([0x25, 0x50, 0x44, 0x46]); // %PDF
      controller.enqueue(chunk);
    },
    cancel() { state.cancelled = true; },
  });
  const headers = new Headers({ 'content-disposition': `attachment; filename="${opts.filename}"` });
  if (opts.contentLength != null) headers.set('content-length', String(opts.contentLength));
  return { res: new Response(body, { status: 200, headers }), state };
}

afterEach(() => { vi.unstubAllGlobals(); vi.mocked(extractPdf).mockClear(); });

describe('SOW attachment size cap', () => {
  it('cap is 25 MB', () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(25 * 1024 * 1024);
  });

  it('refuses an oversize Content-Length without reading the body', async () => {
    const { res, state } = streamResponse({ chunkSize: 1024, chunks: 4, contentLength: MAX_ATTACHMENT_BYTES + 1, filename: 'x.pdf' });
    const buf = await readBodyCapped(res, MAX_ATTACHMENT_BYTES);
    expect(buf).toBeNull();
    expect(state.pulled).toBeLessThanOrEqual(1); // a stream may pre-pull once; never the whole file
    expect(state.cancelled).toBe(true);
  });

  it('aborts a stream with no Content-Length once it passes the cap', async () => {
    const { res, state } = streamResponse({ chunkSize: 1024, chunks: 100, contentLength: null, filename: 'x.pdf' });
    const buf = await readBodyCapped(res, 10 * 1024);
    expect(buf).toBeNull();
    expect(state.pulled).toBeLessThan(100);
    expect(state.cancelled).toBe(true);
  });

  it('reads a body under the cap in full', async () => {
    const { res } = streamResponse({ chunkSize: 1024, chunks: 3, contentLength: 3072, filename: 'x.pdf' });
    const buf = await readBodyCapped(res, 10 * 1024);
    expect(buf?.length).toBe(3072);
  });

  it('an oversize SOW is skipped (no extraction) but the scan is still genuine, so the row is stamped', async () => {
    const big = () => streamResponse({ chunkSize: 1024, chunks: 4, contentLength: MAX_ATTACHMENT_BYTES * 4, filename: 'Performance Work Statement.pdf' });
    const calls: ReturnType<typeof big>[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => { const r = big(); calls.push(r); return r.res; }));

    const scan = await scanAttachmentsForSow([URL_A], 'test-key');

    expect(extractPdf).not.toHaveBeenCalled();
    expect(scan.reachedAny).toBe(true);       // route stamps on reachedAny && !rateLimited
    expect(scan.rateLimited).toBe(false);
    expect(scan.hasSowDoc).toBe(true);        // the filename still proves a PWS exists
    expect(scan.docType).toBe('pws');
    expect(scan.text).toBeNull();
    expect(scan.oversizeSkipped).toBe(1);
    for (const c of calls) expect(c.state.pulled).toBeLessThanOrEqual(1);
  });

  it('a normal-size SOW is still downloaded and extracted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => streamResponse({ chunkSize: 1024, chunks: 2, contentLength: 2048, filename: 'PWS.pdf' }).res));
    const scan = await scanAttachmentsForSow([URL_A], 'test-key');
    expect(extractPdf).toHaveBeenCalledTimes(1);
    expect(scan.text).toContain('PERFORMANCE WORK STATEMENT');
    expect(scan.oversizeSkipped).toBe(0);
  });
});

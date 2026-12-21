/**
 * SAM_DOCS_READONLY=on must suppress EVERY write of getSolicitationDocuments, including the mcp_external_cache row
 * of a cold fetch (2026-12-13: an extraction-eval snapshot run in read-only mode wrote 3 cache rows).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const setCached = vi.fn(async () => undefined);
const upload = vi.fn(async () => ({ error: null }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const chain: Record<string, unknown> = new Proxy({}, {
        get: (_t, prop: string) => {
          if (prop === 'then') return undefined;
          if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: null });
          if (prop === 'order') return async () => ({ data: [] });
          return () => chain;
        },
      });
      return chain;
    },
    storage: { from: () => ({ upload, createSignedUrl: async () => ({ data: null }) }) },
  }),
}));
vi.mock('@/lib/mcp/external-cache', () => ({ getCached: async () => null, setCached }));
vi.mock('@/lib/sam/fetch-pursuit-docs', () => ({
  normalizeNoticeId: (s: string) => s,
  MAX_EXTRACTED_TEXT_CHARS: 1_000_000,
  fetchAndExtractNoticeFiles: async () => ({
    found: true,
    degraded: false,
    trace: [],
    documents: [{ fileId: 'f1', filename: 'PWS.pdf', mime: 'application/pdf', pageCount: 2, extractedText: 'The contractor shall provide services.', samUrl: 'https://sam.gov/x', buffer: Buffer.from('x'), docKind: 'sow_pws' }],
  }),
}));

const { getSolicitationDocuments } = await import('./solicitation-documents');
const NOTICE = '0c32ad3cb6494c38a7de4aa1c93e38b6';

describe('SAM_DOCS_READONLY', () => {
  const prev = process.env.SAM_DOCS_READONLY;
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { if (prev === undefined) delete process.env.SAM_DOCS_READONLY; else process.env.SAM_DOCS_READONLY = prev; });

  it('on: a cold fetch returns the documents and writes neither Storage nor the external cache', async () => {
    process.env.SAM_DOCS_READONLY = 'on';
    const r = await getSolicitationDocuments({ noticeId: NOTICE });
    expect(r.documents.length).toBe(1);
    expect(upload).not.toHaveBeenCalled();
    expect(setCached).not.toHaveBeenCalled();
  });

  it('off: the same cold fetch caches its documents', async () => {
    delete process.env.SAM_DOCS_READONLY;
    await getSolicitationDocuments({ noticeId: NOTICE });
    expect(setCached).toHaveBeenCalledTimes(1);
  });
});

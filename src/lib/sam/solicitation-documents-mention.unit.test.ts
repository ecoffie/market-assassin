/**
 * get_solicitation_documents must never return another notice's documents for an id that notice only MENTIONS.
 * Production 2026-12-13: notice_id "DECAWTO2026" returned HQ Maintenance's 14 attachments because the HQ
 * presolicitation says the WTO posting was "previously provided by Notice ID DECAWTO2026".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchFiles = vi.fn(async () => ({ found: true, degraded: false, trace: [], documents: [] }));
const resolveSolicitation = vi.fn();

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
    storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: null }) }) },
  }),
}));
vi.mock('@/lib/mcp/external-cache', () => ({ getCached: async () => null, setCached: async () => undefined }));
vi.mock('@/lib/sam/fetch-pursuit-docs', () => ({
  normalizeNoticeId: (s: string) => s,
  MAX_EXTRACTED_TEXT_CHARS: 1_000_000,
  fetchAndExtractNoticeFiles: fetchFiles,
}));
vi.mock('@/lib/sam/resolve-solicitation', async (orig) => ({
  ...(await orig<typeof import('@/lib/sam/resolve-solicitation')>()),
  resolveSolicitation,
}));

const { getSolicitationDocuments } = await import('./solicitation-documents');

function candidate(notice_id: string, solicitation_number: string, title: string, matched_by: string) {
  return { notice: { notice_id, solicitation_number, title }, matched_by };
}

describe('get_solicitation_documents for an id only mentioned by other notices', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('returns no documents, lists the mentioning notices, and says they are other notices', async () => {
    resolveSolicitation.mockResolvedValue({
      canonical: null,
      candidates: [
        candidate('3186bcea31ad46b684256aa4865b6f5d', 'HQC01026QE022', 'HQ Maintenance Services', 'description_mention'),
        candidate('efd38b9ecf4749848b515e42a2fa29fd', 'HQC01026QE016', 'Spangdahlem Total Maintenance', 'description_mention'),
      ],
    });
    const r = await getSolicitationDocuments({ noticeId: 'DECAWTO2026' });
    expect(r.documents).toHaveLength(0);
    expect(r.listed_attachments).toHaveLength(0);
    expect(r.notice_id).toBe('DECAWTO2026');
    expect(r.title).toBeNull();
    expect(r.mentioned_in?.map((m) => m.notice_id)).toEqual([
      '3186bcea31ad46b684256aa4865b6f5d',
      'efd38b9ecf4749848b515e42a2fa29fd',
    ]);
    expect(r.retrieval_limitation).toMatch(/only mentioned/);
    expect(r.retrieval_limitation).toMatch(/not DECAWTO2026's/);
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  it('an id with no stored notice and no mentions behaves as before (no mentioned_in)', async () => {
    resolveSolicitation.mockResolvedValue({ canonical: null, candidates: [] });
    const r = await getSolicitationDocuments({ noticeId: 'ZZZ0000000NONE' });
    expect(r.mentioned_in).toBeUndefined();
  });
});

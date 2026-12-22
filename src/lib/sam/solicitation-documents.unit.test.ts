/**
 * getSolicitationDocuments: the known-ID branch that decides whether a notice that only MENTIONS the id
 * may be adopted as it. Resolved identity proceeds; candidates without identity return no documents.
 * (Wider mention/ambiguity wording and MCP wrapper coverage: solicitation-documents-mention.unit.test.ts.)
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchFiles = vi.fn(async () => ({ found: true, degraded: false, trace: [], documents: [] }));
const resolveSolicitation = vi.fn();
const LATEST_ID = '3186bcea31ad46b684256aa4865b6f5d';
// Non-empty so the adopted notice is served from storage: an empty body would call the live SAM description fetch.
const STORED_DESCRIPTION = 'Preventive, unscheduled and emergency maintenance for DeCA Vogelweh HQ.';

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      let notice: string | null = null;
      const chain: Record<string, unknown> = new Proxy({}, {
        get: (_t, prop: string) => {
          if (prop === 'then') return undefined;
          if (prop === 'eq') return (_col: string, val: string) => { notice = val; return chain; };
          if (prop === 'maybeSingle' || prop === 'single') {
            return async () => ({
              data: notice === LATEST_ID
                ? { notice_id: LATEST_ID, title: 'HQ Maintenance Services', solicitation_number: 'HQC01026QE022', description: STORED_DESCRIPTION, sow_text: '', attachments: [], raw_data: {} }
                : null,
            });
          }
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

const cand = (matched_by: string) => ({
  notice: { notice_id: LATEST_ID, solicitation_number: 'HQC01026QE022', title: 'HQ Maintenance Services' },
  matched_by,
});

describe('getSolicitationDocuments known-ID resolution branch', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('candidates without identity: no documents, mentioned_in lists them, matched_by is mapped', async () => {
    resolveSolicitation.mockResolvedValue({
      canonical: null,
      candidates: [cand('description_mention'), cand('description_identifier')],
    });
    const r = await getSolicitationDocuments({ noticeId: 'DECAWTO2026' });
    expect(r.documents).toHaveLength(0);
    expect(r.mentioned_in?.map((m) => m.matched_by)).toEqual(['description_mention', 'description_identifier']);
    expect(r.retrieval_limitation).toBeTruthy();
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  it('a resolved identity is adopted: the stored notice is read and no mention list is returned', async () => {
    resolveSolicitation.mockResolvedValue({
      canonical: { notice: { notice_id: LATEST_ID, solicitation_number: 'HQC01026QE022', title: 'HQ Maintenance Services' }, matched_by: 'solicitation_number' },
      candidates: [cand('description_mention')],
    });
    const r = await getSolicitationDocuments({ noticeId: 'HQC01026QE022' });
    expect(r.mentioned_in).toBeUndefined();
    expect(r.notice_id).toBe(LATEST_ID);
    expect(r.title).toBe('HQ Maintenance Services');
    expect(r.description).toBe(STORED_DESCRIPTION);
  });
});

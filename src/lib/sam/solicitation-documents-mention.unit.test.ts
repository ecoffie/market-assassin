/**
 * get_solicitation_documents must never return another notice's documents for an id that notice only MENTIONS.
 * Production 2026-12-13: notice_id "DECAWTO2026" returned HQ Maintenance's 14 attachments because the HQ
 * presolicitation says the WTO posting was "previously provided by Notice ID DECAWTO2026".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

const { getSolicitationDocuments, mentionOnlyLimitation } = await import('./solicitation-documents');
const { solicitationDocuments } = await import('@/mcp/tools/solicitation-documents');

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

describe('ambiguous alias (several solicitations claim the id)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('says the id is used by more than one solicitation, and returns no documents', async () => {
    resolveSolicitation.mockResolvedValue({
      canonical: null,
      candidates: [
        candidate('a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1', 'N0017426RFPREQONE', 'Lot One', 'description_identifier'),
        candidate('b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2', 'N0017426RFPREQTWO', 'Lot Two', 'description_identifier'),
      ],
    });
    const r = await getSolicitationDocuments({ noticeId: 'N0017426R1003' });
    expect(r.documents).toHaveLength(0);
    expect(r.mentioned_in?.every((m) => m.matched_by === 'description_identifier')).toBe(true);
    expect(r.retrieval_limitation).toMatch(/used by more than one solicitation/);
    expect(r.retrieval_limitation).not.toMatch(/only mentioned/);
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  it('mentionOnlyLimitation: any alias in the list selects the ambiguity wording; all-mention selects the mention wording', () => {
    const m = (matched_by: 'description_mention' | 'description_identifier') =>
      ({ notice_id: 'n', solicitation_number: 's', title: 't', matched_by });
    expect(mentionOnlyLimitation('X1', [m('description_identifier'), m('description_identifier')])).toMatch(/more than one solicitation/);
    expect(mentionOnlyLimitation('X1', [m('description_mention'), m('description_mention')])).toMatch(/only mentioned in the text of 2 other notice/);
  });
});

describe('MCP get_solicitation_documents wrapper forwards the mention-only signals', () => {
  const prior = process.env.MCP_ENABLE_AI_HINT;
  beforeEach(() => { vi.clearAllMocks(); process.env.MCP_ENABLE_AI_HINT = 'true'; });
  afterEach(() => {
    if (prior === undefined) delete process.env.MCP_ENABLE_AI_HINT;
    else process.env.MCP_ENABLE_AI_HINT = prior;
  });

  it('mentioned_in, _meta.retrieval_limitation and _ai_hint.summary all carry the limitation', async () => {
    resolveSolicitation.mockResolvedValue({
      canonical: null,
      candidates: [
        candidate('3186bcea31ad46b684256aa4865b6f5d', 'HQC01026QE022', 'HQ Maintenance Services', 'description_mention'),
      ],
    });
    const r = await solicitationDocuments({ notice_id: 'DECAWTO2026' });
    expect(r.documents).toHaveLength(0);
    expect(r.mentioned_in?.map((m) => m.notice_id)).toEqual(['3186bcea31ad46b684256aa4865b6f5d']);
    expect(r._meta.retrieval_limitation).toMatch(/only mentioned/);
    expect(r._ai_hint?.summary).toBe(r._meta.retrieval_limitation);
    expect(r._ai_hint?.key_caveats).toContain(r._meta.retrieval_limitation);
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  it('a normal not-found id carries no mentioned_in', async () => {
    resolveSolicitation.mockResolvedValue({ canonical: null, candidates: [] });
    const r = await solicitationDocuments({ notice_id: 'ZZZ0000000NONE' });
    expect(r.mentioned_in).toBeUndefined();
  });
});

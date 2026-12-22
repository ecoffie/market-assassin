/**
 * getSolicitationDocuments: the known-ID branch that decides whether a notice that only MENTIONS the id
 * may be adopted as it. Resolved identity proceeds; candidates without identity return no documents.
 * (Wider mention/ambiguity wording and MCP wrapper coverage: solicitation-documents-mention.unit.test.ts.)
 */
import { beforeEach, describe, expect, it, vi, afterAll, beforeAll } from 'vitest';

const fetchFiles = vi.fn(async () => ({ found: true, degraded: false, trace: [], documents: [] }));
const resolveSolicitation = vi.fn();
const findNewerVersionChecked = vi.fn();
const BPA_ID = '7d1a0c2e9b6f4e1a8c3d5b7f9e2a4c6d';
const BPA_DESC = 'Only current LMIR BPA holders may submit quotes for this requirement.';
const LATEST_ID = '3186bcea31ad46b684256aa4865b6f5d';
const OLDER_RFI_ID = '96cf7b8d4c794b6ab87aeba851561356';
const NEWER_RFI_ID = '3e68158b511f453d9a1ae77874333399';
// Non-empty so the adopted notice is served from storage: an empty body would call the live SAM description fetch.
const STORED_DESCRIPTION = 'Preventive, unscheduled and emergency maintenance for DeCA Vogelweh HQ.';
const OLDER_RFI_DESC =
  'Response deadline: January 14, 2027 at 6:00 pm CT. RFI Disclaimer: This RFI is issued solely for information and planning purposes and does not constitute a solicitation.';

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
                ? { notice_id: LATEST_ID, title: 'HQ Maintenance Services', solicitation_number: 'HQC01026QE022', posted_date: '2026-12-10T00:00:00Z', description: STORED_DESCRIPTION, sow_text: '', attachments: [], raw_data: {} }
                : notice === OLDER_RFI_ID
                  ? { notice_id: OLDER_RFI_ID, title: 'RFP-797-FSS-00-0115-R4', solicitation_number: '797-FSS-00-0115-R5', posted_date: '2026-12-14T00:00:00Z', description: OLDER_RFI_DESC, sow_text: '', attachments: [], raw_data: {} }
                  : notice === BPA_ID
                    ? { notice_id: BPA_ID, title: 'LMIR call', solicitation_number: '1240BG27Q0004', posted_date: '2026-12-14T00:00:00Z', description: BPA_DESC, sow_text: '', attachments: [], raw_data: {} }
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
vi.mock('@/lib/sam/newer-version', async (orig) => ({
  ...(await orig<typeof import('@/lib/sam/newer-version')>()),
  findNewerVersionChecked,
}));

const { getSolicitationDocuments } = await import('./solicitation-documents');

const cand = (matched_by: string) => ({
  notice: { notice_id: LATEST_ID, solicitation_number: 'HQC01026QE022', title: 'HQ Maintenance Services' },
  matched_by,
});

describe('getSolicitationDocuments known-ID resolution branch', () => {
  // Fixed clock: the Step-36 audit window (fixture dates are relative to it).
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  beforeEach(() => {
    vi.clearAllMocks();
    findNewerVersionChecked.mockResolvedValue({ newer: null, checked: true });
  });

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
    expect(r.newer_version).toBeUndefined();
    expect(r.notice_text).toBeUndefined();
  });

  // Regression: 2026-12-21 Step-36 Notice Verify (AP-H1 Opus 797-FSS-00-0115-R5 / AP-U3 Haiku N6134027Q1006).
  // Reading an older amendment by UUID keeps the pinned UUID (#1557) while disclosing the newer amendment (#3279)
  // An RFI's own "does not constitute a solicitation" is NOT a withdrawal: it stays answerable (notice_text absent).
  it('exact-UUID read of an older amendment discloses newer_version without swapping notice_id', async () => {
    findNewerVersionChecked.mockResolvedValue({ checked: true, newer: {
      notice_id: NEWER_RFI_ID,
      posted_date: '2026-12-16T00:00:00Z',
      response_deadline: '2027-01-15T23:00:00Z',
      status: 'open',
      latest_amendment: null,
      family_version_count: 2,
      family_deadline_conflict: false,
    } });
    const r = await getSolicitationDocuments({ noticeId: OLDER_RFI_ID, samCacheOnly: true });
    expect(r.notice_id).toBe(OLDER_RFI_ID);
    expect(r.newer_version).toMatchObject({ notice_id: NEWER_RFI_ID, posted_date: '2026-12-16T00:00:00Z' });
    expect(r.newer_version_note).toContain('2026-12-16');
    expect(r.newer_version_note).toContain('2027-01-15');
    expect(r.notice_text).toBeUndefined();
  });

  // Regression case notice-body-overrides-status: the newer version says the posting is no longer valid.
  it('an older amendment read by UUID carries the newer version\'s withdrawal, with its own words', async () => {
    findNewerVersionChecked.mockResolvedValue({ checked: true, newer: {
      notice_id: NEWER_RFI_ID,
      posted_date: '2026-12-16T00:00:00Z',
      response_deadline: '2027-01-15T23:00:00Z',
      status: 'closed',
      latest_amendment: null,
      family_version_count: 2,
      family_deadline_conflict: false,
      notice_text: {
        state: 'read', withdrawn: true, restricted: false,
        findings: [{ reason: 'no_longer_valid', quote: 'This posting is no long valid.' }],
      },
    } });
    const r = await getSolicitationDocuments({ noticeId: OLDER_RFI_ID, samCacheOnly: true });
    expect(r.notice_id).toBe(OLDER_RFI_ID);
    expect(r.notice_text?.withdrawn).toBe(true);
    expect(r.notice_text?.note).toContain(NEWER_RFI_ID);
    expect(r.notice_text?.note).toContain('"This posting is no long valid."');
  });
  // Neon review on #3607: a failed family read must not leave the pinned record's restriction reading as the latest.
  it('a failed newer-version read drops the pinned restriction and says the latest version is unknown', async () => {
    findNewerVersionChecked.mockResolvedValue({ newer: null, checked: false });
    const r = await getSolicitationDocuments({ noticeId: BPA_ID, samCacheOnly: true });
    expect(r.notice_text).toBeUndefined();
    expect(r.notice_text_unavailable).toBe(true);
    expect(r.latest_version_unchecked).toBe(true);
    expect(r.latest_version_note).toContain('could not be checked');
  });

  it('the pinned restriction stands when the family read succeeds with no newer version', async () => {
    const r = await getSolicitationDocuments({ noticeId: BPA_ID, samCacheOnly: true });
    expect(r.notice_text?.restricted).toBe(true);
    expect(r.notice_text_unavailable).toBeUndefined();
  });

  it('a newer version whose text is unreadable replaces the older reading with unknown, never a clean record', async () => {
    findNewerVersionChecked.mockResolvedValue({ checked: true, newer: {
      notice_id: NEWER_RFI_ID, posted_date: '2026-12-16T00:00:00Z', response_deadline: '2027-01-15T23:00:00Z', status: 'unknown',
      latest_amendment: null, family_version_count: 2, family_deadline_conflict: false,
      notice_text: { state: 'unavailable', withdrawn: false, restricted: false, findings: [] },
    } });
    const r = await getSolicitationDocuments({ noticeId: BPA_ID, samCacheOnly: true });
    expect(r.notice_text).toBeUndefined();
    expect(r.notice_text_unavailable).toBe(true);
  });
});

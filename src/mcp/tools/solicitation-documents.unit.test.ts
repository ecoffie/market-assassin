/**
 * MCP wrapper tests for get_solicitation_documents: verifies Step-36 notice-integrity fields
 * (newer_version, newer_version_note, notice_text) pass through cleanly to MCP callers.
 */
import { describe, expect, it, vi, afterAll, beforeAll } from 'vitest';

const getSolicitationDocuments = vi.fn();

vi.mock('@/lib/sam/solicitation-documents', () => ({
  getSolicitationDocuments,
}));
vi.mock('@/lib/mcp/flags', () => ({
  mcpFlags: { aiHint: true },
}));

const { solicitationDocuments } = await import('./solicitation-documents');

describe('MCP solicitationDocuments wrapper: newer_version + notice_text passthrough', () => {
  // Fixed clock: the Step-36 audit window (fixture dates are relative to it).
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  it('passes newer_version, newer_version_note, and notice_text through and appends caveats to _ai_hint', async () => {
    getSolicitationDocuments.mockResolvedValue({
      notice_id: '96cf7b8d4c794b6ab87aeba851561356',
      title: 'RFP-797-FSS-00-0115-R4',
      solicitation_number: '797-FSS-00-0115-R5',
      agency: 'VETERANS AFFAIRS, DEPARTMENT OF',
      description: 'Response deadline: January 14, 2027. This RFI does not constitute a solicitation.',
      description_truncated: false,
      sow_text: '',
      sow_text_truncated: false,
      documents: [],
      source: 'cache',
      degraded: false,
      coverage: {
        documents_total: 0,
        documents_complete: 0,
        documents_with_more_text: 0,
        documents_unavailable: 0,
        documents_extraction_capped: 0,
        documents_not_requested: 0,
        scoped: false,
        complete: false,
      },
      listed_attachments: [],
      attachments_listed: 0,
      attachments_with_text: 0,
      piee: false,
      piee_links: [],
      retrieval_limitation: null,
      newer_version: {
        notice_id: '3e68158b511f453d9a1ae77874333399',
        posted_date: '2026-12-16T00:00:00Z',
        response_deadline: '2027-01-15T23:00:00Z',
        status: 'open',
        latest_amendment: null,
        family_version_count: 2,
        family_deadline_conflict: false,
      },
      newer_version_note: 'This is an older version of this solicitation. A newer amendment was posted on 2026-12-16; its response deadline is 2027-01-15.',
      notice_text: {
        withdrawn: true,
        restricted: false,
        findings: [{ reason: 'no_longer_valid', quote: 'This posting is no long valid.' }],
        note: 'A newer version of this solicitation (3e68158b511f453d9a1ae77874333399) says: The latest version of this notice says it no longer stands: "This posting is no long valid." Do not present it as open or biddable.',
      },
    });

    const out = await solicitationDocuments({ notice_id: '96cf7b8d4c794b6ab87aeba851561356' });
    expect(out.newer_version?.notice_id).toBe('3e68158b511f453d9a1ae77874333399');
    expect(out.newer_version_note).toContain('2026-12-16');
    expect(out.notice_text?.withdrawn).toBe(true);
    expect(out._ai_hint?.key_caveats).toContain(out.newer_version_note);
    expect(out._ai_hint?.key_caveats).toContain(out.notice_text?.note);
  });
});

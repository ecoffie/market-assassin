/**
 * #3421 (rule 9): understand_customer on an OLDER notice must carry the same "a newer amendment exists" disclosure that
 * lookup_solicitation gives (#3283), through the same shared helper (src/lib/sam/newer-version.ts), and must never
 * present the older deadline as current. Self-check probe: notice 2fc4214f… showed deadline 12-14 with no newer_version
 * while lookup_solicitation reported 46a109cd… (deadline 12-16).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  return {
    row: null as null | Record<string, unknown>,
    family: null as null | Record<string, unknown>,
    resolverCalls: [] as string[],
  };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.row, error: null }) };
    return { from: () => q };
  },
}));
vi.mock('@/lib/sam/resolve-solicitation', () => ({
  resolveCanonicalSolicitation: vi.fn(async (sol: string) => { h.resolverCalls.push(sol); return h.family; }),
}));
vi.mock('@/lib/agency-hierarchy/unified-search', () => ({ getAgency: vi.fn(async () => null) }));
vi.mock('@/lib/agency-intelligence', () => ({ getUnifiedAgencyIntelligence: vi.fn(async () => null) }));

const { understandCustomer } = await import('./understand-customer');
const { newerVersionNote } = await import('@/lib/sam/newer-version');

const OLD = {
  notice_id: '2fc4214fd3754106ac745bf93a29369e', solicitation_number: '70CDCR25R00000001', title: 'NCCS support',
  description: 'Support services.', sow_text: null, department: 'HOMELAND SECURITY, DEPARTMENT OF', sub_tier: null,
  naics_code: '541512', set_aside_code: null, set_aside_description: null, notice_type: 'Solicitation',
  response_deadline: '2025-03-14T16:00:00Z', ui_link: null, posted_date: '2025-02-01T00:00:00Z',
};
const familyCurrent = (noticeId: string, posted: string) => ({
  notice: { notice_id: noticeId, posted_date: posted },
  response_deadline: '2025-03-16T16:00:00Z', status: 'open', amendment: '0002', version_count: 3, deadline_conflict: true,
});

beforeEach(() => {
  h.row = { ...OLD };
  h.family = null;
  h.resolverCalls = [];
});

describe('understand_customer discloses a newer amendment (rule 9, reusing the #3283 helper)', () => {
  it('an older notice carries newer_version + the shared note, and a host rule forbids presenting its deadline as current', async () => {
    h.family = familyCurrent('46a109cd0000000000000000000000aa', '2025-02-20T00:00:00Z');
    const r = await understandCustomer({ notice_id: OLD.notice_id });
    const o = r.the_opportunity_says;
    expect(h.resolverCalls).toEqual(['70CDCR25R00000001']);
    expect(o.newer_version).toMatchObject({ notice_id: '46a109cd0000000000000000000000aa', response_deadline: '2025-03-16T16:00:00Z' });
    expect(o.newer_version_note).toBe(newerVersionNote(o.newer_version!));
    expect(o.newer_version_note).toMatch(/older version.*2025-03-16/);
    // The record keeps its own deadline (identity is never swapped) but the host is told it is not current.
    expect(o.response_deadline).toBe('2025-03-14T16:00:00Z');
    expect(r.presentation.host_rules.join(' ')).toMatch(/never present its response_deadline as the current deadline/);
  });

  it('control: the current notice (family current = this record) is unchanged — no newer_version, no extra rule', async () => {
    h.family = familyCurrent(OLD.notice_id, OLD.posted_date);
    const r = await understandCustomer({ notice_id: OLD.notice_id });
    expect(r.the_opportunity_says.newer_version).toBeUndefined();
    expect(r.the_opportunity_says.newer_version_note).toBeUndefined();
    expect(r.presentation.host_rules.join(' ')).not.toMatch(/newer_version/);
  });

  it('control: no family (resolver finds nothing) and no solicitation number make no claim', async () => {
    let r = await understandCustomer({ notice_id: OLD.notice_id });
    expect(r.the_opportunity_says.newer_version).toBeUndefined();
    h.row = { ...OLD, solicitation_number: null };
    h.family = familyCurrent('46a109cd0000000000000000000000aa', '2025-02-20T00:00:00Z');
    r = await understandCustomer({ notice_id: OLD.notice_id });
    expect(r.the_opportunity_says.newer_version).toBeUndefined();
  });
});

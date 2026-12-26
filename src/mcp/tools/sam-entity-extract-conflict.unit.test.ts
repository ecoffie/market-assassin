/**
 * lookup_sam_entity — a stored row that CONTRADICTS ITSELF on a certification.
 *
 * `certifications` lists the program while `certification_records` says expired. Jordon (N4BAZDMM7DV7) carried exactly
 * this HUBZone conflict while SBA showed HUBZone active, so the answer is unknown: never `false`, never a positive.
 * The row goes through the REAL entity-local-fallback mapper (only the Supabase client is stubbed).
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';

const mockFrom = vi.fn();
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => mockFrom(t) }) }));

const { lookupSamEntity } = await import('./sam-entity');
const { projectChatgptResult } = await import('@/lib/mcp/chatgpt-profile');

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-09T12:00:00Z')); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  mockFrom.mockReset();
  process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://x';
  process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'k';
});

/** Stored sam_entities row in the production column shape. */
function stubRow(uei: string, certifications: string[], certification_records: unknown[]) {
  const row = {
    uei, cage_code: null, legal_business_name: 'CONFLICT CO', dba_name: null,
    physical_city: null, physical_state: null, physical_zip: null, physical_country: 'USA',
    primary_naics: null, naics_codes: [], certifications, certification_records,
    registration_status: 'Active', registration_expiry: null, exclusion_flag: false, sam_url: null,
    synced_at: '2026-08-25T00:00:00.000+00:00',
  };
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'ilike', 'order', 'gt', 'contains']) chain[m] = () => chain;
  chain.limit = () => Promise.resolve({ data: [row], error: null });
  mockFrom.mockReturnValue(chain);
}

async function both(uei: string) {
  const r = await lookupSamEntity({ uei });
  return { r, outs: [JSON.parse(JSON.stringify(r)), projectChatgptResult('lookup_sam_entity', r as unknown as Record<string, unknown>)] };
}
const statusOf = (out: { certification_status: Array<{ program: string }> }, p: string) =>
  out.certification_status.find((c) => c.program === p) as { status: string; reasons: string[] };

describe('a stored row whose two certification columns disagree', () => {
  it.each([
    ['HUBZone', 'hasHUBZone', 'XX20240318', '2024-03-18'],
    ['8(a)', 'has8a', 'A620250612', '2025-06-12'],
  ])('%s listed but recorded expired → unknown on BOTH hosts, never held', async (program, flag, source_code, expires) => {
    stubRow('CONFLICT0001', [program], [{ source_code, certification_type: program, certification_status: 'expired', certification_expires_on: expires }]);
    const { r, outs } = await both('CONFLICT0001');
    for (const out of outs) {
      expect(out.entity[flag]).toBeUndefined();
      expect(statusOf(out, program)).toMatchObject({ status: 'not_established' });
      expect(statusOf(out, program).reasons).toContain('conflicting_extract_fields');
      expect(out.certification_note).toMatch(/UNKNOWN, not "not certified"/);
    }
    expect((r.cert_provenance ?? []).some((c) => c.cert === program)).toBe(false);
    expect(r._meta.degraded).toBe(false);
  });
});

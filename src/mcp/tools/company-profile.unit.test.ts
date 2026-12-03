import { describe, it, expect, vi, beforeEach } from 'vitest';

const { inserted, existing, loadVaultContext, loadBidderProfileResult, embedVaultRow } = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  /** Rows already in the owner's Vault before the save (for the count read). */
  existing: { rows: [] as Array<Record<string, unknown>>, error: null as null | { message: string } },
  loadVaultContext: vi.fn(),
  loadBidderProfileResult: vi.fn(),
  embedVaultRow: vi.fn(async () => true),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row);
        return { select: () => ({ maybeSingle: async () => ({ data: { id: 'pp-1', ...row }, error: null }) }) };
      },
      select: () => ({
        eq: () => ({
          is: () => ({
            limit: async () => (existing.error ? { data: null, error: existing.error } : { data: [...existing.rows, ...inserted], error: null }),
          }),
        }),
      }),
    }),
  }),
}));
// The real stub filter (filterRealRows) is kept: only the two readers are mocked.
vi.mock('@/lib/proposal/loaders', async (orig) => ({ ...(await (orig() as Promise<Record<string, unknown>>)), loadVaultContext, loadBidderProfileResult }));
vi.mock('@/lib/vault/embed-evidence', () => ({ embedVaultRow }));
vi.mock('@/lib/alerts/capability-vector', () => ({ invalidateCapabilityVector: vi.fn(async () => {}) }));

import { buildPastPerformanceRow, savePastPerformance, getCompanyProfile } from './company-profile';

const REAL = { title: 'Grounds maintenance, Dayton parks', customer: 'City of Dayton', scope: 'Mowed and maintained 40 acres weekly.', confirm_real: true };

beforeEach(() => {
  inserted.length = 0;
  existing.rows = [];
  existing.error = null;
  loadVaultContext.mockReset();
  loadBidderProfileResult.mockReset();
  loadBidderProfileResult.mockResolvedValue({ status: 'ok', profile: {} });
});

describe('save_past_performance', () => {
  it('refuses without confirm_real (never saves an example or invented project)', () => {
    const r = buildPastPerformanceRow({ userEmail: 'a@x.com', ...REAL, confirm_real: undefined });
    expect(r.ok).toBe(false);
  });

  it('names the missing required fields', () => {
    const r = buildPastPerformanceRow({ userEmail: 'a@x.com', confirm_real: true, title: 'X' });
    expect(r).toMatchObject({ ok: false, missing_fields: ['customer', 'scope'] });
  });

  it('validates role, dates and value', () => {
    expect(buildPastPerformanceRow({ userEmail: 'a', ...REAL, role: 'boss' }).ok).toBe(false);
    expect(buildPastPerformanceRow({ userEmail: 'a', ...REAL, period_start: '03/2024' }).ok).toBe(false);
    expect(buildPastPerformanceRow({ userEmail: 'a', ...REAL, value: -5 }).ok).toBe(false);
    const ok = buildPastPerformanceRow({ userEmail: 'a', ...REAL, role: 'Sub', value: '$1,250,000', naics_codes: ['561730', 'abc'] });
    expect(ok).toMatchObject({ ok: true, row: { role: 'sub', contract_value: 1250000, naics_codes: ['561730'], agency: 'City of Dayton', source: 'mcp' } });
  });

  it('writes to the verified caller, ignoring any email in args', async () => {
    const r = await savePastPerformance({ ...REAL, userEmail: 'owner@x.com', ...({ user_email: 'victim@y.com' } as object) });
    expect(r.saved).toBe(true);
    expect(inserted[0].user_email).toBe('owner@x.com');
    expect(embedVaultRow).toHaveBeenCalled();
  });

  it('coach workspace: never writes into the client\'s record, only the caller\'s own', async () => {
    await savePastPerformance({ ...REAL, userEmail: 'coach@x.com', vaultEmail: 'client@clients.getmindy.ai' });
    expect(inserted[0].user_email).toBe('coach@x.com');
  });

  // Reviewer A item 2 on #2472: the count after a save must agree with get_company_profile.
  it('past_performance_count excludes Vault onboarding templates (same rule as get_company_profile)', async () => {
    existing.rows = [
      { id: 't1', contract_title: '[Contract Title]', scope_description: '[Describe the scope of work you performed]\n\n📝 Replace this with a real project you delivered.' },
      { id: 't2', contract_title: '[Contract Title]', scope_description: '[Describe the scope of work you performed]\n\n📝 Replace this with a real project you delivered.' },
    ];
    const r = await savePastPerformance({ ...REAL, userEmail: 'owner@x.com' });
    expect(r.saved).toBe(true);
    expect(r.past_performance_count).toBe(1); // the one real project just saved, not 3
  });

  it('a failed count read is null (unknown), never a number', async () => {
    existing.error = { message: 'boom' };
    const r = await savePastPerformance({ ...REAL, userEmail: 'owner@x.com' });
    expect(r.saved).toBe(true);
    expect(r.past_performance_count).toBeNull();
  });
});

describe('get_company_profile', () => {
  it('empty vault: lists what is missing and gives past-performance guidance', async () => {
    loadVaultContext.mockResolvedValue({ has_any: false, identity: null, past_performance: [], capabilities: [], team: [] });
    const r = await getCompanyProfile({ userEmail: 'new@x.com' });
    expect(r.counts.past_performance).toBe(0);
    expect(r.missing).toContain('past performance');
    expect(r.past_performance_guidance?.join(' ')).toMatch(/FAR 15\.305/);
  });

  it('a failed read is unavailable with a null count, never zero', async () => {
    loadVaultContext.mockResolvedValue({ has_any: false, past_performance: [], capabilities: [], team: [], unavailable: ['past_performance'] });
    const r = await getCompanyProfile({ userEmail: 'x@x.com' });
    expect(r.counts.past_performance).toBeNull();
    expect(r.missing).not.toContain('past performance');
    expect(r.past_performance_guidance).toBeUndefined();
    expect(r._meta.degraded).toBe(true);
  });

  // Reviewer A item 1 on #2472: a failed identity read is unavailable, not "missing UEI".
  it('identity unavailable: UEI and company name are not listed as missing', async () => {
    loadVaultContext.mockResolvedValue({ has_any: false, identity: null, past_performance: [], capabilities: [{}], team: [{}], unavailable: ['identity'] });
    const r = await getCompanyProfile({ userEmail: 'x@x.com' });
    expect(r.unavailable).toContain('identity');
    expect(r.missing).not.toContain('UEI');
    expect(r.missing).not.toContain('company name');
    expect(r._meta.degraded).toBe(true);
  });

  it('settings profile unavailable: company name is not listed as missing, UEI still is when identity was read', async () => {
    loadVaultContext.mockResolvedValue({ has_any: false, identity: {}, past_performance: [], capabilities: [{}], team: [{}] });
    loadBidderProfileResult.mockResolvedValue({ status: 'unavailable', profile: {}, error: 'boom' });
    const r = await getCompanyProfile({ userEmail: 'x@x.com' });
    expect(r.unavailable).toContain('settings_profile');
    expect(r.missing).not.toContain('company name');
    expect(r.missing).toContain('UEI');
  });

  it('both sources read and empty: UEI and company name are missing', async () => {
    loadVaultContext.mockResolvedValue({ has_any: false, identity: {}, past_performance: [], capabilities: [{}], team: [{}] });
    const r = await getCompanyProfile({ userEmail: 'x@x.com' });
    expect(r.missing).toEqual(expect.arrayContaining(['UEI', 'company name']));
  });

  it('returns saved projects', async () => {
    loadVaultContext.mockResolvedValue({
      has_any: true,
      identity: { legal_name: 'Acme Grounds LLC', uei: 'ABCDEFGHJKLM', primary_naics: ['561730'] },
      past_performance: [{ id: 'p1', contract_title: 'Parks', agency: 'City of Dayton', role: 'prime', period_start: '2024-01-01', contract_value: '50000', reference_name: 'J. Doe' }],
      capabilities: [{}], team: [{}],
    });
    const r = await getCompanyProfile({ userEmail: 'x@x.com' });
    expect(r.company).toMatchObject({ name: 'Acme Grounds LLC', uei: 'ABCDEFGHJKLM', naics_codes: ['561730'] });
    expect(r.past_performance[0]).toMatchObject({ title: 'Parks', customer: 'City of Dayton', value: 50000, has_reference: true, period: '2024-01-01 to present' });
    expect(r.missing).toEqual([]);
  });

  // Codex P2 on #2472: Vault onboarding TEMPLATE rows are not past performance.
  const TEMPLATE = {
    id: 't1', contract_title: '[Contract Title]', agency: '[Agency]', role: 'prime',
    scope_description: '[Describe the scope of work you performed]\n\n📝 Replace this with a real project you delivered.',
    source: 'ai_coach_sample',
  };

  it('template-only vault: count 0, missing-performance warning and guidance shown (red before the fix)', async () => {
    loadVaultContext.mockResolvedValue({ has_any: true, identity: { legal_name: 'Acme', uei: 'ABCDEFGHJKLM' }, past_performance: [TEMPLATE, { ...TEMPLATE, id: 't2' }], capabilities: [{}], team: [{}] });
    const r = await getCompanyProfile({ userEmail: 'x@x.com' });
    expect(r.counts.past_performance).toBe(0);
    expect(r.past_performance).toEqual([]);
    expect(r.missing).toContain('past performance');
    expect(r.past_performance_guidance?.length).toBeGreaterThan(0);
  });

  it('mixed vault: only the real project is listed and counted', async () => {
    loadVaultContext.mockResolvedValue({
      has_any: true, identity: { legal_name: 'Acme', uei: 'ABCDEFGHJKLM' },
      past_performance: [TEMPLATE, { id: 'p1', contract_title: 'Parks maintenance', agency: 'City of Dayton', role: 'prime', scope_description: 'Mowed and maintained 40 acres weekly.' }],
      capabilities: [{}], team: [{}],
    });
    const r = await getCompanyProfile({ userEmail: 'x@x.com' });
    expect(r.counts.past_performance).toBe(1);
    expect(r.past_performance.map((p) => p.id)).toEqual(['p1']);
    expect(r.missing).not.toContain('past performance');
    expect(r.past_performance_guidance).toBeUndefined();
  });
});

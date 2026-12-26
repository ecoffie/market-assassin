/**
 * lookup_sam_entity certification truth — what the ASSISTANT actually receives.
 *
 * Real SAM v3 responses (2026-11-09, POCs removed) go through the REAL transformEntity; only
 * the database read is mocked (the tool makes no live SAM call). Every result is checked
 * through both serializers that ship it:
 *   Claude  — src/app/mcp/[transport]/route.ts: JSON.stringify(result) + structuredContent
 *   ChatGPT — src/app/chatgpt/mcp/route.ts: projectChatgptResult(tool, result)
 * so no layer can re-create `has8a:false` from an unknown.
 *
 * Production before this fix, AMS TH2ZULPHFJS8 (prod MCP call, 2026-11-09):
 *   "has8a":false, "hasHUBZone":false, "sbaBusinessTypes":[], source sam_live, degraded false
 * while SBA's Small Business Search shows 8(a), HUBZone, WOSB and EDWOSB active.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import th2z from '@/lib/sam/__fixtures__/sam-cert-TH2ZULPHFJS8.json';
import ghfy from '@/lib/sam/__fixtures__/sam-cert-GHFYLESVE2V5.json';
import jordon from '@/lib/sam/__fixtures__/sam-cert-N4BAZDMM7DV7.json';

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => ({}) }) }));

/** The stored company row, as the one reader returns it. */
const mockByUei = vi.fn();
vi.mock('@/lib/sam/entity-local-fallback', async (orig) => ({
  ...(await orig<object>()),
  lookupLocalEntityByUEI: async (u: string) => ({ status: 'found', hit: { entity: await mockByUei(u), asOf: '2026-11-01T00:00:00Z' } }),
}));

const { transformEntity } = await import('@/lib/sam/entity-api');
const { lookupSamEntity } = await import('./sam-entity');
const { projectChatgptResult } = await import('@/lib/mcp/chatgpt-profile');

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-09T12:00:00Z')); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { mockByUei.mockReset(); });

const live = (fx: { entity: unknown }) => transformEntity(fx.entity as Record<string, unknown>);

/** Both shipped serializations, as the hosts parse them. */
function shipped(result: unknown) {
  const claude = JSON.parse(JSON.stringify(result, null, 2));
  const chatgpt = projectChatgptResult('lookup_sam_entity', result as Record<string, unknown>);
  return { claude, chatgpt, text: JSON.stringify(result) };
}

describe('AMS TH2ZULPHFJS8 — four blank SAM entries', () => {
  it('⚠️ THE REGRESSION: neither host receives has8a:false or hasHUBZone:false', async () => {
    mockByUei.mockResolvedValue(live(th2z));
    const r = await lookupSamEntity({ uei: 'TH2ZULPHFJS8' });
    const { claude, chatgpt, text } = shipped(r);
    expect(text).not.toMatch(/"has(8a|HUBZone)":false/);
    for (const out of [claude, chatgpt]) {
      expect(out.entity.has8a).toBeUndefined();
      expect(out.entity.hasHUBZone).toBeUndefined();
      expect(out.certification_status.map((c: { status: string }) => c.status))
        .toEqual(['not_established', 'not_established', 'not_established', 'not_established']);
      expect(out.certification_note).toMatch(/UNKNOWN, not "not certified"/);
      expect(out.certification_note).toMatch(/8\(a\), HUBZone, WOSB, EDWOSB/);
    }
  });

  it('cert_provenance never lists 8(a)/HUBZone as held — and never as SBA-negative', async () => {
    mockByUei.mockResolvedValue(live(th2z));
    const r = await lookupSamEntity({ uei: 'TH2ZULPHFJS8' });
    expect(r.cert_provenance).toEqual([
      { cert: 'WOSB', source: 'self', source_label: 'SAM self-identified', authoritative: false },
    ]);
  });
});

describe('AMS GHFYLESVE2V5 — complete SBA list with dates', () => {
  it('active programs carry SAM entry/exit dates; WOSB is SBA-sourced (A9), EDWOSB listed', async () => {
    mockByUei.mockResolvedValue(live(ghfy));
    const r = await lookupSamEntity({ uei: 'GHFYLESVE2V5' });
    const { claude, chatgpt } = shipped(r);
    for (const out of [claude, chatgpt]) {
      expect(out.entity).toMatchObject({ has8a: true, hasHUBZone: true, hasWOSB: true });
      expect(out.certification_status.find((c: { program: string }) => c.program === '8(a)'))
        .toMatchObject({ status: 'active', entry_date: '2022-06-03', exit_date: '2031-06-02' });
      expect(out.certification_note).toBeUndefined();
    }
    expect(r.cert_provenance?.map((p) => `${p.cert}:${p.source}`)).toEqual(['8(a):sba', 'HUBZone:sba', 'WOSB:sba', 'EDWOSB:sba']);
  });
});

describe('Jordon N4BAZDMM7DV7 — exit then re-entry', () => {
  it('HUBZone active from the 2024-04-05 re-entry, the 2024-03-18 exit kept as history', async () => {
    mockByUei.mockResolvedValue(live(jordon));
    const r = await lookupSamEntity({ uei: 'N4BAZDMM7DV7' });
    const { chatgpt } = shipped(r);
    expect(chatgpt.entity.hasHUBZone).toBe(true);
    expect(chatgpt.certification_status.find((c: { program: string }) => c.program === 'HUBZone'))
      .toMatchObject({ status: 'active', entry_date: '2024-04-05', exit_date: null, prior_exit_date: '2024-03-18' });
    expect(chatgpt.entity.has8a).toBe(false); // complete readable list without 8(a): SAM's negative
  });
});

describe('SAM\'s single all-null placeholder', () => {
  const placeholderFirm = () => transformEntity({
    entityRegistration: { ueiSAM: 'PLACEHOLDER01', legalBusinessName: 'PLACEHOLDER CO', registrationStatus: 'Active' },
    coreData: { businessTypes: { businessTypeList: [], sbaBusinessTypeList: [{ sbaBusinessTypeCode: null, sbaBusinessTypeDesc: null }] } },
  });

  it('a placeholder negative is labelled as SAM evidence, never as non-certification', async () => {
    mockByUei.mockResolvedValue(placeholderFirm());
    const r = await lookupSamEntity({ uei: 'PLACEHOLDER01' });
    for (const c of r.certification_status!) {
      expect(c.status).toBe('not_listed');
      expect(c.source_label).toMatch(/not an SBA determination of non-certification/);
    }
  });
});

describe('response contract stays usable for existing clients', () => {
  it('existing keys and shapes are unchanged; new keys are additive', async () => {
    mockByUei.mockResolvedValue(live(ghfy));
    const r = await lookupSamEntity({ uei: 'GHFYLESVE2V5' });
    expect(r.entity).toEqual(expect.objectContaining({
      ueiSAM: 'GHFYLESVE2V5', isActive: true,
      certifications: expect.objectContaining({ sbaBusinessTypes: expect.any(Array), certificationExpirations: expect.any(Array) }),
    }));
    expect(r._meta).toMatchObject({ grounded: true, degraded: false, source: 'local_registry', lookup_status: 'found' });
  });
});

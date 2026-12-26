/**
 * lookup_sam_entity reads Mindy's sam_entities mirror and never calls live SAM (Eric, 2026-12-26). In 30 days, 33
 * lookups called SAM for a company the mirror already held, and 106 more failed live with no mirror row.
 * Runs the real tool dispatcher, so the wiring is tested too.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { live, byName, byUei, newest } = vi.hoisted(() => ({
  live: vi.fn(async () => { throw new Error('SAM.gov 429'); }), byName: vi.fn(), byUei: vi.fn(), newest: vi.fn(),
}));
vi.mock('@/lib/sam/entity-api', async (orig) => ({ ...(await orig<object>()), searchEntities: live, getEntityByUEI: live }));
vi.mock('@/lib/sam/entity-local-fallback', async (orig) => ({
  ...(await orig<object>()),
  lookupLocalEntitiesByName: (...a: unknown[]) => byName(...a),
  lookupLocalEntityByUEI: (...a: unknown[]) => byUei(...a),
}));
vi.mock('@/lib/sam/registered-poc', async (orig) => ({ ...(await orig<object>()), lookupCachedEntityPocs: async () => ({ status: 'absent' }) }));
vi.mock('@/lib/supabase/server-clients', async (orig) => {
  const q = { select: () => q, not: () => q, order: () => q, limit: () => newest() };
  return { ...(await orig<object>()), getReadClient: () => ({ from: () => q }) };
});

import { classifyBillingOutcome, isBillable } from '@/lib/mcp/credit-integrity';
import { runMcpTool } from '@/lib/mcp/tool-registry';
import type { SamEntityResult } from './sam-entity';

const SYNCED = '2025-03-01T04:00:00Z';
const MIRROR_DATE = '2025-03-20T09:00:00Z';
const ent = (uei: string, legalBusinessName: string) => ({ ueiSAM: uei, cageCode: '', legalBusinessName, registrationStatus: 'Active', naicsList: [] });
const hit = (uei: string, name: string, asOf: string | null = SYNCED) => ({ entity: ent(uei, name), asOf });
const call = async (args: Record<string, unknown>) =>
  (await runMcpTool('lookup_sam_entity', args, { userEmail: 'caller@example.test' })).result as unknown as SamEntityResult;

beforeEach(() => {
  live.mockClear();
  byName.mockReset().mockResolvedValue({ status: 'absent' });
  byUei.mockReset().mockResolvedValue({ status: 'absent' });
  newest.mockReset().mockResolvedValue({ data: [{ synced_at: MIRROR_DATE }], error: null });
});

describe('PROOF: the two outcomes', () => {
  it('with a mirror row, no live function is called and the result is grounded', async () => {
    byUei.mockResolvedValue({ status: 'found', hit: hit('ACMEACMEACM1', 'ACME LLC') });
    const r = await call({ uei: 'ACMEACMEACM1' });
    expect(live).not.toHaveBeenCalled();
    expect(r.entity?.legalBusinessName).toBe('ACME LLC');
    expect(r._meta).toMatchObject({ grounded: true, degraded: false, source: 'local_registry', lookup_status: 'found', synced_at: SYNCED });
    expect(r._meta.source_note).toMatch(/^From Mindy's copy of SAM\.gov/);
  });

  it('with no mirror row, no live function is called and the result is not grounded', async () => {
    const r = await call({ uei: 'ZZZZZZZZZZZ1' });
    expect(live).not.toHaveBeenCalled();
    expect(r.entity).toBeNull();
    expect(r.matches).toEqual([]);
    expect(r._meta).toMatchObject({ grounded: false, degraded: false, source: 'local_registry', lookup_status: 'not_in_mirror', mirror_as_of: MIRROR_DATE });
    expect(r._meta.source_note).toContain('do not say it is unregistered');
  });
});

describe('names', () => {
  it('one matching row is returned, dated by its own synced_at', async () => {
    byName.mockResolvedValue({ status: 'found', hits: [hit('OTHER0000001', 'ACME WIDGETS INC', MIRROR_DATE), hit('ACMEACMEACM1', 'ACME LLC')] });
    const r = await call({ name: 'Acme' });
    expect(live).not.toHaveBeenCalled();
    expect(r.entity?.ueiSAM).toBe('ACMEACMEACM1');
    expect(r._meta).toMatchObject({ lookup_status: 'found', synced_at: SYNCED, as_of: SYNCED, match_count: 2 });
  });

  it('an ambiguous name stays ambiguous, also when the caller asks for one row', async () => {
    byName.mockImplementation(async (_n: string, cap: number) => ({
      status: 'found', hits: [hit('ACMEACMEACM1', 'ACME LLC', MIRROR_DATE), hit('ACMEACMEACM2', 'ACME INC')].slice(0, cap),
    }));
    for (const limit of [undefined, 1]) {
      const r = await call({ name: 'Acme', limit });
      expect(r.entity).toBeNull();
      expect(r._meta).toMatchObject({ lookup_status: 'ambiguous', match_count: 2, as_of: SYNCED });
      expect(r._meta.synced_at).toBeUndefined();
      expect(r.matches).toHaveLength(limit ?? 2);
    }
    expect(live).not.toHaveBeenCalled();
  });

  it('does not pick a company from a full page: a row it did not read could also match', async () => {
    byName.mockResolvedValue({ status: 'found', hits: Array.from({ length: 25 }, (_, i) => hit(`ACMEACMEAC${10 + i}`, i ? `ACME WIDGETS ${i}` : 'ACME LLC')) });
    const r = await call({ name: 'Acme' });
    expect(r.entity).toBeNull();
    expect(r._meta.lookup_status).toBe('ambiguous');
  });

  it('a date the row does not carry is unknown, not filled in', async () => {
    byName.mockResolvedValue({ status: 'found', hits: [hit('ACMEACMEACM1', 'ACME LLC', null), hit('ACMEACMEACM2', 'ACME INC')] });
    expect((await call({ name: 'Acme' }))._meta.as_of).toBeNull();
    byUei.mockResolvedValue({ status: 'found', hit: hit('ACMEACMEACM1', 'ACME LLC', null) });
    expect((await call({ uei: 'ACMEACMEACM1' }))._meta.synced_at).toBeNull();
  });
});

describe('what a miss may claim', () => {
  it('a miss is free; a found company still bills', async () => {
    expect(isBillable(classifyBillingOutcome(await call({ name: 'Nobody' })))).toBe(false);
    byUei.mockResolvedValue({ status: 'found', hit: hit('ACMEACMEACM1', 'ACME LLC') });
    expect(classifyBillingOutcome(await call({ uei: 'ACMEACMEACM1' }))).toBe('billable_success');
  });

  it('an unreadable mirror is a failed lookup, not a miss, and does not fall back to live', async () => {
    byUei.mockResolvedValue({ status: 'unavailable', detail: 'down' });
    const r = await call({ uei: 'ACMEACMEACM1' });
    expect(live).not.toHaveBeenCalled();
    expect(r._meta).toMatchObject({ grounded: false, degraded: true, lookup_status: 'lookup_failed' });
    expect(r._meta.source_note).toContain('not evidence that the company is unregistered');
    expect(isBillable(classifyBillingOutcome(r))).toBe(false);
  });

  it.each([
    ['a failed read', { data: null, error: { message: 'timeout' } }],
    ['an empty mirror', { data: [], error: null }],
  ])('the mirror date after %s is unknown', async (_l, res) => {
    newest.mockResolvedValue(res);
    expect((await call({ uei: 'ZZZZZZZZZZZ1' }))._meta.mirror_as_of).toBeNull();
  });

  it('PSC codes the mirror does not hold are absent, not an empty list', async () => {
    byUei.mockResolvedValue({ status: 'found', hit: hit('ACMEACMEACM1', 'ACME LLC') });
    expect((await call({ uei: 'ACMEACMEACM1' })).entity).not.toHaveProperty('pscList');
  });
});

it('the local stdio server uses the same mirror-only lookup', () => {
  const src = readFileSync(join(__dirname, '..', 'server.ts'), 'utf8');
  expect(src).toContain('lookupSamEntity({ uei, name, state, limit }, { mirrorOnly: true })');
});

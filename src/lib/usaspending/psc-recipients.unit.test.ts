import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/mcp/external-cache', () => ({
  withCache: vi.fn(async (_api: string, key: Record<string, unknown>, _ttl: number, fn: () => Promise<unknown>) => ({ value: await fn(), key })),
}));

import { withCache } from '@/lib/mcp/external-cache';
import { recipientUei, topRecipientsByPsc } from './psc-recipients';

// Real response shape from spending_by_category/recipient (PSC 1385, read 2026-11-29).
const LIVE = {
  results: [
    { amount: 87867521.0, recipient_id: '77b600af-8a01-de99-cfcc-06558d83a984-C', name: 'KBR SERVICES, LLC', code: '133469119', uei: 'YSQMHRS4HSC5' },
    { amount: 58000310.99, recipient_id: 'f95baf44-eebc-e0a1-9b9d-ded91f83273a-C', name: 'PARSONS GOVERNMENT SERVICES INC', code: '099981537', uei: 'QJD7W4CUEN63' },
    { amount: 1000, recipient_id: 'aaaa-C', name: 'NO UEI LLC', code: null, uei: null },
  ],
};

afterEach(() => vi.unstubAllGlobals());

describe('topRecipientsByPsc — recipient_uei is the real UEI, never USASpending\'s recipient hash', () => {
  it('maps uei, not recipient_id; a missing UEI is empty, not a hash', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => LIVE })));
    const rows = await topRecipientsByPsc(['1385'], 10);
    expect(rows.map((r) => r.recipient_uei)).toEqual(['YSQMHRS4HSC5', 'QJD7W4CUEN63', '']);
    for (const r of rows) expect(r.recipient_uei).not.toMatch(/-[CPR]$|-/);
  });
  it('uses a new cache key version so rows cached with hashes are not served', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => LIVE })));
    await topRecipientsByPsc(['1386', '1385'], 5);
    expect((withCache as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![1]).toEqual({ psc: ['1385', '1386'], limit: 5, v: 2 });
  });
  it('recipientUei validates the 12-character shape', () => {
    expect(recipientUei({ uei: ' ysqmhrs4hsc5 ' })).toBe('YSQMHRS4HSC5');
    expect(recipientUei({ uei: '77b600af-8a01-de99-cfcc-06558d83a984-C' })).toBe('');
    expect(recipientUei({ uei: null })).toBe('');
  });
});

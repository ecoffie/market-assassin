import { beforeEach, describe, expect, it, vi } from 'vitest';

const q = vi.hoisted(() => ({ answers: [] as Array<{ data: unknown; error: { message: string } | null }> }));
vi.mock('@supabase/supabase-js', () => {
  const chain = (): unknown => new Proxy({}, {
    get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => void) => ok(q.answers.shift()) : () => chain()),
  });
  return { createClient: () => ({ from: () => chain() }) };
});

import { getLatestSnapshot } from './snapshots';

beforeEach(() => {
  q.answers = [];
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test');
});

describe('getLatestSnapshot', () => {
  it('returns the newest saved ranking with its date', async () => {
    const rows = [{ recipient_uei: 'U1', recipient_name: 'ACME', total_amount: 5 }];
    q.answers = [{ data: [{ snapshot_date: '2026-12-21' }], error: null }, { data: rows, error: null }];
    expect(await getLatestSnapshot('x')).toEqual({ date: '2026-12-21', rows });
  });
  it('never saved: null', async () => {
    q.answers = [{ data: [], error: null }];
    expect(await getLatestSnapshot('x')).toBeNull();
  });
  it('a failed read throws and is never "no ranking"', async () => {
    q.answers = [{ data: null, error: { message: 'timeout' } }];
    await expect(getLatestSnapshot('x')).rejects.toThrow('timeout');
    q.answers = [{ data: [{ snapshot_date: '2026-12-21' }], error: null }, { data: null, error: { message: 'timeout' } }];
    await expect(getLatestSnapshot('x')).rejects.toThrow('timeout');
  });
});

import { describe, it, expect, vi, beforeAll } from 'vitest';

// A read with NO error but NO data (null) must be UNKNOWN, never "no items in the queue".
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const q: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'eq', 'in', 'order', 'limit']) q[m] = () => q;
    q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(res);
    return q;
  },
}));
beforeAll(() => { process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; });

describe('Briefing Dead Letter Queue: null data is unknown, not zero', () => {
  it('data:null with no error reports UNKNOWN', async () => {
    const { tests, statusLabel } = await import('./route');
    const r = await tests.find((t) => t.name === 'Briefing Dead Letter Queue')!.fn();
    expect(r.unknown).toBe(true);
    expect(statusLabel(r)).toBe('? Unknown');
    expect(r.message).not.toMatch(/No items/);
  });
});

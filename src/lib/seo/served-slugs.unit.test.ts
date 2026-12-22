import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ mget: vi.fn(), sadd: vi.fn() }));
vi.mock('@vercel/kv', () => ({ kv: { mget: m.mget, sadd: m.sadd, zincrby: vi.fn() } }));

import { getServeableProfiles, slugsWithCoreSections } from './served-slugs';

beforeEach(() => {
  m.mget.mockReset();
  m.sadd.mockReset();
});

describe('slugsWithCoreSections', () => {
  const p = (rollupUei: string | null) => ({ lastActionDate: null, rollupUei });

  it('a record with no UEI cannot be proven renderable: not ready, and not queued (the warm keys by UEI)', async () => {
    m.mget.mockResolvedValueOnce([[{ last_action_date: 5 }]]);
    const { profiles } = await getServeableProfiles(['no-uei']);
    expect(profiles.get('no-uei')).toEqual(p(null));
    expect(await slugsWithCoreSections(profiles)).toEqual(new Set());
    expect(m.sadd).not.toHaveBeenCalled();
  });

  it('queues cold slugs with a UEI, never more than 10 KV writes at once', async () => {
    m.mget.mockResolvedValue([null]);
    let inFlight = 0;
    let peak = 0;
    m.sadd.mockImplementation(async () => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 0));
      inFlight--;
    });
    const many = new Map<string, ReturnType<typeof p>>(Array.from({ length: 35 }, (_, i) => [`s${i}`, p(`U${i}`)] as const));
    many.set('no-uei', p(null));
    expect(await slugsWithCoreSections(many)).toEqual(new Set());
    expect(m.sadd).toHaveBeenCalledTimes(35);
    expect(m.sadd.mock.calls.map((c) => c[1])).not.toContain('no-uei');
    expect(peak).toBe(10);
  });

  it('reads recent awards only for companies without cached yearly totals', async () => {
    m.mget.mockImplementation(async (...keys: string[]) => keys.map((k) => (k.includes(':A:yearly') ? [{}] : null)));
    expect(await slugsWithCoreSections(new Map([['a', p('A')], ['b', p('B')]]))).toEqual(new Set(['a']));
    expect(m.mget).toHaveBeenLastCalledWith(expect.stringContaining(':B:recent-awards:25:'));
  });

  it('an unreadable KV is null (unknown), and queues nothing', async () => {
    m.mget.mockRejectedValue(new Error('KV down'));
    expect(await slugsWithCoreSections(new Map([['a', p('A')]]))).toBeNull();
    expect(m.sadd).not.toHaveBeenCalled();
  });
});

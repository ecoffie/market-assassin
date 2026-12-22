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

  it('a record with no UEI cannot be proven renderable: not ready, queued', async () => {
    m.mget.mockResolvedValueOnce([[{ last_action_date: 5 }]]);
    const { profiles } = await getServeableProfiles(['no-uei']);
    expect(profiles.get('no-uei')).toEqual(p(null));
    expect(await slugsWithCoreSections(profiles)).toEqual(new Set());
    expect(m.sadd.mock.calls.map((c) => c[1])).toEqual(['no-uei']);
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

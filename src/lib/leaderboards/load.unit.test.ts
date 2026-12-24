import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ cached: vi.fn(), saved: vi.fn() }));
vi.mock('@/lib/bigquery/listicle-fetch', () => ({ fetchTopForListicle: m.cached }));
vi.mock('./snapshots', () => ({ getLatestSnapshot: m.saved }));

import { loadRanking } from './load';
import { LISTICLES } from '@/data/top-listicles';

const list = LISTICLES[0];
beforeEach(() => { m.cached.mockReset(); m.saved.mockReset(); });

describe('loadRanking', () => {
  it('uses the cached ranking and never reads the saved one', async () => {
    m.cached.mockResolvedValue([{ recipient_uei: 'U1' }]);
    expect(await loadRanking(list, 50)).toEqual({ rows: [{ recipient_uei: 'U1' }], savedOn: null });
    expect(m.saved).not.toHaveBeenCalled();
  });
  it('cold cache: the saved ranking, with its date and no invented award count', async () => {
    m.cached.mockResolvedValue([]);
    m.saved.mockResolvedValue({ date: '2026-12-21', rows: [{ recipient_uei: 'U1', recipient_name: 'ACME', total_amount: 5 }] });
    const r = await loadRanking(list, 50);
    expect(r.savedOn).toBe('2026-12-21');
    expect(r.rows[0].award_count).toBeNull();
  });
  it('nothing saved, or the saved read fails: a retryable 5xx', async () => {
    m.cached.mockResolvedValue([]);
    m.saved.mockResolvedValue(null);
    await expect(loadRanking(list, 50)).rejects.toThrow(/SEO_TEMPORARILY_UNAVAILABLE/);
    m.saved.mockRejectedValue(new Error('db down'));
    await expect(loadRanking(list, 50)).rejects.toThrow(/SEO_TEMPORARILY_UNAVAILABLE/);
  });
});

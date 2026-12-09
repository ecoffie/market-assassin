/**
 * The /offices hub loader: a slow or failing drain degrades to the existing { ok:false } fallback,
 * and a failure is never written to the 6-hour data cache.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ entries: vi.fn(), cacheCalls: 0, stored: [] as unknown[] }));

vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), cache: <T,>(fn: T) => fn }));
// Models unstable_cache: store a resolved value, never a thrown error.
vi.mock('next/cache', () => ({
  unstable_cache: <T extends () => Promise<unknown>>(fn: T) => {
    let hit: { v: unknown } | null = null;
    return async () => {
      if (hit) return hit.v;
      const v = await fn();
      hit = { v };
      m.stored.push(v);
      return v;
    };
  },
}));
vi.mock('@/lib/seo/offices', () => ({
  OFFICE_HUB_DEADLINE_MS: 45_000,
  getOfficeHubEntries: m.entries,
}));

let loadOfficeHub: typeof import('./offices-hub-load').loadOfficeHub;

const office = { dodaac: 'W912PL', name: 'LA District', agency: 'Department of Defense', subAgency: null, activeNotices: 4, lastModified: null };

beforeEach(async () => {
  vi.resetModules();
  ({ loadOfficeHub } = await import('./offices-hub-load'));
  m.entries.mockReset();
  m.stored = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('loadOfficeHub', () => {
  it('returns the fallback when the drain times out, and passes the overall deadline', async () => {
    m.entries.mockRejectedValue(new Error('office sitemap: notices page 3: This operation was aborted'));
    expect(await loadOfficeHub()).toEqual({ ok: false });
    expect(m.entries).toHaveBeenCalledWith({ deadlineMs: 45_000 });
  });

  it('does not cache the unavailable state: the next request retries and recovers', async () => {
    m.entries.mockRejectedValueOnce(new Error('aborted')).mockResolvedValueOnce([office]);
    expect(await loadOfficeHub()).toEqual({ ok: false });
    expect(m.stored).toEqual([]);
    expect(await loadOfficeHub()).toEqual({ ok: true, offices: [office] });
    expect(m.entries).toHaveBeenCalledTimes(2);
  });

  it('serves a successful read from cache without draining again', async () => {
    m.entries.mockResolvedValue([office]);
    await loadOfficeHub();
    await loadOfficeHub();
    expect(m.entries).toHaveBeenCalledTimes(1);
  });
});

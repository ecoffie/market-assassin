import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ mget: vi.fn(), sadd: vi.fn() }));
vi.mock('@vercel/kv', () => ({ kv: { mget: m.mget, sadd: m.sadd, zincrby: vi.fn() } }));

import { resolveHubTargets } from './hub-links';

beforeEach(() => {
  m.mget.mockReset();
  m.sadd.mockReset();
});

describe('contractor hub links need a page that renders, not just an identity record', () => {
  // 2026-12-22: 15 companies linked from /contractors answered 500 "sections cold, budget exhausted".
  // Identity was cached, both core award sections were not, and the hub only checked identity.
  it('drops a company whose award sections are cold (its page would 5xx) and queues it for warming', async () => {
    m.mget.mockImplementation(async (...keys: string[]) =>
      keys.map((k) => {
        const id = k.match(/rollup:by-slug:(yearly-only|recent-only|cached-empty|cold-co|cold-parent):/)?.[1];
        if (id) return [{ rollup_uei: `UEI-${id}` }];
        if (k.includes('UEI-yearly-only:yearly-totals:')) return [{ fiscal_year: 2026 }];
        if (k.includes('UEI-recent-only:recent-awards:25:')) return [{ award_id: 'A' }];
        if (k.includes('UEI-cached-empty:yearly-totals:')) return []; // a cached "none" is an answer
        if (k.includes('canonical-of:old-name:')) return [{ canonical_slug: 'cold-parent' }];
        // A cold company is never swapped for another company's page.
        if (k.includes('canonical-of:cold-co:')) return [{ canonical_slug: 'yearly-only' }];
        return null;
      }),
    );
    const t = await resolveHubTargets(['yearly-only', 'recent-only', 'cached-empty', 'cold-co', 'old-name']);
    expect([...t!.keys()]).toEqual(['yearly-only', 'recent-only', 'cached-empty']);
    expect(m.sadd.mock.calls.map((c) => c[1])).toEqual(['cold-co', 'cold-parent']);
  });
  it('returns null when only the section read fails: unknown is not cold', async () => {
    m.mget.mockImplementation(async (...keys: string[]) => {
      if (keys[0].includes(':yearly-totals:')) throw new Error('KV down');
      return keys.map(() => [{ rollup_uei: 'U' }]);
    });
    expect(await resolveHubTargets(['live-co'])).toBeNull();
    expect(m.sadd).not.toHaveBeenCalled();
  });
  it('returns null when the section read fails for an alias target', async () => {
    m.mget.mockImplementation(async (...keys: string[]) => {
      if (keys[0].includes(':yearly-totals:')) throw new Error('KV down');
      return keys.map((k) => {
        if (k.includes('canonical-of:old-name:')) return [{ canonical_slug: 'parent-co' }];
        return k.includes('by-slug:parent-co:') ? [{ rollup_uei: 'P' }] : null;
      });
    });
    expect(await resolveHubTargets(['old-name'])).toBeNull();
  });
});

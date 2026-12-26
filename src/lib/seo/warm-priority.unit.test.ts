/** Prioritized contractor warming (2026-11-13): scoring + the bounded, checkpointed hourly drain. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';

const m = vi.hoisted(() => ({
  z: new Map<string, number>(), set: new Set<string>(), kv: new Map<string, unknown>(),
  profiles: new Map<string, { total_obligated: number; award_count: number }>(),
  failOn: new Set<string>(), warmed: [] as string[],
  // contracts p1: [uei, liveBq] per call; state per uei for the cache/serving-table read (default 'ok')
  // alias slug -> canonical slug; canonicals whose profile is cached as "no such company" until a forced re-read
  alias: new Map<string, string>(), staleEmpty: new Set<string>(),
  p1: [] as Array<[string, boolean]>, p1Cached: new Map<string, string>(), p1Live: new Map<string, string>(),
}));
vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (k: string) => m.kv.get(k) ?? null),
    set: vi.fn(async (k: string, v: unknown) => { m.kv.set(k, v); return 'OK'; }),
    incrby: vi.fn(async (k: string, n: number) => { const v = (Number(m.kv.get(k)) || 0) + n; m.kv.set(k, v); return v; }),
    expire: vi.fn(async () => 1),
    zpopmax: vi.fn(async (_k: string, n: number) => {
      const top = [...m.z.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
      top.forEach(([s]) => m.z.delete(s));
      return top.flatMap(([s, sc]) => [s, sc]);
    }),
    zadd: vi.fn(async (_k: string, ...items: Array<{ score: number; member: string }>) => { items.forEach((i) => m.z.set(i.member, i.score)); return items.length; }),
    zcard: vi.fn(async () => m.z.size),
    srem: vi.fn(async (_k: string, s: string) => m.set.delete(s)),
    spop: vi.fn(async () => []),
    sadd: vi.fn(async (_k: string, s: string) => m.set.add(s)),
    scard: vi.fn(async () => m.set.size),
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/bigquery/recipients', () => ({
  getTopRecipientsForSitemap: vi.fn(async () => [{ recipient_name: 'X', total_obligated: 1e9, award_count: 9 }]),
  getRollupOrSingleBySlug: vi.fn(async (slug: string) => {
    const p = m.profiles.get(slug);
    return p ? { ...p, child_ueis: [slug], rollup_uei: slug } : null;
  }),
  getRollupBySlug: vi.fn(async (slug: string, _live?: boolean, refresh?: boolean) => {
    if (m.staleEmpty.has(slug) && !refresh) return null;
    const p = m.profiles.get(slug);
    return p ? { ...p, child_ueis: [slug], rollup_uei: slug } : null;
  }),
  resolveCanonicalSlug: vi.fn(async (slug: string) => m.alias.get(slug) ?? null),
  getYearlyTotalsForRecipient: vi.fn(async () => []),
  getYearlyByAgencyForRecipient: vi.fn(async () => []),
  getTopAgenciesForRecipient: vi.fn(async () => []),
  getTopNaicsForRecipient: vi.fn(async () => []),
  getRecentAwardsForRecipient: vi.fn(async (_u: string[], uei: string) => { m.warmed.push(uei); return []; }),
  getExecutivesForRecipient: vi.fn(async () => []),
  getPaginatedAwardsForRecipient: vi.fn(async (_u: string[], uei: string, _p: number, _s: number, live?: boolean) => {
    m.p1.push([uei, Boolean(live)]);
    const state = live ? (m.p1Live.get(uei) ?? 'ok') : (m.p1Cached.get(uei) ?? 'ok');
    return { rows: [], total: 0, available: state === 'ok', state };
  }),
  recipientSlug: (n: string) => n.toLowerCase(),
  seoCacheKeys: {
    recentAwards: (uei: string) => `recent:${uei}`,
    rollupBySlug: (slug: string) => `rollup:${slug}`,
    canonicalOf: (slug: string) => `canonical:${slug}`,
  },
}));
vi.mock('@/lib/bigquery/cache', () => ({
  bqResultState: (key: string) => (m.failOn.has(key.replace('recent:', '')) ? 'failed' : 'empty'),
}));

import { warmScore, WARM_PRIORITY_KEY, warmDailyKey, WARM_PRIORITY_DAILY_CAP } from './warm-priority';
import { GET } from '@/app/api/cron/warm-contractor-pages/route';

const req = (headers: Record<string, string> = { authorization: 'Bearer s3cret' }) =>
  new NextRequest('https://getmindy.ai/api/cron/warm-contractor-pages', { headers });

beforeEach(() => {
  vi.mocked(revalidatePath).mockClear();
  process.env.CRON_SECRET = 's3cret';
  m.z.clear(); m.set.clear(); m.kv.clear(); m.profiles.clear(); m.failOn.clear(); m.warmed = [];
  m.alias.clear(); m.staleEmpty.clear(); m.p1 = []; m.p1Cached.clear(); m.p1Live.clear();
  m.kv.set('cron:warm-contractor-pages:cursor', 0);
});

describe('warmScore', () => {
  it('orders search history above value above request count, and excludes thin contractors', () => {
    const clicked = warmScore({ gscClicks: 1, gscImpressions: 5, totalObligated: 50_000, awardCount: 3 })!;
    const impressed = warmScore({ gscImpressions: 12, totalObligated: 50_000, awardCount: 3 })!;
    const big = warmScore({ totalObligated: 5e8, awardCount: 40 })!;
    const small = warmScore({ totalObligated: 60_000, awardCount: 3, requests: 5 })!;
    expect(clicked).toBeGreaterThan(impressed);
    expect(impressed).toBeGreaterThan(big);
    expect(big).toBeGreaterThan(small);
    expect(warmScore({ totalObligated: 10_000, awardCount: 1, gscClicks: 3 })).toBeNull();
  });
});

describe('hourly priority drain', () => {
  it('rejects the spoofable x-vercel-cron header', async () => {
    expect((await GET(req({ 'x-vercel-cron': '1' }))).status).toBe(401);
  });

  it('warms highest score first, skips thin sections, and checkpoints by removal', async () => {
    m.profiles.set('hi', { total_obligated: 5e8, award_count: 30 });
    m.profiles.set('lo', { total_obligated: 2e6, award_count: 5 });
    m.profiles.set('thin', { total_obligated: 9_000, award_count: 1 });
    m.z.set('lo', 600); m.z.set('hi', 1_010_000); m.z.set('thin', 700);
    m.set.add('hi'); m.set.add('lo'); m.set.add('thin');
    const body = await (await GET(req())).json();
    expect(m.warmed.slice(0, 2)).toEqual(['hi', 'lo']); // priority order; thin never section-warmed
    expect(body.priority).toMatchObject({ drained: 3, warmed: 2, thin: 1, stoppedBy: null, depthAfter: 0 });
    expect(m.set.size).toBe(0);
    expect(m.kv.get(warmDailyKey())).toBe(2);
  });

  it('stops at the first BigQuery failure and puts the rest back at their scores', async () => {
    for (const [s, sc] of [['a', 900], ['b', 800], ['c', 700]] as const) { m.profiles.set(s, { total_obligated: 5e6, award_count: 9 }); m.z.set(s, sc); }
    m.failOn.add('b');
    const body = await (await GET(req())).json();
    expect(body.priority.stoppedBy).toMatch(/BigQuery failure at b/);
    expect([...m.z.entries()].sort()).toEqual([['b', 800], ['c', 700]]);
  });

  it('respects the daily cap', async () => {
    m.kv.set(warmDailyKey(), WARM_PRIORITY_DAILY_CAP);
    m.z.set('a', 900); m.profiles.set('a', { total_obligated: 5e6, award_count: 9 });
    const body = await (await GET(req())).json();
    expect(body.priority.stoppedBy).toBe('daily cap reached');
    expect(m.z.get('a')).toBe(900);
  });
});

it('the priority key is namespaced apart from the legacy set', () => {
  expect(WARM_PRIORITY_KEY).not.toBe('seo:warm:queue:contractor-slugs');
});


describe('warm also makes contracts page 1 servable (2026-11-24: contracts-page 500s)', () => {
  const queue = (slug: string) => { m.profiles.set(slug, { total_obligated: 5e8, award_count: 40 }); m.z.set(slug, 100); };

  it('a slug whose page 1 is already cached / in the serving table spends NO live read', async () => {
    queue('cohort-co');
    await GET(req());
    expect(m.p1).toEqual([['cohort-co', false]]);
  });

  it('a slug with no servable page 1 gets ONE live read of page 1 (same award rows, page size 50)', async () => {
    queue('outside-co');
    m.p1Cached.set('outside-co', 'unavailable');
    await GET(req());
    expect(m.p1).toEqual([['outside-co', false], ['outside-co', true]]);
  });

  it('a BigQuery failure on the live page-1 read reports the warm as failed (the drain stops, as for profile sections)', async () => {
    queue('quota-co');
    m.p1Cached.set('quota-co', 'unavailable');
    m.p1Live.set('quota-co', 'failed');
    const body = await (await GET(req())).json();
    expect(JSON.stringify(body)).toMatch(/fail/i);
  });
});

describe('warm of an alias slug warms the page it redirects to (2026-12-23: government-acquisitions-inc 500s)', () => {
  it('re-reads a parent cached as "no such company", warms its sections and refreshes both pages', async () => {
    m.alias.set('child-co', 'parent-co');
    m.staleEmpty.add('parent-co');
    m.profiles.set('parent-co', { total_obligated: 5e8, award_count: 40 });
    m.z.set('child-co', 1);
    const body = await (await GET(req())).json();
    expect(body.priority).toMatchObject({ drained: 1, warmed: 1, skipped: 0 });
    expect(m.warmed).toEqual(['parent-co']);
    const paths = vi.mocked(revalidatePath).mock.calls.map(([p]) => p);
    expect(paths).toEqual(expect.arrayContaining(['/contractors/child-co', '/contractors/child-co/contracts', '/contractors/parent-co']));
  });

  it.each([
    ['the parent re-read', 'rollup:parent-co', true],
    ['the alias lookup', 'canonical:child-co', false],
  ])('keeps the slug queued and stops the drain when BigQuery fails on %s', async (_what, failedKey, aliasKnown) => {
    if (aliasKnown) m.alias.set('child-co', 'parent-co');
    m.failOn.add(failedKey);
    m.z.set('child-co', 5); m.z.set('next-co', 4);
    const body = await (await GET(req())).json();
    expect(body.priority.stoppedBy).toMatch(/BigQuery failure at child-co/);
    expect([...m.z.entries()].sort()).toEqual([['child-co', 5], ['next-co', 4]]);
  });

  it('a slug that is neither a company nor an alias is still skipped', async () => {
    m.z.set('junk', 1);
    const body = await (await GET(req())).json();
    expect(body.priority).toMatchObject({ drained: 1, warmed: 0, skipped: 1 });
    expect(m.warmed).toEqual([]);
  });
});

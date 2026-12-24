/**
 * A cold cache on a listed page: the page throws a retryable 5xx or shows a saved copy. It never renders
 * an empty table, a zero or a 404, and never starts a BigQuery job (2026-12-24).
 */
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ bq: vi.fn(), snapshot: vi.fn(), hubLinks: vi.fn(), offices: vi.fn(), feed: vi.fn(), weird: vi.fn(), expiring: vi.fn() }));

vi.mock('@vercel/kv', () => ({ kv: { get: async () => null, mget: async (...k: string[]) => k.map(() => null), set: async () => null, incr: async () => 1, expire: async () => 1, eval: async () => 0 } }));
vi.mock('@/lib/bigquery/client', async (orig) => ({ ...(await orig<typeof import('@/lib/bigquery/client')>()), bqQuery: m.bq, getBigQueryClient: () => { throw new Error('BigQuery must not be called'); } }));
vi.mock('next/cache', () => ({ unstable_cache: <T,>(fn: T) => fn, revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NOT_FOUND'); }, permanentRedirect: (u: string) => { throw new Error(`REDIRECT ${u}`); }, useRouter: () => ({}), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/leaderboards/snapshots', async (orig) => ({ ...(await orig<typeof import('@/lib/leaderboards/snapshots')>()), getLatestSnapshot: m.snapshot, getBaselineRankMap: async () => null }));
vi.mock('@/lib/seo/recompetes', async (orig) => ({ ...(await orig<typeof import('@/lib/seo/recompetes')>()), getRecompeteHubLinks: m.hubLinks }));
vi.mock('@/lib/seo/offices-hub-load', () => ({ loadOfficeHub: m.offices }));
vi.mock('@/lib/discover/recent-spending', () => ({ getRecentBigAwards: m.feed }));
vi.mock('@/lib/discover/weird-awards', async (orig) => ({ ...(await orig<typeof import('@/lib/discover/weird-awards')>()), getWeirdAwards: m.weird }));
vi.mock('@/lib/recompete/query', async (orig) => ({ ...(await orig<typeof import('@/lib/recompete/query')>()), queryExpiringContracts: m.expiring }));

const UNAVAILABLE = /SEO_TEMPORARILY_UNAVAILABLE/;
const top = async (slug = 'defense-contractors') => (await import('@/app/top/[slug]/page')).default({ params: Promise.resolve({ slug }) });

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.bq.mockRejectedValue(new Error('BigQuery must not be called'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('/top/<list> on a cold cache', () => {
  it('shows the last saved ranking, dated, with unstated award counts', async () => {
    m.snapshot.mockResolvedValue({ date: '2026-12-21', rows: [{ recipient_uei: 'U1', recipient_name: 'ACME INC', total_amount: 5e9 }] });
    const html = renderToStaticMarkup((await top()) as ReactElement);
    expect(html).toContain('/contractors/acme-inc');
    expect(html).toContain('2026-12-21');
    expect(html).toContain('Not stated');
    expect(m.bq).not.toHaveBeenCalled();
  });
  it('answers 5xx when no ranking was ever saved', async () => {
    m.snapshot.mockResolvedValue(null);
    await expect(top()).rejects.toThrow(UNAVAILABLE);
    expect(m.bq).not.toHaveBeenCalled();
  });
  it('answers 5xx when the saved ranking cannot be read', async () => {
    m.snapshot.mockRejectedValue(new Error('db down'));
    await expect(top('contractors-in-texas')).rejects.toThrow(UNAVAILABLE);
  });
});

describe('listed hubs with no data', () => {
  it('/recompetes: failed or empty read is a 5xx', async () => {
    const page = (await import('@/app/recompetes/page')).default;
    m.hubLinks.mockRejectedValue(new Error('db down'));
    await expect(page()).rejects.toThrow(UNAVAILABLE);
    m.hubLinks.mockResolvedValue([]);
    await expect(page()).rejects.toThrow(UNAVAILABLE);
  });
  it('/offices: failed or empty read is a 5xx', async () => {
    const page = (await import('@/app/offices/page')).default;
    m.offices.mockResolvedValue({ ok: false });
    await expect(page()).rejects.toThrow(UNAVAILABLE);
    m.offices.mockResolvedValue({ ok: true, offices: [] });
    await expect(page()).rejects.toThrow(UNAVAILABLE);
  });
  it('/spending: failed or empty feed is a 5xx', async () => {
    const page = (await import('@/app/spending/page')).default;
    m.feed.mockRejectedValue(new Error('db down'));
    await expect(page()).rejects.toThrow(UNAVAILABLE);
    m.feed.mockResolvedValue([]);
    await expect(page()).rejects.toThrow(UNAVAILABLE);
  });
  it('/discover: any empty or failed preview is a 5xx', async () => {
    const page = (await import('@/app/discover/page')).default;
    m.feed.mockResolvedValue([{ award_id: 'a' }]);
    m.weird.mockResolvedValue([]);
    m.expiring.mockResolvedValue({ contracts: [{ contract_id: 'c' }] });
    await expect(page()).rejects.toThrow(UNAVAILABLE);
    m.weird.mockRejectedValue(new Error('db down'));
    await expect(page()).rejects.toThrow(UNAVAILABLE);
  });
  it('/awards: a missing list is a 5xx', async () => {
    const page = (await import('@/app/awards/page')).default;
    await expect(page()).rejects.toThrow(UNAVAILABLE);
    expect(m.bq).not.toHaveBeenCalled();
  });
});

describe('listed contractor profile on a cold cache', () => {
  it('is never a 404 or an empty page', async () => {
    const page = (await import('@/app/contractors/[slug]/page')).default;
    await expect(page({ params: Promise.resolve({ slug: 'ernst-and-young-llp' }) })).rejects.toThrow(UNAVAILABLE);
  });
});

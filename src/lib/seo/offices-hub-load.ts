/**
 * Runtime loader for the /offices hub.
 *
 * The hub drains every active notice, which is too slow to run inside `next build` (60 s static
 * generation limit), so the page is dynamic and this loader keeps the result for 6 hours in the
 * data cache. `unstable_cache` never stores a thrown error: a failed or timed-out read becomes
 * `{ ok: false }` OUTSIDE the cached function, so the "temporarily unavailable" state is rebuilt on
 * the next request instead of being pinned for 6 hours.
 */
import { unstable_cache } from 'next/cache';
import { cache } from 'react';
import { getOfficeHubEntries, OFFICE_HUB_DEADLINE_MS, type OfficeHubEntry } from '@/lib/seo/offices';

export const OFFICE_HUB_REVALIDATE_SECONDS = 21_600;

export type HubLoad = { ok: true; offices: OfficeHubEntry[] } | { ok: false };

const cachedEntries = unstable_cache(
  () => getOfficeHubEntries({ deadlineMs: OFFICE_HUB_DEADLINE_MS }),
  ['offices-hub-entries-v1'],
  { revalidate: OFFICE_HUB_REVALIDATE_SECONDS, tags: ['offices-hub'] },
);

export const loadOfficeHub = cache(async (): Promise<HubLoad> => {
  try {
    return { ok: true, offices: await cachedEntries() };
  } catch (e) {
    console.error('[offices hub] read failed:', (e as Error).message);
    return { ok: false };
  }
});

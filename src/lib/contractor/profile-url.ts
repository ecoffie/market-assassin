/**
 * The public Mindy page for a contractor a tool has already resolved: https://getmindy.ai/contractors/<canonical_slug>.
 *
 * The slug is always the one the page itself uses (RollupProfile.canonical_slug). It is never made from what a user
 * typed. When only a UEI is known, the page's own resolver must return a record that holds that UEI: two companies can
 * share a name, and so a slug. Anything unknown is null and the caller leaves the link out.
 */
export const CONTRACTOR_PAGE_BASE = 'https://getmindy.ai/contractors/';

/** Sent with every link. The page and the tools read different snapshots, so their totals can differ. */
export const PROFILE_URL_NOTE =
  "profile_url is Mindy's public page for this contractor. Its totals come from a different snapshot than this result, so do not present the two dollar figures as the same number.";

export function contractorPageUrl(canonicalSlug: unknown): string | null {
  return typeof canonicalSlug === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(canonicalSlug) ? CONTRACTOR_PAGE_BASE + canonicalSlug : null;
}

/** The link fields for a result: both, or nothing. */
export function profileUrlFields(url: string | null): { profile_url?: string; profile_url_note?: string } {
  return url ? { profile_url: url, profile_url_note: PROFILE_URL_NOTE } : {};
}

/**
 * The page for a UEI. `recordName` is the award warehouse's own name for that UEI. Cached reads only: it never spends a
 * BigQuery lookup, so a page whose record is not cached gets no link.
 */
export async function contractorPageUrlForUei(uei: string, recordName: string | null | undefined): Promise<string | null> {
  if (!uei || !recordName) return null;
  try {
    const [{ recipientSlug, getRollupBySlug }, { resolveContractor }, { CACHE_ONLY_RESOLVE_DEPS }] = await Promise.all([
      import('@/lib/bigquery/recipients'), import('@/lib/seo/contractor-resolve'), import('@/lib/seo/contractor-link-by-name'),
    ]);
    const page = await resolveContractor(recipientSlug(recordName), CACHE_ONLY_RESOLVE_DEPS);
    const record = page.kind === 'found' ? page.recipient : page.kind === 'redirect' ? await getRollupBySlug(page.slug) : null;
    return record?.child_ueis?.includes(uei) ? contractorPageUrl(record.canonical_slug) : null;
  } catch (err) {
    console.warn('[contractor-page-url] left out:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Ambiguous candidates: a link only for one that already carries its page's slug. Never looked up, never guessed. */
export function withCandidatePageUrls<T extends { canonical_slug?: string }>(candidates: T[]): Array<T & { profile_url?: string }> {
  return candidates.map((c) => {
    const url = contractorPageUrl(c.canonical_slug);
    return url ? { ...c, profile_url: url } : c;
  });
}

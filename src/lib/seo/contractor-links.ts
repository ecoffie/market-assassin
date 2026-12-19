/**
 * Confirmed-dead contractor slugs for the /awards page (2026-12-14).
 *
 * /awards links every award row's recipient name to /contractors/<slug>.
 * Some slugs 404 because the contractor is confirmed absent from the
 * recipients table — the page asked BigQuery, got "no such contractor"
 * on every arm, and cached the empty result. A customer who clicks the
 * firm name gets a 404.
 *
 * This module returns the set of slugs CONFIRMED to have no contractor
 * profile, so /awards can render them as plain text instead of a dead
 * link. The check is KV-only (no BigQuery), mirroring the award-link
 * gate in award-links.ts.
 *
 * A slug is confirmed dead only when ALL three cache keys hold a cached
 * empty [] (the source said "no such contractor" on every arm):
 *   - rollup:by-slug:<slug>     (no rollup profile)
 *   - recipient:by-slug:<slug>  (no single-UEI recipient)
 *   - canonical-of:<slug>      (no alias to a parent)
 *
 * A cold key (null — never visited) is NOT dead: the page resolves on
 * demand via ISR. On a KV error the function returns an empty set
 * (fail OPEN: a dead link is less bad than hiding a valid contractor
 * that simply has not been crawled yet).
 */
import { kv } from '@vercel/kv';
import { DATA_VERSION } from '@/lib/bigquery/cache';

/** Mirrors the cacheKey in getRollupBySlug() (src/lib/bigquery/recipients.ts). */
function rollupKey(slug: string): string {
  return `bq:${DATA_VERSION}:rollup:by-slug:${slug}:v2-merged`;
}

/** Mirrors the cacheKey in getRecipientBySlug() (src/lib/bigquery/recipients.ts). */
function recipientKey(slug: string): string {
  return `bq:${DATA_VERSION}:recipient:by-slug:${slug}:v2`;
}

/** Mirrors the cacheKey in resolveCanonicalSlug() (src/lib/bigquery/recipients.ts). */
function canonicalKey(slug: string): string {
  return `bq:${DATA_VERSION}:rollup:canonical-of:${slug}:v3-merged`;
}

/** A cached [] means "the source answered: nothing here". null means "cold / never asked". */
function isCachedEmpty(v: unknown): boolean {
  return Array.isArray(v) && v.length === 0;
}

/**
 * Returns the set of slugs CONFIRMED to have no contractor profile.
 *
 * The /awards page links every recipient name. This tells it which
 * ones to render as plain text (confirmed 404) instead of a dead link.
 * Everything else — cached hits, cold caches, alias redirects —
 * stays linked.
 *
 * Cost: at most 3 KV `mget` calls (rollup → recipient → canonical),
 * each batched over all slugs. No BigQuery.
 */
export async function confirmedDeadContractorSlugs(slugs: string[]): Promise<Set<string>> {
  const unique = [...new Set(slugs.filter(Boolean))];
  const dead = new Set<string>();
  if (unique.length === 0) return dead;

  try {
    // 1. Rollup keys — the primary lookup path.
    const rollupVals = await kv.mget<unknown[]>(...unique.map(rollupKey));
    const needRecipient = unique.filter((_, i) => isCachedEmpty(rollupVals[i]));
    if (needRecipient.length === 0) return dead;

    // 2. Recipient keys — single-UEI fallback.
    const recipientVals = await kv.mget<unknown[]>(...needRecipient.map(recipientKey));
    const needCanonical = needRecipient.filter((_, i) => isCachedEmpty(recipientVals[i]));
    if (needCanonical.length === 0) return dead;

    // 3. Canonical-alias keys — redirect to a parent family.
    const canonicalVals = await kv.mget<unknown[]>(...needCanonical.map(canonicalKey));
    needCanonical.forEach((slug, i) => {
      if (isCachedEmpty(canonicalVals[i])) dead.add(slug);
    });
  } catch (err) {
    // Fail OPEN: link all on KV error. A dead link is non-critical;
    // hiding a valid contractor that has not been crawled yet is worse.
    console.warn(
      '[contractor-links] KV mget failed; linking all contractor names:',
      err instanceof Error ? err.message : err,
    );
  }

  return dead;
}

/**
 * /awards contractor links that land on a DIFFERENT company's page (2026-12-15).
 *
 * The /contractors/<slug> resolver maps a child registration's name-slug to the parent rollup
 * that contains it (resolveCanonicalSlug's child_match arm), and a rollup's rollup_name is
 * taken from ONE registration in the family — which can be a SIBLING company. So an award row
 * labelled "Accenture Federal Services LLC" links to a page titled "Novetta Solutions, LLC"
 * whose body never mentions Accenture, even though the award itself is on that page. Measured
 * live 2026-12-14: 2 of the 50 distinct contractor links on the /awards pages do this
 * (accenture-federal-services-llc -> novetta-solutions-llc, sureste-properties-inc ->
 * prime-metroline-holdings-inc).
 *
 * This module returns the slugs CONFIRMED to redirect to a contractor page named after a
 * different company, so /awards renders them as plain text: the label a customer sees never
 * navigates to a page that does not name that company. The confirmation is the same
 * canonical-redirect KV row the /contractors resolver cached when it answered the slug —
 * read-only, one batched mget, no BigQuery — mirroring the award gate in award-links.ts and
 * the dead-link gate in contractor-links.ts (open draft #3475).
 *
 * Legal-suffix variants of the same name (lockheed-martin-corporation ->
 * lockheed-martin-corp, both normalizing to "lockheed martin") are the SAME company and keep
 * their links. A cold key (null — the resolver never answered) or a KV error fails OPEN: the
 * link stays, matching today's behavior, because "unknown" is not "confirmed wrong company".
 */
import { kv } from '@vercel/kv';
import { DATA_VERSION } from '@/lib/bigquery/cache';
import { normalizeCompanyName, seoCacheKeys } from '@/lib/bigquery/recipients';

/** The row shape resolveCanonicalSlug caches under seoCacheKeys.canonicalOf(slug). */
interface CanonicalRow {
  requested_slug: string;
  canonical_slug: string;
}

/** A cached [] is the resolver's confirmed "no redirect"; null is a cold key. */
function firstCanonical(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const row = value[0] as Partial<CanonicalRow> | null;
  const canonical =
    row && typeof row.canonical_slug === 'string' && row.canonical_slug.trim() !== ''
      ? row.canonical_slug
      : null;
  return canonical;
}

/**
 * The subset of `slugs` CONFIRMED to 308 to a contractor page named after a DIFFERENT
 * company. /awards renders these as plain text instead of a link.
 *
 * Cost: one KV mget over the unique slugs. No BigQuery, no per-slug reads.
 */
export async function wrongCompanyContractorSlugs(
  slugs: Array<string | null | undefined>,
): Promise<Set<string>> {
  const unique = [...new Set(slugs.filter((s): s is string => !!s))];
  const out = new Set<string>();
  if (unique.length === 0) return out;

  try {
    const values = await kv.mget<unknown[]>(
      ...unique.map((slug) => `bq:${DATA_VERSION}:${seoCacheKeys.canonicalOf(slug)}`),
    );
    unique.forEach((slug, i) => {
      const canonical = firstCanonical(values[i]);
      // No cached redirect, or it resolves to this same slug: the landing page is named
      // after the linked company. Keep the link.
      if (!canonical || canonical === slug) return;
      // Legal-suffix variants of the same name are the same company. Keep the link.
      if (normalizeCompanyName(canonical) === normalizeCompanyName(slug)) return;
      // Confirmed: this link 308s to a page named after a different company.
      out.add(slug);
    });
  } catch (err) {
    // Fail OPEN: link on a KV error. An unverified link is today's behavior; unlinking
    // valid contractors because the cache is unreadable would be a silent regression.
    console.warn(
      '[contractor-wrong-company-links] KV mget failed; linking all contractor names:',
      err instanceof Error ? err.message : err,
    );
  }

  return out;
}

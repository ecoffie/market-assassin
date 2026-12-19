/**
 * A contractor link built from a company NAME must not land on a DIFFERENT company's page.
 * /recompetes record pages link the incumbent as `/contractors/<slug of its name>`; when that
 * slug names one subsidiary registration, the contractor route deliberately 308s to the parent
 * family's page (CONFIRMED ALIAS, contractor-resolve.ts) — and the family page is titled with
 * the parent's stored rollup_name, which can be a genuinely different company name. Measured
 * live 2026-12-16: /contractors/accenture-federal-services-llc (linked from the record page for
 * CONT_AWD_1333BJ26F00184004, labelled "Accenture Federal Services") 308s to the "Novetta
 * Solutions, LLC" page, whose only Accenture mention is a URL slug; /contractors/asrc-earthworks-llc
 * 308s to "Arctic Slope Regional Corporation", which never says ASRC Earthworks at all.
 *
 * The gate asks the route's OWN resolver — resolveContractor, never-live zero-budget (KV
 * cache reads only; a public record page must never trigger BigQuery) — and drops only when:
 *
 *   1. the route itself would REDIRECT the slug (its verdict, not a second guess — a slug the
 *      route serves directly keeps its link; removing those was the over-breadth that failed
 *      draft PR #3493's verifier); and
 *   2. the landing page's stored company name does not normalize-match the linked name
 *      (normalizeCompanyName — the comparison the resolver's own name-merge arm uses), so
 *      "Lockheed Martin Corporation" → the "Lockheed Martin Corp" page keeps its link.
 *
 * Every unknown — cold cache keys, KV errors, a landing with no stored name — keeps the link
 * (fail open): an extra redirect hop is recoverable, silently deleting good links is not.
 */
import { bqResultState } from '@/lib/bigquery/cache';
import {
  getRollupBySlug,
  getRollupOrSingleBySlug,
  normalizeCompanyName,
  recipientSlug,
  resolveCanonicalSlug,
  seoCacheKeys,
  type RollupProfile,
} from '@/lib/bigquery/recipients';
import { serveableCanonical } from '@/lib/seo/canonical-redirect';
import { resolveContractor, type ContractorResolution, type ContractorResolveDeps } from '@/lib/seo/contractor-resolve';

/** The route's own readers, cache-only. Mirrors the wiring in contractor-page-data.ts. */
const KEY_FOR = {
  rollup: seoCacheKeys.rollupBySlug,
  recipient: seoCacheKeys.recipientBySlug,
  canonical: seoCacheKeys.canonicalOf,
} as const;

/** resolveContractor under a never-live policy: KV answers only — no BigQuery, no budget unit. */
export const CACHE_ONLY_RESOLVE_DEPS: ContractorResolveDeps = {
  rollupOrSingle: (slug, live) => getRollupOrSingleBySlug(slug, live),
  canonicalOf: (slug, live) => resolveCanonicalSlug(slug, live),
  serveable: (canonical) => serveableCanonical(canonical),
  family: (canonical) => getRollupBySlug(canonical),
  state: (key, slug) => bqResultState(KEY_FOR[key](slug), 0),
  takeBudget: async () => false, // a public page render never pays for a live pass here
  recordWarmMiss: async () => {}, // the contractor route queues its own warms on its own 5xx
};

export interface ContractorLinkDeps {
  /** The contractor route's own resolution of the slug. */
  resolve(slug: string): Promise<ContractorResolution>;
  /** The landing family's cached profile (its stored rollup_name). */
  landingProfile(canonicalSlug: string): Promise<Pick<RollupProfile, 'rollup_name'> | null>;
}

export const DEFAULT_CONTRACTOR_LINK_DEPS: ContractorLinkDeps = {
  resolve: (slug) => resolveContractor(slug, CACHE_ONLY_RESOLVE_DEPS),
  landingProfile: (canonicalSlug) => getRollupBySlug(canonicalSlug),
};

/**
 * The /contractors href for a company name, or null when following that href would land on a
 * page titled with a different company. Callers keep rendering the name either way.
 */
export async function contractorHrefForName(
  companyName: string | null | undefined,
  deps: ContractorLinkDeps = DEFAULT_CONTRACTOR_LINK_DEPS,
): Promise<string | null> {
  if (!companyName) return null;
  const slug = recipientSlug(companyName);
  const href = `/contractors/${slug}`;
  const resolution = await deps.resolve(slug);
  // Serves directly (200), unknown or unavailable → keep the link (fail open).
  if (resolution.kind !== 'redirect') return href;
  const landing = await deps.landingProfile(resolution.slug);
  const landingName = landing?.rollup_name;
  if (!landingName) return href; // unknown landing name → keep the link
  return normalizeCompanyName(landingName) === normalizeCompanyName(companyName) ? href : null;
}

/**
 * THE INDEX LIST: the one versioned statement of which pages Google is offered (2026-12-24).
 *
 * Two readers, one source, so they cannot disagree (index-list-parity.unit.test.ts):
 *   - /sitemap-priority.xml lists exactly these pages (src/lib/seo/priority-sitemap.ts);
 *   - every page of a HELD family takes its robots tag from googleRobots(path) below.
 *
 * WHY: the sitemaps offered Google about 39,000 URLs and it kept 3. Google now gets a short set of
 * complete, stable, linked pages. Everything else keeps loading for visitors, and is held from
 * GOOGLE ONLY: `<meta name="googlebot" content="noindex, follow">`, never a general robots
 * noindex, because Bing and the AI assistants bring visitors too.
 *
 * HELD FAMILIES: contractor profiles, their /contracts pages and /naics + /agencies tabs, single
 * forecasts, offices, single opportunities, and the facets (/psc/x, /naics/x/<state>,
 * /set-aside/x/<naics>).
 * NOT GOVERNED HERE: glossary and NAICS pages stay indexable but are not in the priority sitemap.
 * Single recompete and award pages keep the rules they had.
 *
 * TO ADD A CONTRACTOR: add its CANONICAL slug and bump INDEX_LIST_VERSION. Only a contractor that
 * passes the profile completeness check belongs here. Slugs only: this repo is public, so no
 * Search Console figures, ever.
 *
 * Import-light on purpose: the observe-only SEO health job reads this file, and it may not reach
 * BigQuery, KV or the sitemap generator (src/lib/seo-health/guard.unit.test.ts).
 */
import type { Metadata } from 'next';

export const INDEX_LIST_VERSION = '2026-12-24.1';

export interface ListedContractor {
  /** Canonical slug: /contractors/<slug> answers 200 at this URL, never a 308. */
  slug: string;
  /** The link text on the /contractors hub. */
  name: string;
  /** Also offer /contractors/<slug>/contracts (page 1 only). */
  contracts: boolean;
}

/** The two contractor pages Google has indexed today. The rest join once the profiles are complete. */
export const LISTED_CONTRACTORS: readonly ListedContractor[] = [
  { slug: 'ernst-and-young-llp', name: 'Ernst & Young LLP', contracts: false },
  { slug: 'jacobs-technology-inc', name: 'Jacobs Technology Inc', contracts: false },
];

/** Every listed contractor path, in list order. */
export const LISTED_CONTRACTOR_PATHS: readonly string[] = LISTED_CONTRACTORS.flatMap((c) => [
  `/contractors/${c.slug}`,
  ...(c.contracts ? [`/contractors/${c.slug}/contracts`] : []),
]);

const LISTED = new Set(LISTED_CONTRACTOR_PATHS);

const HELD_FAMILIES: readonly RegExp[] = [
  /^\/contractors\/[^/]+(\/.*)?$/,
  /^\/forecasts\/[^/]+$/,
  /^\/offices\/[^/]+$/,
  /^\/opportunity\/[^/]+$/,
  /^\/psc\/[^/]+$/,
  /^\/naics\/[^/]+\/[^/]+$/,
  /^\/set-aside\/[^/]+\/[^/]+$/,
];

/** Held from Google: a page of a held family that the list does not name. */
export function isHeldFromGoogle(path: string): boolean {
  if (LISTED.has(path)) return false;
  return HELD_FAMILIES.some((re) => re.test(path));
}

/** Google-only hold. No `index` key at this level: that would emit a general robots tag and hide the page from Bing. */
export const GOOGLE_HOLD = { googleBot: { index: false, follow: true } } satisfies Metadata['robots'];

/** The robots value for a page of a held family: undefined (indexable) when listed, else the Google-only hold. */
export function googleRobots(path: string): Metadata['robots'] {
  return isHeldFromGoogle(path) ? GOOGLE_HOLD : undefined;
}

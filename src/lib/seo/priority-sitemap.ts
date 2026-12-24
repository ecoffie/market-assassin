/**
 * /sitemap-priority.xml: the only child of the sitemap index, so Search Console reports on these
 * pages alone. Code-defined pages (staticEntries, minus glossary and NAICS, which stay indexable but
 * are not offered here) plus the contractors in the index list. No I/O: it cannot be slow or fail.
 */
import { LISTED_CONTRACTOR_PATHS } from '@/lib/seo/index-list';
import { SITE_URL, staticEntries } from '@/lib/seo/sitemap-sections';
import type { SitemapEntry } from '@/lib/seo/sitemap-xml';

const NOT_PRIORITY = /^\/(glossary|naics)(\/|$)/;

export function priorityEntries(): SitemapEntry[] {
  return [
    ...staticEntries().filter((e) => !NOT_PRIORITY.test(new URL(e.url).pathname)),
    ...LISTED_CONTRACTOR_PATHS.map((path) => ({ url: `${SITE_URL}${path}`, changeFrequency: 'weekly' as const, priority: 0.7 })),
  ];
}

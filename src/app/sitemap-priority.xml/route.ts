/**
 * The pages Google is offered (src/lib/seo/index-list.ts). The only child of the sitemap index.
 * Static: no data source, so it is built once per deploy.
 */
import { renderUrlset, sitemapResponse } from '@/lib/seo/sitemap-xml';
import { priorityEntries } from '@/lib/seo/priority-sitemap';

export const revalidate = 86400;

export function GET() {
  return sitemapResponse(renderUrlset(priorityEntries()));
}

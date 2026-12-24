import { describe, expect, it } from 'vitest';
import { fetchSitemapUrls } from './observe';

const O = 'https://getmindy.ai';
const site = (docs: Record<string, string>) => (async (u: RequestInfo | URL) => {
  const b = docs[new URL(String(u)).pathname];
  return b ? new Response(b, { status: 200 }) : new Response('', { status: 404 });
}) as typeof fetch;
const urls = (...p: string[]) => `<urlset>${p.map((x) => `<url><loc>${x}</loc></url>`).join('')}</urlset>`;
const index = (...c: string[]) => `<sitemapindex>${c.map((x) => `<sitemap><loc>${O}/${x}</loc></sitemap>`).join('')}</sitemapindex>`;

describe('fetchSitemapUrls', () => {
  it('names the pages of the priority sitemap, same origin only', async () => {
    const r = await fetchSitemapUrls(site({
      '/sitemap-index.xml': index('sitemap-a.xml', 'sitemap-priority.xml'),
      '/sitemap-a.xml': urls(`${O}/a`),
      '/sitemap-priority.xml': urls(`${O}/top/x`, 'https://elsewhere.example/y'),
    }), O);
    expect(r.pages).toEqual([`${O}/a`, `${O}/top/x`]);
    expect([...r.priority]).toEqual([`${O}/top/x`]);
  });
  it('no priority sitemap in the index: an empty group, which the run reports as a problem', async () => {
    const r = await fetchSitemapUrls(site({ '/sitemap-index.xml': index('sitemap-a.xml'), '/sitemap-a.xml': urls(`${O}/a`) }), O);
    expect(r.priority.size).toBe(0);
  });
});

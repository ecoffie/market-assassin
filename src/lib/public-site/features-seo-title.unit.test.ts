import { describe, expect, it } from 'vitest';
import { FEATURE_PAGES, featurePage } from './features';
import { generateMetadata } from '@/app/features/[slug]/page';

/**
 * SEO scout 2026-12-13: /features/* titles were the internal menu names
 * ("Contracts coming back | Mindy", "Players | Mindy"), missing the words people
 * search for. A feature's optional seoTitle now sets the page title; the menu name
 * is unchanged. seoTitle is plain searcher wording for what the page already says:
 * no prices, plans, credits or completeness claims.
 */
async function meta(slug: string) {
  return generateMetadata({ params: Promise.resolve({ slug }) });
}

describe('feature page titles', () => {
  it('uses seoTitle for the browser tab and the share cards', async () => {
    const m = await meta('recompetes');
    expect(m.title).toBe('Federal contracts coming up for recompete | Mindy');
    expect((m.openGraph as { title?: unknown }).title).toBe(m.title);
    expect((m.twitter as { title?: unknown }).title).toBe(m.title);
    expect((m.twitter as { description?: unknown }).description).toBe(m.description);
  });

  it('players title names competitors and teaming partners', async () => {
    const m = await meta('players');
    expect(m.title).toBe('Federal contract competitors and teaming partners | Mindy');
  });

  it('falls back to "<name> | Mindy" when a feature has no seoTitle', async () => {
    const f = featurePage('recompetes')!;
    const original = f.seoTitle;
    try {
      (f as { seoTitle?: string }).seoTitle = undefined;
      const m = await meta('recompetes');
      expect(m.title).toBe(`${f.name} | Mindy`);
    } finally {
      (f as { seoTitle?: string }).seoTitle = original;
    }
  });

  it('every seoTitle ends with "| Mindy" and makes no price, plan, credit or completeness claim', () => {
    for (const f of FEATURE_PAGES) {
      if (!f.seoTitle) continue;
      expect(f.seoTitle).toMatch(/ \| Mindy$/);
      expect(f.seoTitle).not.toMatch(/\$|\d|\b(every|all|pro|team|plan|credits?|free|trial|best|only)\b/i);
      expect(f.seoTitle.length).toBeLessThanOrEqual(65);
    }
  });
});

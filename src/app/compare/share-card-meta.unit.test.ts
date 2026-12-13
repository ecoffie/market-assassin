import { describe, expect, it } from 'vitest';
import type { Metadata } from 'next';
import { metadata as govwinMeta } from './govwin/page';
import { metadata as samGovMeta } from './sam-gov/page';
import { generateMetadata as competitorMeta } from './[competitor]/page';
import { COMPETITORS } from '@/data/competitors';

/**
 * SEO scout 2026-12-13: the compare pages set openGraph but no twitter block, so
 * X/Twitter (and hosts that read twitter:*) showed the site default card
 * ("Meet Mindy." + the generic tagline). Each page's twitter title/description
 * must repeat its own og title/description (no new copy).
 */
function expectTwitterMatchesOg(m: Metadata) {
  const og = m.openGraph as { title?: unknown; description?: unknown } | undefined;
  const tw = m.twitter as { title?: unknown; description?: unknown; card?: unknown } | undefined;
  expect(og?.title).toBeTruthy();
  expect(tw).toBeDefined();
  expect(tw!.title).toBe(og!.title);
  expect(tw!.description).toBe(og!.description);
  expect(tw!.card).toBe('summary_large_image');
}

describe('compare pages share card', () => {
  it('/compare/govwin twitter card repeats its og title and description', () => {
    expectTwitterMatchesOg(govwinMeta);
  });

  it('/compare/sam-gov twitter card repeats its og title and description', () => {
    expectTwitterMatchesOg(samGovMeta);
  });

  it.each(COMPETITORS.map((c) => c.slug))('/compare/%s twitter card repeats its og title and description', async (slug) => {
    const m = await competitorMeta({ params: Promise.resolve({ competitor: slug }) });
    expectTwitterMatchesOg(m);
  });
});

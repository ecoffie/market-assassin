import { describe, it, expect } from 'vitest';
import type { Metadata } from 'next';
import { metadata as pricing } from '@/app/pricing/page';
import { metadata as mcpSetup } from '@/app/mcp/setup/page';
import { metadata as mcp } from '@/app/mcp/page';
import { metadata as mcpGallery } from '@/app/mcp/gallery/page';
import { SITE_SHARE_IMAGE } from './share-image';

// Next.js replaces (does not merge) a parent's `twitter` / `openGraph` object. A page that sets
// neither inherits the root layout's "Meet Mindy." card, and a page whose `openGraph` has no
// `images` drops the root og:image. Each of these pages must carry its own card.
const ROOT_SHARE_TITLE = 'Meet Mindy.';

const pages: Array<[string, Metadata]> = [
  ['/pricing', pricing],
  ['/mcp/setup', mcpSetup],
  ['/mcp', mcp],
  ['/mcp/gallery', mcpGallery],
];

const imageUrls = (images: unknown): string[] =>
  (Array.isArray(images) ? images : images ? [images] : []).map((i) =>
    typeof i === 'string' ? i : String((i as { url: string | URL }).url),
  );

describe.each(pages)('%s share card', (_path, md) => {
  const og = md.openGraph as Record<string, unknown> | undefined;
  const tw = md.twitter as Record<string, unknown> | undefined;

  it('has its own X/Twitter title and description, matching its og card', () => {
    expect(tw).toBeDefined();
    expect(tw?.card).toBe('summary_large_image');
    expect(typeof tw?.title).toBe('string');
    expect(tw?.title).not.toBe(ROOT_SHARE_TITLE);
    expect(tw?.title).toBe(og?.title);
    expect(tw?.description).toBe(og?.description);
  });

  it('has its own og title (not the root card)', () => {
    expect(typeof og?.title).toBe('string');
    expect(og?.title).not.toBe(ROOT_SHARE_TITLE);
  });

  it('ships the site share image on both og and twitter', () => {
    expect(imageUrls(og?.images)).toContain(SITE_SHARE_IMAGE.url);
    expect(imageUrls(tw?.images)).toContain(SITE_SHARE_IMAGE.url);
  });
});

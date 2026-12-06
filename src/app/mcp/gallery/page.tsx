/**
 * getmindy.ai/mcp/gallery — "Mindy in your AI": a gallery of the finished results Mindy returns
 * inside Claude, ChatGPT or any MCP agent. The site's "Mindy in your AI" link points here.
 *
 * Results are public. Prompts are signed-in only (see Gallery.tsx and
 * /api/mcp/gallery/prompts). Credits are not shown.
 */
import type { Metadata } from 'next';
import { GALLERY_ITEMS } from '@/lib/mcp/gallery';
import Gallery from './Gallery';
import { siteShareImages } from '@/lib/seo/share-image';

const GALLERY_TITLE = 'Mindy in your AI — finished federal contracting work from one question';
const GALLERY_DESCRIPTION =
  'See what Mindy hands back inside Claude, ChatGPT or any AI agent: open bids, incumbents, buyers, labor rates, bid decisions, compliance matrices and proposal drafts.';

export const metadata: Metadata = {
  title: GALLERY_TITLE,
  description: GALLERY_DESCRIPTION,
  alternates: { canonical: '/mcp/gallery' },
  // Own share cards: without them a shared link shows the root layout's "Meet Mindy." card.
  openGraph: {
    title: GALLERY_TITLE,
    description: GALLERY_DESCRIPTION,
    url: 'https://getmindy.ai/mcp/gallery',
    type: 'website',
    images: siteShareImages(),
  },
  twitter: {
    card: 'summary_large_image',
    title: GALLERY_TITLE,
    description: GALLERY_DESCRIPTION,
    images: siteShareImages(),
  },
};

export default function McpGalleryPage() {
  return <Gallery items={GALLERY_ITEMS} />;
}

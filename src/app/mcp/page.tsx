import type { Metadata } from 'next';
import PublicShell from '@/components/public-site/PublicShell';
import McpConsole from './mcp-console';
import { siteShareImages } from '@/lib/seo/share-image';

// Own canonical: without it the route inherits the root layout's '/' and claims to be a copy
// of the homepage.
// Own share cards, from the page's hero (mcp-console.tsx): without them a shared link shows the
// root layout's "Meet Mindy." card.
const MCP_SHARE_TITLE = 'Federal contract data, right inside your AI.';
const MCP_SHARE_DESCRIPTION =
  'Ask Claude, ChatGPT or Cursor about open bids, incumbents, pricing and buyers. Mindy answers with real federal data, not guesses.';

export const metadata: Metadata = {
  // Own title + description: without them the route showed the site-wide tagline in search results.
  title: 'Mindy MCP: Federal Contract Data in Claude and ChatGPT',
  description:
    'Connect Mindy to Claude, ChatGPT or Cursor. Ask about open federal bids, expiring contracts, incumbents and buyers, answered from real federal data.',
  alternates: { canonical: '/mcp' },
  openGraph: {
    title: MCP_SHARE_TITLE,
    description: MCP_SHARE_DESCRIPTION,
    url: 'https://getmindy.ai/mcp',
    type: 'website',
    images: siteShareImages(),
  },
  twitter: {
    card: 'summary_large_image',
    title: MCP_SHARE_TITLE,
    description: MCP_SHARE_DESCRIPTION,
    images: siteShareImages(),
  },
};

/**
 * getmindy.ai/mcp — the connect page, inside the public shell. The page itself is the client
 * component in mcp-console.tsx; it lives there so the shell wraps only this route and not its
 * sibling /mcp/account (the signed-in console keeps its own theme).
 */
export default function McpPage() {
  return (
    <PublicShell contentElement="div">
      <McpConsole />
    </PublicShell>
  );
}

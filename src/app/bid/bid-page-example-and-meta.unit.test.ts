import { describe, expect, it } from 'vitest';
import { GET } from './route';

/**
 * Beginner/conversion scout 2026-12-14: the /bid hero showed a sample notice
 * (named real incumbent, "5 days left") with no "Example" label, so a beginner
 * could read it as a live opportunity and the relative deadline was always stale.
 * The page also had no canonical and no Open Graph / Twitter tags.
 */
async function html(): Promise<string> {
  const res = await GET();
  return res.text();
}

const TITLE = 'Bid with confidence — Mindy';
const DESCRIPTION =
  'Finding the opportunity is step one. Mindy helps you decide, draft, and win federal bids — bid/no-bid, win-probability (M-Win), proposal drafting, and incumbent intel.';

describe('/bid hero sample card', () => {
  it('is labelled as an example', async () => {
    const page = await html();
    expect(page).toContain('>Example<');
    expect(page).toContain('Sample opportunity');
  });

  it('has no ever-stale relative deadline and names no real incumbent', async () => {
    const page = await html();
    expect(page).not.toContain('5 days left');
    expect(page).not.toContain('L3Harris');
  });
});

describe('/bid share metadata', () => {
  it('has a canonical link', async () => {
    expect(await html()).toContain('<link rel="canonical" href="https://getmindy.ai/bid">');
  });

  it('has Open Graph tags from the existing title and description', async () => {
    const page = await html();
    expect(page).toContain(`<meta property="og:title" content="${TITLE}">`);
    expect(page).toContain(`<meta property="og:description" content="${DESCRIPTION}">`);
    expect(page).toContain('<meta property="og:url" content="https://getmindy.ai/bid">');
    expect(page).toContain('<meta property="og:type" content="website">');
  });

  it('has Twitter tags from the existing title and description', async () => {
    const page = await html();
    expect(page).toContain('<meta name="twitter:card" content="summary">');
    expect(page).toContain(`<meta name="twitter:title" content="${TITLE}">`);
    expect(page).toContain(`<meta name="twitter:description" content="${DESCRIPTION}">`);
  });
});

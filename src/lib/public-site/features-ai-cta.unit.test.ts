import { describe, expect, it } from 'vitest';
import { featurePage } from './features';

// Beginner walk 2026-12-07: the "Connect Mindy to your AI" button on
// /features/mindy-in-your-ai sent people to /mcp/about, a pitch for developers
// building agents. The no-coding, step-by-step guide lives at /mcp/setup.
describe('Mindy in your AI feature CTA', () => {
  it('points the connect button at the beginner setup guide', () => {
    const page = featurePage('mindy-in-your-ai');
    expect(page).toBeDefined();
    expect(page!.tryHref).toBe('/mcp/setup');
    expect(page!.tryLabel).toBe('Connect Mindy to your AI');
  });
});

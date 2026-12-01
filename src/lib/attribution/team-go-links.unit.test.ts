import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';

// Team tracking links (2026-11-30): getmindy.ai/go/<person> (homepage) and /go/<person>/pricing must carry
// the person in utm_content, so AttributionTracker records who drove each sign-up and trial.
describe('team /go tracking links', () => {
  it('sends /go/:person to the homepage and /go/:person/pricing to pricing, tagged with the person', async () => {
    const redirects = await nextConfig.redirects!();
    const idx = (src: string) => redirects.findIndex((x) => x.source === src);
    const home = redirects[idx('/go/:person')];
    const pricing = redirects[idx('/go/:person/pricing')];
    expect(home.destination).toBe('/?utm_source=team&utm_medium=social&utm_campaign=team-posts&utm_content=:person');
    expect(pricing.destination).toBe('/pricing?utm_source=team&utm_medium=social&utm_campaign=team-posts&utm_content=:person');
    for (const r of [home, pricing]) {
      expect(r.permanent).toBe(false);
      expect(r.has).toEqual([{ type: 'host', value: 'getmindy.ai' }]);
    }
    expect(idx('/go/:person/pricing')).toBeLessThan(idx('/go/:person'));
  });
});

import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';

// Team tracking links (2026-11-30): getmindy.ai/go/<person>/<channel> must land on the homepage with
// the person in utm_content and the channel in utm_source, so AttributionTracker records both.
describe('team /go tracking links', () => {
  it('redirects /go/:person/:channel to the homepage with per-person UTM tags', async () => {
    const redirects = await nextConfig.redirects!();
    const r = redirects.find((x) => x.source === '/go/:person/:channel');
    expect(r).toBeDefined();
    expect(r!.permanent).toBe(false);
    expect(r!.destination).toBe('/?utm_source=:channel&utm_medium=social&utm_campaign=team-posts&utm_content=:person');
    expect(r!.has).toEqual([{ type: 'host', value: 'getmindy.ai' }]);
  });
});

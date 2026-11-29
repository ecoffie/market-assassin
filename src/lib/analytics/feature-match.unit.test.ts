import { describe, expect, it } from 'vitest';
import { matchesFeaturePattern as m } from './feature-match';

describe('matchesFeaturePattern (whole tokens)', () => {
  it('matches the token on its own or between separators', () => {
    expect(m('/app map', 'map')).toBe(true);
    expect(m('opportunity-map', 'map')).toBe(true);
    expect(m('/app/reports/generate', 'reports/generate')).toBe(true);
    expect(m('opportunity_map list', 'opportunity_map')).toBe(true);
  });
  it('does not match inside a longer word', () => {
    expect(m('/sitemap', 'map')).toBe(false);
    expect(m('teaming', 'team')).toBe(false);
    expect(m('chatbot', 'chat')).toBe(false);
    expect(m('saved-search', 'saved')).toBe(true); // '-' separates tokens
  });
});

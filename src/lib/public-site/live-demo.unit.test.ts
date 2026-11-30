import { describe, expect, it } from 'vitest';
import { LIVE_DEMO_EXAMPLES, liveDemoMapUrl } from './live-demo';

describe('liveDemoMapUrl', () => {
  it('links into the Map with its own deep-link params plus the tour flag', () => {
    expect(liveDemoMapUrl('janitorial', 'FL')).toBe('/opportunity-map?q=janitorial&state=FL&horizon=open,recompete,forecast&tour=1');
  });
  it('accepts a state name, drops an unknown state, and trims the query', () => {
    expect(liveDemoMapUrl('  IT   services ', 'virginia')).toBe('/opportunity-map?q=IT+services&state=VA&horizon=open,recompete,forecast&tour=1');
    expect(liveDemoMapUrl('roofing', 'Narnia')).toBe('/opportunity-map?q=roofing&horizon=open,recompete,forecast&tour=1');
    expect(liveDemoMapUrl('roofing')).toBe('/opportunity-map?q=roofing&horizon=open,recompete,forecast&tour=1');
  });
  it('returns null for an empty search', () => {
    expect(liveDemoMapUrl('   ', 'FL')).toBeNull();
  });
  it('every example builds a link', () => {
    for (const e of LIVE_DEMO_EXAMPLES) expect(liveDemoMapUrl(e.q, e.state)).toMatch(/^\/opportunity-map\?q=.+&tour=1$/);
  });
});

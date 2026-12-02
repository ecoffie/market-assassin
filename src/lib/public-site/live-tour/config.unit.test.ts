import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_TOUR_CLIENT } from './runtime';
import { COMPETE_EXAMPLE, TOUR_CHAPTERS, initialTourState, liveDemoTags, normalizeAreas, tourStartUrl } from './config';

describe('live tour config', () => {
  it('every chapter is intro → steps → wrap-up', () => {
    for (const c of TOUR_CHAPTERS) {
      expect(c.steps[0].kind).toBe('intro');
      expect(c.steps[c.steps.length - 1].kind).toBe('wrap');
      expect(c.steps.slice(1, -1).every((s) => s.kind === 'step')).toBe(true);
    }
  });
  it('the step-player chapters use recordings that exist, with hotspots on the stage', () => {
    for (const c of TOUR_CHAPTERS.filter((x) => x.clip)) {
      expect(existsSync(join(process.cwd(), 'public', c.clip!))).toBe(true);
      expect(existsSync(join(process.cwd(), 'public', c.clip!.replace(/\.mp4$/, '.jpg')))).toBe(true);
      for (const s of c.steps.filter((x) => x.kind === 'step')) {
        expect(typeof s.clipAt).toBe('number');
        for (const v of s.hotspot!) expect(v).toBeGreaterThanOrEqual(0), expect(v).toBeLessThanOrEqual(100);
      }
    }
  });
  it('the live chapters point at the Map and the real record pages', () => {
    expect(TOUR_CHAPTERS.find((c) => c.id === 'find')!.steps.every((s) => s.page === 'map')).toBe(true);
    expect(COMPETE_EXAMPLE.recompete.startsWith('/recompetes/')).toBe(true);
    expect(COMPETE_EXAMPLE.contractor.startsWith('/contractors/')).toBe(true);
  });
  it('normalizes areas to tour order and drops unknowns', () => {
    expect(normalizeAreas(['proposal', 'x', 'find', 'find'])).toEqual(['find', 'proposal']);
    expect(normalizeAreas('find')).toEqual([]);
  });
  it('tags a lead for the tour and each area', () => {
    expect(liveDemoTags(['ai', 'compete'])).toEqual(['live-demo-tour', 'live-demo-compete', 'live-demo-ai']);
  });
  it('opens on the first chosen chapter, with the same URLs the runtime builds', () => {
    expect(tourStartUrl(initialTourState(['find', 'ai'], ' janitorial ', 'FL'))).toBe('/opportunity-map?q=janitorial&state=FL&horizon=open,recompete,forecast&tour=1');
    expect(tourStartUrl(initialTourState(['compete'], '', ''))).toBe(`${COMPETE_EXAMPLE.recompete}?tour=1`);
    expect(tourStartUrl(initialTourState(['proposal'], '', ''))).toBe('/live-demo/play?ch=proposal&tour=1');
    expect(LIVE_TOUR_CLIENT).toContain("'&horizon=open,recompete,forecast&tour=1'");
    expect(LIVE_TOUR_CLIENT).toContain("'/live-demo/play?ch='+c.id+'&tour=1'");
  });
});

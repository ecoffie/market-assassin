// @vitest-environment jsdom
/**
 * The live tour on the Map (2026-11-30). It is presentation only: it rings the Map's real controls
 * and draws the checklist, and never fetches, sets a timer, scrolls, toggles a horizon or moves the
 * map. These tests run the real runtime against stand-ins for #hznBtn and #saveSearchBtn.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAP_TOUR_CLIENT, MAP_TOUR_JS, mapTourRequested } from './map-tour';
import { LIVE_TOUR_STORAGE_KEY } from '@/lib/public-site/live-tour/runtime';

function boot() {
  document.body.innerHTML = '<button id="hznBtn">Open now</button><button id="saveSearchBtn">Save search</button>';
  // jsdom has no layout: getClientRects() is empty for everything, so give the controls a box.
  for (const id of ['hznBtn', 'saveSearchBtn']) {
    (document.getElementById(id) as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [{}];
  }
  delete (window as unknown as Record<string, unknown>).__liveTour;
  new Function(MAP_TOUR_CLIENT)();
}
const card = () => document.querySelector('.mlt-card') as HTMLElement;
const click = (t: string) => (card().querySelector(`[data-t="${t}"]`) as HTMLElement).click();

describe('live tour on the Map', () => {
  beforeEach(() => {
    sessionStorage.clear();
    history.replaceState(null, '', '/opportunity-map?q=janitorial&state=FL&tour=1');
    window.matchMedia = window.matchMedia || ((() => ({ matches: false })) as unknown as typeof window.matchMedia);
  });
  afterEach(() => { document.body.innerHTML = ''; });

  it('an old ?tour=1 link with no picker state still gets the Find chapter, naming the search', () => {
    boot();
    expect(card().textContent).toContain('“janitorial” in FL');
    expect(document.querySelector('.mlt-side')!.textContent).toContain('Find opportunities');
    expect(document.activeElement).toBe(card());
  });

  it('walks intro → Open now → Coming back → Coming soon → Save, ringing the real controls', () => {
    boot();
    click('next'); expect(card().textContent).toContain('Open now');
    expect(document.getElementById('hznBtn')!.classList.contains('mlt-ring')).toBe(true);
    click('next'); click('next'); click('next');
    expect(card().textContent).toContain('Save it and get alerts');
    expect(document.getElementById('saveSearchBtn')!.classList.contains('mlt-ring')).toBe(true);
    expect(document.getElementById('hznBtn')!.classList.contains('mlt-ring')).toBe(false);
    click('back'); expect(card().textContent).toContain('Coming soon');
  });

  it('when the rail would cover the ringed control (Save search sits at the right), the rail folds to its pill', () => {
    boot();
    const save = document.getElementById('saveSearchBtn')!;
    save.getBoundingClientRect = () => ({ right: window.innerWidth - 20 } as DOMRect);
    for (let i = 0; i < 4; i++) click('next');
    expect(save.classList.contains('mlt-ring')).toBe(true);
    expect((document.querySelector('.mlt-side') as HTMLElement).hidden).toBe(true);
    expect((document.querySelector('.mlt-pill') as HTMLElement).hidden).toBe(false);
  });

  it('keeps its place in sessionStorage and shows progress', () => {
    boot();
    click('next'); click('next');
    const s = JSON.parse(sessionStorage.getItem(LIVE_TOUR_STORAGE_KEY)!);
    expect(s.si).toBe(2);
    expect(document.querySelector('.mlt-pct')!.textContent).toBe('43%'); // (1 welcome + 2) of 7
  });

  it('Esc closes the tour and leaves a Resume pill; Resume brings it back', () => {
    boot();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(card().hidden).toBe(true);
    const pill = document.querySelector('.mlt-pill') as HTMLButtonElement;
    expect(pill.hidden).toBe(false);
    pill.click();
    expect(card().hidden).toBe(false);
  });

  it('a lone Find tour ends with the account and demo buttons', () => {
    boot();
    for (let i = 0; i < 5; i++) click('next');
    expect(card().textContent).toContain('Create my free account');
    expect(card().querySelector('a[href="/signup"]')).not.toBeNull();
    expect(card().querySelector('a[href="https://calendly.com/admin-getmindy/30min"]')).not.toBeNull();
  });

  it('escapes the search it echoes', () => {
    history.replaceState(null, '', '/opportunity-map?q=%3Cimg%20src%3Dx%3E&tour=1');
    boot();
    expect(card().innerHTML).not.toContain('<img');
  });
});

describe('Map tour contract', () => {
  it('is presentation only: no fetch, no horizon toggle, no map movement, no timers', () => {
    expect(MAP_TOUR_CLIENT).not.toMatch(/fetch\(|XMLHttpRequest|toggleHorizon|selectHorizon|setView|flyTo|fitBounds|setTimeout|setInterval|requestAnimationFrame/);
  });
  it('never scrolls the Map', () => {
    expect(MAP_TOUR_CLIENT).toContain("if(PAGE!=='map'&&el.scrollIntoView)");
  });
  it('honours reduced motion and docks on phones', () => {
    expect(MAP_TOUR_JS).toContain('prefers-reduced-motion: reduce');
    expect(MAP_TOUR_JS).toContain('@media (max-width:820px)');
  });
  it('is requested only by ?tour=1 and never on an embed', () => {
    expect(mapTourRequested(new URLSearchParams('tour=1&q=x'))).toBe(true);
    expect(mapTourRequested(new URLSearchParams('q=x'))).toBe(false);
    expect(mapTourRequested(new URLSearchParams('tour=1&embed=1'))).toBe(false);
  });
  it('the Map route injects it through the gate, before </body>', () => {
    const route = readFileSync(join(__dirname, 'route.ts'), 'utf8');
    expect(route).toContain("const tourJs = mapTourRequested(reqUrl.searchParams) ? MAP_TOUR_JS : '';");
    expect(route).toContain("MOBILE_JS + tourJs + '</body>'");
  });
});

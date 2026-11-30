// @vitest-environment jsdom
/**
 * The "Try it live" tour (2026-11-30). It is presentation only: it points at the Map's real
 * controls and never fetches, toggles a horizon or moves the map. These tests run the real client
 * script against stand-ins for #hznBtn and #saveSearchBtn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAP_TOUR_CLIENT, MAP_TOUR_JS, MAP_TOUR_STEPS, mapTourRequested } from './map-tour';

function boot() {
  document.body.innerHTML = '<button id="hznBtn">Open now</button><button id="saveSearchBtn">Save search</button>';
  // jsdom has no layout: getClientRects() is empty for everything, so give the controls a box.
  for (const id of ['hznBtn', 'saveSearchBtn']) {
    (document.getElementById(id) as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [{}];
  }
  delete (window as unknown as Record<string, unknown>).__mapTour;
  new Function(MAP_TOUR_CLIENT)();
}
const card = () => document.querySelector('.mtour') as HTMLElement | null;
const click = (t: string) => (card()!.querySelector(`[data-t="${t}"]`) as HTMLElement).click();

describe('map tour client', () => {
  beforeEach(() => { history.replaceState(null, '', '/opportunity-map?q=janitorial&state=FL&tour=1'); });
  afterEach(() => { document.body.innerHTML = ''; });

  it('opens on step 1, names the search, rings the horizon picker and takes focus', () => {
    boot();
    expect(card()).not.toBeNull();
    expect(card()!.textContent).toContain('step 1 of 4');
    expect(card()!.textContent).toContain('“janitorial”');
    expect(document.getElementById('hznBtn')!.classList.contains('mtour-ring')).toBe(true);
    expect(document.activeElement).toBe(card());
    expect(card()!.getAttribute('role')).toBe('dialog');
  });

  it('walks Open now → Coming back → Coming soon → Save, with Back', () => {
    boot();
    click('next'); expect(card()!.textContent).toContain('Coming back');
    click('next'); expect(card()!.textContent).toContain('Coming soon');
    click('back'); expect(card()!.textContent).toContain('Coming back');
    click('next'); click('next');
    expect(card()!.textContent).toContain('step 4 of 4');
    expect(document.getElementById('saveSearchBtn')!.classList.contains('mtour-ring')).toBe(true);
    expect(document.getElementById('hznBtn')!.classList.contains('mtour-ring')).toBe(false);
  });

  it('the last step clicks the real Save search button (the existing sign-up gate) and closes', () => {
    boot();
    const save = vi.fn();
    document.getElementById('saveSearchBtn')!.addEventListener('click', save);
    for (let i = 0; i < MAP_TOUR_STEPS.length - 1; i++) click('next');
    click('save');
    expect(save).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
    expect(document.querySelector('.mtour-ring')).toBeNull();
  });

  it('Esc and the close button dismiss it and remove the highlight', () => {
    boot();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(card()).toBeNull();
    expect(document.querySelector('.mtour-ring')).toBeNull();
    boot();
    click('close');
    expect(card()).toBeNull();
  });

  it('still works when a control is missing (no highlight, no throw)', () => {
    document.body.innerHTML = '';
    delete (window as unknown as Record<string, unknown>).__mapTour;
    expect(() => new Function(MAP_TOUR_CLIENT)()).not.toThrow();
    expect(card()).not.toBeNull();
  });

  it('escapes the query it echoes', () => {
    history.replaceState(null, '', '/opportunity-map?q=%3Cimg%20src%3Dx%3E&tour=1');
    boot();
    expect(card()!.innerHTML).not.toContain('<img');
  });
});

describe('map tour contract', () => {
  it('is presentation only: no fetch, no horizon toggle, no map movement, no timers', () => {
    expect(MAP_TOUR_CLIENT).not.toMatch(/fetch\(|XMLHttpRequest|toggleHorizon|selectHorizon|setView|flyTo|fitBounds|setTimeout|setInterval/);
  });
  it('honours reduced motion and docks on phones', () => {
    expect(MAP_TOUR_JS).toContain('prefers-reduced-motion: reduce');
    expect(MAP_TOUR_JS).toContain('@media (max-width:620px)');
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

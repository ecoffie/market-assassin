// @vitest-environment jsdom
/**
 * The live tour runtime on the public chapter pages (2026-11-30): the competition chapter on the
 * real /recompetes and /contractors pages, the step player, chapter hand-offs, the checklist and
 * the final wrap-up. The Map side is covered by src/app/opportunity-map/map-tour.unit.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_TOUR_CLIENT } from './runtime';
import { LIVE_TOUR_STORAGE_KEY } from './storage-key';
import { COMPETE_EXAMPLE, initialTourState, type TourArea } from './config';

const card = () => document.querySelector('.mlt-card') as HTMLElement;
const side = () => document.querySelector('.mlt-side') as HTMLElement;
const click = (t: string) => (card().querySelector(`[data-t="${t}"]`) as HTMLElement).click();
const state = () => JSON.parse(sessionStorage.getItem(LIVE_TOUR_STORAGE_KEY)!);

function run(path: string, html: string, s: Record<string, unknown> | null) {
  history.replaceState(null, '', path);
  document.body.innerHTML = html;
  sessionStorage.clear();
  if (s) sessionStorage.setItem(LIVE_TOUR_STORAGE_KEY, JSON.stringify(s));
  delete (window as unknown as Record<string, unknown>).__liveTour;
  new Function(LIVE_TOUR_CLIENT)();
}
const tour = (areas: TourArea[], extra: Record<string, unknown> = {}) => ({ ...initialTourState(areas, 'janitorial', 'FL'), ...extra });

const RECOMPETE_HTML = '<main><h1>11316023F0051OAS</h1><dl><div><dt>Contract / PIID</dt><dd>x</dd></div><div><dt>Incumbent</dt><dd>Leidos</dd></div><div><dt>Incumbent UEI</dt><dd>y</dd></div><div><dt>Current end date</dt><dd>Sep 2027</dd></div></dl><h2>Likely rebid window (estimate)</h2></main>';

describe('live tour runtime on public pages', () => {
  beforeEach(() => {
    window.matchMedia = ((() => ({ matches: false })) as unknown as typeof window.matchMedia);
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => { document.body.innerHTML = ''; document.body.className = ''; });

  it('does nothing on a page that is not a tour page, or with no tour state off the Map', () => {
    run('/pricing?tour=1', '<main></main>', tour(['find']));
    expect(card()).toBeNull();
    run(`${COMPETE_EXAMPLE.recompete}?tour=1`, RECOMPETE_HTML, null);
    expect(card()).toBeNull();
  });

  it('competition chapter: rings the incumbent row (not "Incumbent UEI") and scrolls to it', () => {
    run(`${COMPETE_EXAMPLE.recompete}?tour=1`, RECOMPETE_HTML, tour(['compete']));
    expect(card().textContent).toContain('Know your competition');
    click('next');
    const ringed = document.querySelector('.mlt-ring')!;
    expect(ringed.textContent).toContain('Leidos');
    expect(ringed.textContent).not.toContain('Incumbent UEI');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    click('next'); expect(document.querySelector('.mlt-ring')!.textContent).toContain('Sep 2027');
    click('next'); expect(document.querySelector('.mlt-ring')!.textContent).toContain('Likely rebid window');
  });

  it('a step on another page offers to go there, and the sidebar lists every chosen chapter', () => {
    run(`${COMPETE_EXAMPLE.recompete}?tour=1`, RECOMPETE_HTML, tour(['find', 'compete'], { ci: 1, si: 4 }));
    expect(card().textContent).toContain('Continue: Know your competition');
    expect(side().textContent).toContain('Welcome');
    expect(side().textContent).toContain('Find opportunities6 steps · <1 min');
    expect(side().textContent).toContain('Know your competition7 steps · <1 min');
    expect(side().querySelector('a[href="https://calendly.com/admin-getmindy/30min"]')!.textContent).toBe('Book Full Demo');
    expect(document.body.classList.contains('mlt-pad')).toBe(true);
  });

  it('step player: pauses on the step frame and places the hotspot on the stage', () => {
    const html = '<div id="tourStage"><video id="tourVideo"></video></div>';
    run('/live-demo/play?ch=ai&tour=1', html, tour(['ai']));
    const v = document.getElementById('tourVideo') as HTMLVideoElement;
    v.pause = vi.fn();
    click('next');
    expect(v.pause).toHaveBeenCalled();
    expect(v.currentTime).toBe(1);
    const hot = document.querySelector('#tourStage .mlt-hot') as HTMLElement;
    expect(hot.style.left).toBe('82%');
    expect(hot.style.top).toBe('28%');
  });

  it('the step player for one chapter does not run another chapter’s steps', () => {
    run('/live-demo/play?ch=proposal&tour=1', '<div id="tourStage"><video id="tourVideo"></video></div>', tour(['ai']));
    expect(card().textContent).toContain('Continue: Ask Mindy in your AI');
  });

  it('a wrap-up hands off to the next chapter and checks this one off', () => {
    run('/live-demo/play?ch=ai&tour=1', '<div id="tourStage"><video id="tourVideo"></video></div>', tour(['ai', 'proposal'], { si: 5 }));
    expect(card().textContent).toContain('Next: Win the proposal');
    try { click('nextch'); } catch { /* jsdom does not navigate */ }
    expect(state().ci).toBe(1);
    expect(state().si).toBe(0);
    expect(state().done).toEqual(['ai']);
  });

  it('the final wrap-up offers the free account and the full demo', () => {
    run('/live-demo/play?ch=proposal&tour=1', '<div id="tourStage"><video id="tourVideo"></video></div>', tour(['proposal'], { si: 5 }));
    expect(card().querySelector('a[href="/signup"]')!.textContent).toBe('Create my free account');
    expect(card().querySelector('a[href="https://calendly.com/admin-getmindy/30min"]')!.textContent).toBe('Book Full Demo');
  });

  it('completed chapters show a checkmark and progress counts them', () => {
    run('/live-demo/play?ch=proposal&tour=1', '<div id="tourStage"><video id="tourVideo"></video></div>', tour(['ai', 'proposal'], { ci: 1, si: 0, done: ['ai'] }));
    expect(side().querySelectorAll('.mlt-ic.ok')).toHaveLength(2); // Welcome + Ask Mindy
    expect(document.querySelector('.mlt-pct')!.textContent).toBe('54%'); // (1 + 6) of 13
  });

  it('survives storage that throws', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    run(`${COMPETE_EXAMPLE.recompete}?tour=1`, RECOMPETE_HTML, null);
    expect(card()).toBeNull();
    get.mockRestore();
  });
});

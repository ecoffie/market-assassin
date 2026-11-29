// @vitest-environment jsdom
/**
 * The Nov 28 event banner must disappear once the event is over, even on a page built BEFORE the
 * event ended. Most public pages are built once at deploy, so the server-side check alone left
 * "show up and get 1,000 free Mindy credits | Register free" on /mcp/setup, /about, ... on Nov 29.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// Simulate a stale build: the server-side check still says "not over" when the page was built.
vi.mock('@/lib/events/lazy-contractors-blueprint', async (orig) => {
  const real = await orig<typeof import('@/lib/events/lazy-contractors-blueprint')>();
  return { ...real, lazyBlueprintIsOver: () => false };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BEFORE = new Date('2026-11-28T20:00:00Z');
const AFTER = new Date('2026-11-29T06:51:00Z');

/** Run the inline <script> tags of server-built markup, as the browser does when it parses it. */
function parseLikeBrowser(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.appendChild(el);
  for (const s of Array.from(el.querySelectorAll('script'))) new Function(s.textContent || '')();
  return el;
}

function bannerVisible(): boolean {
  const b = document.getElementById('mp-evb');
  return !!b && !b.hidden;
}

describe('event banner expiry on pages built before the event ended', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('raw-HTML pages (siteTopHtml): the built banner hides itself once the event is over', async () => {
    const { siteTopHtml } = await import('./site-nav');
    const built = siteTopHtml();
    expect(built).toContain('show up and get 1,000 free Mindy credits');

    vi.setSystemTime(BEFORE);
    parseLikeBrowser(built);
    expect(bannerVisible()).toBe(true);

    document.body.innerHTML = '';
    vi.setSystemTime(AFTER);
    parseLikeBrowser(built);
    expect(bannerVisible()).toBe(false);
  });

  it('React public pages (PublicHeader): the banner is hidden after a client render once the event is over', async () => {
    const { default: PublicHeader } = await import('@/components/public-site/PublicHeader');
    const mount = async () => {
      const el = document.createElement('div');
      document.body.appendChild(el);
      await act(async () => { createRoot(el).render(<PublicHeader />); });
    };

    vi.setSystemTime(BEFORE);
    await mount();
    expect(document.getElementById('mp-evb')).not.toBeNull();
    expect(bannerVisible()).toBe(true);

    document.body.innerHTML = '';
    vi.setSystemTime(AFTER);
    await mount();
    expect(document.getElementById('mp-evb')).not.toBeNull();
    expect(bannerVisible()).toBe(false);
  });
});

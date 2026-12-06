// @vitest-environment jsdom
/**
 * Call-loop (2026-12-04): people who opened a gallery card could not find how to close it, and
 * copying the prompt by hand into ChatGPT/Claude confused them. The card now has a labelled Close
 * button (plus the X, Escape and backdrop), Open in Claude / Open in ChatGPT links that prefill the
 * prompt, and a hint that Mindy must be connected in that AI first (/mcp/setup).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GALLERY_ITEMS } from '@/lib/mcp/gallery';
import { GALLERY_PROMPTS } from '@/lib/mcp/gallery-prompts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = 'resume-capability-statement';
let root: Root;
let el: HTMLDivElement;

async function openCard() {
  window.history.replaceState(null, '', `/mcp/gallery?example=${ID}`);
  const { default: Gallery } = await import('./Gallery');
  el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => {
    root = createRoot(el);
    root.render(<Gallery items={GALLERY_ITEMS} />);
  });
  await act(async () => {});
  await act(async () => {});
  return document.body.querySelector('[role="dialog"]') as HTMLElement | null;
}

describe('/mcp/gallery detail: close and open in your AI', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mi_beta_auth_token', 'abc.def');
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/api/mcp/gallery/prompts') {
        return { ok: true, status: 200, json: async () => ({ signedIn: true, prompts: GALLERY_PROMPTS }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    act(() => root.unmount());
    el.remove();
    window.history.replaceState(null, '', '/mcp/gallery');
  });

  it('shows a visible labelled Close button that closes the card', async () => {
    const dialog = await openCard();
    expect(dialog).toBeTruthy();
    const close = [...dialog!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Close');
    expect(close, 'visible Close button missing').toBeTruthy();
    await act(async () => close!.click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('Escape closes the card', async () => {
    await openCard();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('links Open in Claude and Open in ChatGPT with the prompt prefilled, in a new tab', async () => {
    const dialog = await openCard();
    const q = encodeURIComponent(GALLERY_PROMPTS[ID]);
    const links = [...dialog!.querySelectorAll('a')];
    const claude = links.find((a) => a.textContent?.trim() === 'Open in Claude');
    const gpt = links.find((a) => a.textContent?.trim() === 'Open in ChatGPT');
    expect(claude?.getAttribute('href')).toBe(`https://claude.ai/new?q=${q}`);
    expect(gpt?.getAttribute('href')).toBe(`https://chatgpt.com/?q=${q}`);
    for (const a of [claude!, gpt!]) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toContain('noopener');
    }
    expect(dialog!.textContent).toContain('Copy prompt');
    const setup = links.find((a) => a.getAttribute('href') === '/mcp/setup');
    expect(setup, 'connect-first hint must link /mcp/setup').toBeTruthy();
    expect(dialog!.textContent).toMatch(/connect Mindy in that AI first/i);
  });
});

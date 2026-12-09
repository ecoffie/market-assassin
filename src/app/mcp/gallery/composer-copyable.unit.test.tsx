// @vitest-environment jsdom
/**
 * Call-loop (2026-12-09): on /mcp/gallery a customer tried to highlight the prompt in the animated
 * composer to copy it, and the typing animation erased it while she selected. Another clicked the
 * composer's button expecting it to use the shown prompt, but it only linked to /mcp.
 * The animation now pauses while the composer is hovered, focused or has a selection, and the
 * button opens the starter currently shown in Claude (same claude.ai/new?q= link as the cards).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GALLERY_ITEMS, GALLERY_STARTERS } from '@/lib/mcp/gallery';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let el: HTMLDivElement;

async function render() {
  const { default: Gallery } = await import('./Gallery');
  el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => {
    root = createRoot(el);
    root.render(<Gallery items={GALLERY_ITEMS} />);
  });
  const cmp = document.body.querySelector('.cmp') as HTMLElement;
  return { cmp, text: () => cmp.querySelector('.cmp-text')!.textContent ?? '' };
}

const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const claudeHref = (s: string) => `https://claude.ai/new?q=${encodeURIComponent(s)}`;

describe('/mcp/gallery composer: copyable prompt + Try this in Claude', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2031-01-15T12:00:00Z'));
    localStorage.clear();
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
  });
  afterEach(() => {
    act(() => root.unmount());
    el.remove();
    vi.useRealTimers();
  });

  it('pauses the typing animation while hovered, resumes after', async () => {
    const { cmp, text } = await render();
    await advance(600 + 38 * 10);
    const before = text();
    expect(before.length).toBeGreaterThan(0);
    await act(async () => { cmp.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    await advance(10_000);
    expect(text()).toBe(before);
    await act(async () => { cmp.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
    await advance(2_000);
    expect(text()).not.toBe(before);
  });

  it('pauses the typing animation while focus is inside the composer', async () => {
    const { cmp, text } = await render();
    await advance(600 + 38 * 10);
    const before = text();
    const link = cmp.querySelector('a') as HTMLAnchorElement;
    await act(async () => { link.focus(); });
    await advance(10_000);
    expect(text()).toBe(before);
  });

  it('the button opens the starter currently shown in Claude, in a new tab', async () => {
    const { cmp } = await render();
    const go = () => [...cmp.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Try this in Claude');
    expect(go(), 'Try this in Claude button missing').toBeTruthy();
    expect(go()!.getAttribute('href')).toBe(claudeHref(GALLERY_STARTERS[0]));
    expect(go()!.getAttribute('target')).toBe('_blank');
    expect(go()!.getAttribute('rel')).toContain('noopener');
    // Type, hold, erase the first starter → the second one is now shown.
    await advance(20_000);
    const shown = cmp.querySelector('.cmp-text')!.textContent!.replace(/…$/, '');
    const idx = GALLERY_STARTERS.findIndex((s) => s.startsWith(shown) && shown.length > 0);
    expect(idx).toBeGreaterThan(0);
    expect(go()!.getAttribute('href')).toBe(claudeHref(GALLERY_STARTERS[idx]));
  });
});

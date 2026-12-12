// @vitest-environment jsdom
/**
 * Call-loop (prospect demo 2026-12-02): a new contractor with no company past performance did not
 * know that relevant work done at a past or current job can count, or how to turn a resume into a
 * capability statement. The gallery carries a ready-made example for that, with one plain line that
 * stays consistent with src/lib/proposal/no-past-performance.ts (FAR 15.305(a)(2)(iii): key personnel
 * with relevant experience).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GALLERY_ITEMS, GALLERY_STARTERS } from '@/lib/mcp/gallery';
import { GALLERY_PROMPTS } from '@/lib/mcp/gallery-prompts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Unmount every root a test mounted, so no React work or timer runs after jsdom is torn down
// ("window is not defined" as an unhandled error under parallel load).
const mounted: Root[] = [];
const track = (r: Root) => { mounted.push(r); return r; };
afterEach(async () => {
  const roots = mounted.splice(0);
  await act(async () => { for (const r of roots) r.unmount(); });
  document.body.innerHTML = '';
});

const ID = 'resume-capability-statement';

describe('gallery: capability statement from a resume (no company past performance)', () => {
  it('is a public card with a plain line on counting past-job experience', () => {
    const item = GALLERY_ITEMS.find((i) => i.id === ID);
    expect(item, 'card missing').toBeTruthy();
    expect(item!.category).toBe('win');
    expect(item!.title).toMatch(/resume/i);
    expect(item!.result).toMatch(/no company past performance/i);
    expect(item!.result).toMatch(/past or current job/i);
    expect(item!.result).toMatch(/key people/i);
    // Hedged and sourced, the same rule no-past-performance.ts cites.
    expect(item!.result).toMatch(/may consider/i);
    expect(item!.result).toContain('FAR 15.305(a)(2)(iii)');
    expect(GALLERY_STARTERS.some((s) => /from my resume/i.test(s))).toBe(true);
  });

  it('has a signed-in prompt that never claims past-job work as company contracts', () => {
    const p = GALLERY_PROMPTS[ID];
    expect(p).toMatch(/^Build my capability statement from my resume/);
    expect(p).toMatch(/no company past performance yet/i);
    expect(p).toMatch(/do not claim it as my company's contracts/i);
  });
});

describe('/mcp/gallery (call site): the card opens with its line and prompt', () => {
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

  it('deep link ?example=resume-capability-statement shows the result line and the prompt', async () => {
    window.history.replaceState(null, '', `/mcp/gallery?example=${ID}`);
    const { default: Gallery } = await import('./Gallery');
    const el = document.createElement('div');
    document.body.appendChild(el);
    await act(async () => {
      track(createRoot(el)).render(<Gallery items={GALLERY_ITEMS} />);
    });
    await act(async () => {});
    await act(async () => {});
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-label')).toMatch(/resume/i);
    const text = dialog?.textContent ?? '';
    expect(text).toContain(GALLERY_ITEMS.find((i) => i.id === ID)!.result);
    expect(text).toContain(GALLERY_PROMPTS[ID]);
    window.history.replaceState(null, '', '/mcp/gallery');
  });
});

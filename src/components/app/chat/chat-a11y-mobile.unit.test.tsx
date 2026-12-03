/** @vitest-environment jsdom */
/**
 * Design & Output's mobile/keyboard QA (2026-11-29):
 * B. the open-document header wraps at phone width; Expand and Close are 40px touch targets;
 * C. the Export menu completes the ARIA menu pattern: focus moves in, arrows/Home/End move, Esc closes (and returns
 *    focus) without also closing the document pane, Tab closes;
 * D. NavActionCard has a visible keyboard focus ring.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { GeneratedDownloadChips } from './GeneratedDownloadChips';

vi.mock('@/components/app/authHeaders', () => ({ authedFetch: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FILES = [
  { format: 'pdf', document_id: 'p1', file_name: 'Plan.pdf' },
  { format: 'docx', document_id: 'd1', file_name: 'Plan.docx' },
  { format: 'xlsx', document_id: 'x1', file_name: 'Plan.xlsx' },
];

async function mount() {
  document.body.innerHTML = '';
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<GeneratedDownloadChips email="pro@example.com" files={FILES} />); });
  const toggle = el.querySelector('[data-testid="export-toggle"]') as HTMLButtonElement;
  const key = async (target: Element, k: string) => {
    await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
  };
  return { el, toggle, key, menu: () => el.querySelector('[data-testid="export-menu"]') };
}

describe('C. Export menu keyboard pattern', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('opening moves focus to the first format; arrows, Home and End move between formats (wrapping)', async () => {
    const t = await mount();
    await act(async () => { t.toggle.click(); });
    const items = [...t.el.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    expect(items.map((i) => i.textContent)).toEqual(['PDF', 'Word', 'Excel']);
    expect(document.activeElement).toBe(items[0]);
    await t.key(items[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    await t.key(items[1]!, 'End');
    expect(document.activeElement).toBe(items[2]);
    await t.key(items[2]!, 'ArrowDown');
    expect(document.activeElement).toBe(items[0]);
    await t.key(items[0]!, 'ArrowUp');
    expect(document.activeElement).toBe(items[2]);
    await t.key(items[2]!, 'Home');
    expect(document.activeElement).toBe(items[0]);
    expect(t.menu()?.getAttribute('aria-label')).toBe('Export formats');
    expect(t.toggle.getAttribute('aria-controls')).toBe('export-menu');
  });

  it('Esc closes the menu, returns focus to Export, and does NOT reach the document pane\'s Esc handler', async () => {
    const t = await mount();
    const paneEsc = vi.fn();
    window.addEventListener('keydown', paneEsc);
    await act(async () => { t.toggle.click(); });
    await t.key(document.activeElement!, 'Escape');
    expect(t.menu()).toBeNull();
    expect(document.activeElement).toBe(t.toggle);
    expect(paneEsc).not.toHaveBeenCalled();
    window.removeEventListener('keydown', paneEsc);
  });

  it('ArrowDown on the closed Export button opens the menu; Tab closes it', async () => {
    const t = await mount();
    t.toggle.focus();
    await t.key(t.toggle, 'ArrowDown');
    expect(t.menu()).not.toBeNull();
    await t.key(document.activeElement!, 'Tab');
    expect(t.menu()).toBeNull();
  });
});

describe('B and D: layout and focus classes (source-checked; the 390px render is in the PR screenshots)', () => {
  const src = (f: string) => readFileSync(path.resolve(__dirname, f), 'utf8');

  it('the document header wraps, the title takes its own row on phones, and Expand/Close are 40px targets', () => {
    const p = src('ChatReportPreview.tsx');
    expect(p).toMatch(/<header className="flex flex-wrap items-center[^"]*"/);
    expect(p).toMatch(/className="min-w-0 basis-full sm:basis-0 sm:flex-1"/);
    expect(p).toMatch(/data-testid="chat-report-controls"/);
    for (const id of ['chat-report-toggle', 'chat-document-close']) {
      const block = p.slice(p.lastIndexOf('className=', p.indexOf(`data-testid="${id}"`)), p.indexOf(`data-testid="${id}"`));
      expect(block).toMatch(/min-h-\[40px\] min-w-\[40px\]/);
      expect(block).toMatch(/focus-visible:ring-2/);
    }
  });

  it('NavActionCard shows a dark-theme focus-visible ring', () => {
    expect(src('NavActionCard.tsx')).toMatch(/focus-visible:ring-2 focus-visible:ring-purple-300\/80 focus-visible:ring-offset-2 focus-visible:ring-offset-ground/);
  });
});

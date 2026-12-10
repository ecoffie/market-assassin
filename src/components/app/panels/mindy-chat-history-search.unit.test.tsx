// @vitest-environment jsdom
/**
 * /app Ask Mindy history: a "Search chats" box at the top of the History list filters the user's own loaded
 * conversations by title (case-insensitive), across Pinned and Recents. No match says "No chats match".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

type S = { id: string; title: string; message_count: number; updated_at: string; pinned_at: string | null };
let sessions: S[] = [];

vi.mock('../authHeaders', () => ({
  authedFetch: vi.fn(async (url: string) => {
    if (url.includes('sessionId=')) return { ok: true, status: 200, json: async () => ({ success: true, messages: [] }) };
    if (url.startsWith('/api/app/chat-sessions')) return { ok: true, status: 200, json: async () => ({ success: true, sessions }) };
    return { ok: true, status: 200, json: async () => ({ success: true, sessions: [], suggestions: [] }) };
  }),
}));
vi.mock('../UpgradeModal', () => ({ UpgradeModal: () => null }));

import MindyChatPanel from './MindyChatPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const rowTitles = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-testid="chat-history-row"]')].map((r) => r.querySelector('span')?.textContent);
const searchBox = (el: HTMLElement) => el.querySelector('input[aria-label="Search chats"]') as HTMLInputElement | null;

async function mount(): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MindyChatPanel email="pro@example.com" tier="pro" />); });
  await tick();
  return el;
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  sessionStorage.clear(); localStorage.clear();
  document.body.innerHTML = '';
  Element.prototype.scrollIntoView = () => {};
  // Fixed far-future dates (no clock dependence).
  sessions = [
    { id: 'a', title: 'Navy cyber recompetes', message_count: 4, updated_at: '2031-03-03T00:00:00Z', pinned_at: null },
    { id: 'b', title: 'VA IT forecast', message_count: 2, updated_at: '2031-03-01T00:00:00Z', pinned_at: '2031-03-02T00:00:00Z' },
    { id: 'c', title: 'SBA 8(a) basics', message_count: 2, updated_at: '2031-03-02T00:00:00Z', pinned_at: null },
    { id: 'd', title: 'NAVSEA cyber support', message_count: 2, updated_at: '2031-02-01T00:00:00Z', pinned_at: '2031-03-04T00:00:00Z' },
  ];
});

describe('Ask Mindy history search', () => {
  it('shows a Search chats box above the list', async () => {
    const el = await mount();
    expect(searchBox(el)).not.toBeNull();
    expect(rowTitles(el)).toHaveLength(4);
  });

  it('filtering by a word shows only matching conversations, in Pinned and Recents, case-insensitive', async () => {
    const el = await mount();
    await type(searchBox(el)!, 'CYBER');
    expect(rowTitles(el).sort()).toEqual(['NAVSEA cyber support', 'Navy cyber recompetes']);
    await type(searchBox(el)!, 'forecast');
    expect(rowTitles(el)).toEqual(['VA IT forecast']);
  });

  it('says "No chats match" when nothing matches, and clearing the box brings everything back', async () => {
    const el = await mount();
    await type(searchBox(el)!, 'dla fuel');
    expect(rowTitles(el)).toHaveLength(0);
    expect(el.textContent).toContain('No chats match');
    await type(searchBox(el)!, '');
    expect(rowTitles(el)).toHaveLength(4);
    expect(el.textContent).not.toContain('No chats match');
  });

  it('a search reaches conversations hidden behind Show more and inside a collapsed section', async () => {
    sessions = Array.from({ length: 14 }, (_, i) => ({
      id: `r${i}`, title: i === 13 ? 'Old Army logistics question' : `Chat ${i}`, message_count: 2,
      updated_at: new Date(Date.UTC(2031, 0, 30) - i * 3600_000).toISOString(), pinned_at: null,
    }));
    localStorage.setItem('mindy_chat_history_sections_v1', JSON.stringify({ recents: true }));
    const el = await mount();
    expect(rowTitles(el)).not.toContain('Old Army logistics question');
    await type(searchBox(el)!, 'army');
    expect(rowTitles(el)).toEqual(['Old Army logistics question']);
  });
});

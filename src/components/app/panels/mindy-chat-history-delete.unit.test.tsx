// @vitest-environment jsdom
/**
 * /app Ask Mindy history: deleting a conversation is permanent, so the × asks first ("Delete this conversation?
 * Delete / Cancel"), the same step as the Map's Ask Mindy history. And a failed delete (non-2xx or network error)
 * keeps the row and says so; it never looks deleted when nothing was deleted.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const deletes: Array<Record<string, unknown>> = [];
let deleteResult: 'ok' | 'http500' | 'throw' = 'ok';
vi.mock('../authHeaders', () => ({
  authedFetch: vi.fn(async (url: string, _email?: string, init?: { method?: string; body?: string }) => {
    if (url === '/api/app/chat-sessions' && init?.method === 'DELETE') {
      deletes.push(JSON.parse(init.body || '{}'));
      if (deleteResult === 'throw') throw new Error('network');
      if (deleteResult === 'http500') return { ok: false, status: 500, json: async () => ({ success: false }) };
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }
    if (url.startsWith('/api/app/chat-sessions')) {
      return { ok: true, status: 200, json: async () => ({ success: true, sessions: [
        { id: 'sess-a', title: 'Navy cyber recompetes', message_count: 4, updated_at: '2025-01-02T00:00:00Z' },
        { id: 'sess-b', title: 'VA IT forecast', message_count: 2, updated_at: '2025-01-01T00:00:00Z' },
      ] }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, sessions: [], suggestions: [] }) };
  }),
}));
vi.mock('../UpgradeModal', () => ({ UpgradeModal: () => null }));

import MindyChatPanel from './MindyChatPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const rowTitles = (el: HTMLElement) => [...el.querySelectorAll('[data-testid="chat-history-row"]')].map((r) => r.querySelector('span')?.textContent);
const xFor = (el: HTMLElement, title: string) => {
  const row = [...el.querySelectorAll('[data-testid="chat-history-row"]')].find((r) => r.textContent?.includes(title))!;
  return row.querySelector('button[aria-label="Delete conversation"]') as HTMLButtonElement;
};

async function mount(): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MindyChatPanel email="pro@example.com" tier="pro" />); });
  await tick();
  return el;
}

beforeEach(() => { deletes.length = 0; deleteResult = 'ok'; sessionStorage.clear(); document.body.innerHTML = ''; Element.prototype.scrollIntoView = () => {}; });

describe('/app Ask Mindy history delete', () => {
  it('× asks first; Cancel deletes nothing and keeps the row', async () => {
    const el = await mount();
    expect(rowTitles(el)).toEqual(['Navy cyber recompetes', 'VA IT forecast']);
    await act(async () => { xFor(el, 'Navy cyber recompetes').click(); });
    expect(el.querySelector('[data-testid="chat-history-confirm"]')?.textContent).toContain('Delete this conversation?');
    expect(deletes).toEqual([]); // one click on × deletes nothing
    await act(async () => { (el.querySelector('[data-testid="chat-history-delete-no"]') as HTMLButtonElement).click(); });
    await tick();
    expect(el.querySelector('[data-testid="chat-history-confirm"]')).toBeNull();
    expect(deletes).toEqual([]);
    expect(rowTitles(el)).toEqual(['Navy cyber recompetes', 'VA IT forecast']);
  });

  it('Delete sends one DELETE for that conversation and removes only that row once the server says ok', async () => {
    const el = await mount();
    await act(async () => { xFor(el, 'Navy cyber recompetes').click(); });
    await act(async () => { (el.querySelector('[data-testid="chat-history-delete-yes"]') as HTMLButtonElement).click(); });
    await tick();
    expect(deletes).toEqual([{ email: 'pro@example.com', sessionId: 'sess-a' }]);
    expect(rowTitles(el)).toEqual(['VA IT forecast']);
  });

  it.each(['http500', 'throw'] as const)('a failed delete (%s) keeps the row and says it could not delete', async (mode) => {
    deleteResult = mode;
    const el = await mount();
    await act(async () => { xFor(el, 'VA IT forecast').click(); });
    await act(async () => { (el.querySelector('[data-testid="chat-history-delete-yes"]') as HTMLButtonElement).click(); });
    await tick();
    expect(deletes).toHaveLength(1);
    expect(rowTitles(el)).toEqual(['Navy cyber recompetes', 'VA IT forecast']); // nothing was deleted, so nothing disappears
    expect(el.querySelector('[role="alert"]')?.textContent).toBe("Couldn't delete. Try again.");
    const yes = el.querySelector('[data-testid="chat-history-delete-yes"]') as HTMLButtonElement;
    expect(yes.disabled).toBe(false); // can try again
  });
});

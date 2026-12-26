// @vitest-environment jsdom
/**
 * The /welcome "ask" door opens Mindy chat with the question in the box (src/lib/welcome/ask-first.ts). The real chat
 * panel is rendered: the sentence fills the composer, nothing is sent for the customer, and it is read once.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const calls: string[] = [];
vi.mock('../authHeaders', () => ({
  authedFetch: vi.fn(async (url: string) => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => ({ success: true, sessions: [], suggestions: [] }) };
  }),
}));
vi.mock('../UpgradeModal', () => ({ UpgradeModal: () => null }));

import MindyChatPanel from './MindyChatPanel';
import { ASK_FIRST_QUESTION, CHAT_DRAFT_KEY } from '@/lib/welcome/ask-first';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MindyChatPanel email="new@example.com" tier="free" />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
  return { el, root };
}

beforeEach(() => {
  calls.length = 0; sessionStorage.clear(); document.body.innerHTML = ''; Element.prototype.scrollIntoView = () => {};
});

describe('chat opened from the /welcome question', () => {
  it('the sentence is in the box and has not been sent', async () => {
    sessionStorage.setItem(CHAT_DRAFT_KEY, ASK_FIRST_QUESTION);
    const { el } = await mount();
    expect(el.querySelector('textarea')!.value).toBe('What can I bid on right now?');
    expect(calls).not.toContain('/api/app/chat');
    expect(sessionStorage.getItem(CHAT_DRAFT_KEY)).toBeNull();
  });

  it('read once: a reload leaves the box empty; no draft, empty as before', async () => {
    sessionStorage.setItem(CHAT_DRAFT_KEY, ASK_FIRST_QUESTION);
    const first = await mount();
    await act(async () => first.root.unmount());
    const { el } = await mount();
    expect(el.querySelector('textarea')!.value).toBe('');
  });
});

// @vitest-environment jsdom
/**
 * A finished signup lands on /app?panel=chat with one question left in the box (signup-landing.ts). The real chat
 * panel is rendered: the question fills the composer, nothing is sent for the customer, and it is read once.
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
import { CHAT_DRAFT_KEY } from '@/lib/onboarding/signup-landing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const Q = 'What can I bid on right now under NAICS 541512?';

async function mount() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MindyChatPanel email="trial@example.com" tier="pro" />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
  return { el, root };
}

beforeEach(() => {
  calls.length = 0; sessionStorage.clear(); document.body.innerHTML = ''; Element.prototype.scrollIntoView = () => {};
});

describe('signup lands on one question in the box', () => {
  it('the question fills the composer and is not sent', async () => {
    sessionStorage.setItem(CHAT_DRAFT_KEY, Q);
    const { el } = await mount();
    expect(el.querySelector('textarea')!.value).toBe(Q);
    expect(calls).not.toContain('/api/app/chat');
    expect(sessionStorage.getItem(CHAT_DRAFT_KEY)).toBeNull();
  });

  it('read once: a remount (reload) leaves the box empty', async () => {
    sessionStorage.setItem(CHAT_DRAFT_KEY, Q);
    const first = await mount();
    await act(async () => first.root.unmount());
    const { el } = await mount();
    expect(el.querySelector('textarea')!.value).toBe('');
  });

  it('no draft: the box is empty as before', async () => {
    const { el } = await mount();
    expect(el.querySelector('textarea')!.value).toBe('');
  });
});

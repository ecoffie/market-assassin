// @vitest-environment jsdom
/**
 * /app Ask Mindy history: two collapsible sections, Pinned (only when something is pinned, newest pin first)
 * and Recents (unpinned, newest first, 10 then "Show more (N)"). Collapse state persists per section. The pin
 * button PATCHes and moves the row at once; a failed PATCH moves it back and says so.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

type S = { id: string; title: string; message_count: number; updated_at: string; pinned_at: string | null };
let sessions: S[] = [];
const patches: Array<Record<string, unknown>> = [];
let patchResult: 'ok' | 'http500' | 'throw' | 'pin_limit' = 'ok';
// When set, PATCH waits for this promise before answering (to observe the pending state).
let patchGate: Promise<void> | null = null;
// List GETs: count them, and optionally hold the Nth one until listGate resolves.
let listCalls = 0;
let holdListCall = 0;
let listGate: Promise<void> | null = null;

vi.mock('../authHeaders', () => ({
  authedFetch: vi.fn(async (url: string, _email?: string, init?: { method?: string; body?: string }) => {
    if (url === '/api/app/chat-sessions' && init?.method === 'PATCH') {
      const body = JSON.parse(init.body || '{}');
      patches.push(body);
      if (patchGate) await patchGate;
      if (patchResult === 'pin_limit') return { ok: false, status: 409, json: async () => ({ error: 'pin_limit', message: 'You can pin up to 20 conversations. Unpin one first.' }) };
      if (patchResult === 'throw') throw new Error('network');
      if (patchResult === 'http500') return { ok: false, status: 500, json: async () => ({ error: 'down' }) };
      const row = sessions.find((s) => s.id === body.sessionId)!;
      return { ok: true, status: 200, json: async () => ({ success: true, session: { ...row, pinned_at: body.pinned ? '2024-12-05T12:00:00Z' : null } }) };
    }
    if (url === '/api/app/chat') {
      const enc = new TextEncoder();
      return { ok: true, status: 200, body: new ReadableStream({ start(c) { c.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'token', content: 'Ok.' })}\n\n`)); c.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`)); c.close(); } }), json: async () => ({}) };
    }
    if (url.startsWith('/api/app/chat-sessions')) {
      listCalls += 1;
      const snapshot = sessions; // what the server held when this GET started
      if (holdListCall === listCalls && listGate) await listGate;
      return { ok: true, status: 200, json: async () => ({ success: true, sessions: snapshot }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, sessions: [], suggestions: [] }) };
  }),
}));
vi.mock('../UpgradeModal', () => ({ UpgradeModal: () => null }));

import MindyChatPanel from './MindyChatPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const titlesIn = (el: HTMLElement, section: 'pinned' | 'recents') =>
  [...el.querySelectorAll(`[data-testid="chat-history-${section}"] [data-testid="chat-history-row"]`)].map((r) => r.querySelector('span')?.textContent);
const header = (el: HTMLElement, section: 'pinned' | 'recents') =>
  el.querySelector(`[data-testid="chat-history-section-${section}"]`) as HTMLButtonElement | null;
const pinBtn = (el: HTMLElement, title: string) => {
  const row = [...el.querySelectorAll('[data-testid="chat-history-row"]')].find((r) => r.querySelector('span')?.textContent === title)!;
  return row.querySelector('button[aria-label="Pin conversation"], button[aria-label="Unpin conversation"]') as HTMLButtonElement;
};

function recents(n: number): S[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `r${i}`, title: `Chat ${i}`, message_count: 2,
    updated_at: new Date(Date.UTC(2024, 10, 30) - i * 3600_000).toISOString(), pinned_at: null,
  }));
}

async function mount(): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MindyChatPanel email="pro@example.com" tier="pro" />); });
  await tick();
  return el;
}

beforeEach(() => {
  patches.length = 0; patchResult = 'ok'; patchGate = null; listCalls = 0; holdListCall = 0; listGate = null;
  sessionStorage.clear(); localStorage.clear();
  document.body.innerHTML = '';
  Element.prototype.scrollIntoView = () => {};
  sessions = [
    { id: 'a', title: 'Navy cyber recompetes', message_count: 4, updated_at: '2024-12-03T00:00:00Z', pinned_at: null },
    { id: 'b', title: 'VA IT forecast', message_count: 2, updated_at: '2024-12-01T00:00:00Z', pinned_at: '2024-12-02T00:00:00Z' },
    { id: 'c', title: 'SBA 8(a) basics', message_count: 2, updated_at: '2024-12-02T00:00:00Z', pinned_at: null },
    { id: 'd', title: 'DLA fuel', message_count: 2, updated_at: '2024-11-01T00:00:00Z', pinned_at: '2024-12-04T00:00:00Z' },
  ];
});

describe('/app Ask Mindy history: Pinned and Recents', () => {
  it('splits pinned (newest pin first) from recents (newest first)', async () => {
    const el = await mount();
    expect(titlesIn(el, 'pinned')).toEqual(['DLA fuel', 'VA IT forecast']);
    expect(titlesIn(el, 'recents')).toEqual(['Navy cyber recompetes', 'SBA 8(a) basics']);
    expect(header(el, 'pinned')?.getAttribute('aria-expanded')).toBe('true');
    expect(header(el, 'recents')?.textContent).toContain('Recents');
  });

  it('hides the Pinned section when nothing is pinned', async () => {
    sessions = sessions.map((s) => ({ ...s, pinned_at: null }));
    const el = await mount();
    expect(header(el, 'pinned')).toBeNull();
    expect(titlesIn(el, 'recents')).toHaveLength(4);
  });

  it('shows 10 recents, then "Show more (N)" reveals the rest', async () => {
    sessions = recents(14);
    const el = await mount();
    expect(titlesIn(el, 'recents')).toHaveLength(10);
    const more = el.querySelector('[data-testid="chat-history-show-more"]') as HTMLButtonElement;
    expect(more.textContent).toBe('Show more (4)');
    await act(async () => { more.click(); });
    expect(titlesIn(el, 'recents')).toHaveLength(14);
    expect(el.querySelector('[data-testid="chat-history-show-more"]')).toBeNull();
  });

  it('collapsing a section hides its rows and persists across a remount', async () => {
    const el = await mount();
    await act(async () => { header(el, 'recents')!.click(); });
    expect(header(el, 'recents')!.getAttribute('aria-expanded')).toBe('false');
    expect(titlesIn(el, 'recents')).toEqual([]);
    expect(titlesIn(el, 'pinned')).toEqual(['DLA fuel', 'VA IT forecast']);
    expect(JSON.parse(localStorage.getItem('mindy_chat_history_sections_v1') || '{}')).toEqual({ pinned: false, recents: true });

    document.body.innerHTML = '';
    const again = await mount();
    expect(header(again, 'recents')!.getAttribute('aria-expanded')).toBe('false');
    expect(titlesIn(again, 'recents')).toEqual([]);
  });

  it('pin sends a PATCH and moves the row into Pinned', async () => {
    const el = await mount();
    await act(async () => { pinBtn(el, 'Navy cyber recompetes').click(); });
    await tick();
    expect(patches).toEqual([{ email: 'pro@example.com', sessionId: 'a', pinned: true }]);
    expect(titlesIn(el, 'pinned')).toContain('Navy cyber recompetes');
    expect(titlesIn(el, 'recents')).toEqual(['SBA 8(a) basics']);
    expect(pinBtn(el, 'Navy cyber recompetes').getAttribute('aria-label')).toBe('Unpin conversation');
  });

  it('unpin sends pinned:false and moves the row back to Recents', async () => {
    const el = await mount();
    await act(async () => { pinBtn(el, 'VA IT forecast').click(); });
    await tick();
    expect(patches).toEqual([{ email: 'pro@example.com', sessionId: 'b', pinned: false }]);
    expect(titlesIn(el, 'pinned')).toEqual(['DLA fuel']);
    expect(titlesIn(el, 'recents')).toEqual(['Navy cyber recompetes', 'SBA 8(a) basics', 'VA IT forecast']);
  });

  it.each(['http500', 'throw'] as const)('a failed pin (%s) puts the row back and says so', async (mode) => {
    patchResult = mode;
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(patches).toHaveLength(1);
    expect(titlesIn(el, 'recents')).toEqual(['Navy cyber recompetes', 'SBA 8(a) basics']);
    expect(titlesIn(el, 'pinned')).toEqual(['DLA fuel', 'VA IT forecast']);
    expect(el.querySelector('[data-testid="chat-history-pin-error"]')?.textContent).toBe("Couldn't pin. Try again.");
  });

  it('the row\'s pin control is inert while its PATCH is pending (no pin -> unpin race)', async () => {
    let release!: () => void;
    patchGate = new Promise<void>((r) => { release = r; });
    const el = await mount();
    await act(async () => { pinBtn(el, 'Navy cyber recompetes').click(); });
    // Moved optimistically, but the (now "Unpin") control is disabled until the PATCH settles.
    const pending = pinBtn(el, 'Navy cyber recompetes');
    expect(pending.getAttribute('aria-label')).toBe('Unpin conversation');
    expect(pending.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { pending.click(); });
    expect(patches).toHaveLength(1); // the second click did nothing
    await act(async () => { release(); });
    await tick();
    const settled = pinBtn(el, 'Navy cyber recompetes');
    expect(settled.getAttribute('aria-disabled')).toBeNull();
    expect(titlesIn(el, 'pinned')).toContain('Navy cyber recompetes');
  });

  it('at the 20-pin limit the row goes back and the server\'s message shows inline', async () => {
    patchResult = 'pin_limit';
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(titlesIn(el, 'recents')).toEqual(['Navy cyber recompetes', 'SBA 8(a) basics']);
    expect(el.querySelector('[data-testid="chat-history-pin-error"]')?.textContent).toBe('You can pin up to 20 conversations. Unpin one first.');
  });

  it('a list GET that started before a pin and answers after it does not move the row back', async () => {
    let release!: () => void;
    listGate = new Promise<void>((r) => { release = r; });
    holdListCall = 2; // mount fires two list GETs; the second is held in flight
    const el = await mount();
    expect(listCalls).toBeGreaterThanOrEqual(2);
    await act(async () => { pinBtn(el, 'Navy cyber recompetes').click(); });
    await tick();
    expect(titlesIn(el, 'pinned')).toContain('Navy cyber recompetes');
    await act(async () => { release(); });
    await tick();
    // The held GET carries the pre-pin snapshot (unpinned); the confirmed pin wins.
    expect(titlesIn(el, 'pinned')).toContain('Navy cyber recompetes');
    expect(titlesIn(el, 'recents')).toEqual(['SBA 8(a) basics']);
  });

  it('pin and delete controls are visible by default (touch) and hover-revealed only where hover exists', async () => {
    const el = await mount();
    for (const btn of [pinBtn(el, 'Navy cyber recompetes'), el.querySelector('button[aria-label="Delete conversation"]') as HTMLButtonElement]) {
      const cls = btn.className.split(/\s+/);
      expect(cls).toContain('opacity-100');
      expect(cls).not.toContain('opacity-0');
      expect(cls).toContain('[@media(hover:hover)]:opacity-0');
      expect(cls).toContain('[@media(hover:hover)]:group-hover:opacity-100');
    }
  });

  it('latest request wins: an older GET landing after a newer one cannot move a confirmed pin back', async () => {
    let releaseOld!: () => void;
    listGate = new Promise<void>((r) => { releaseOld = r; });
    holdListCall = 2; // GET-1: started at mount, before the pin, held in flight
    const el = await mount();
    await act(async () => { pinBtn(el, 'Navy cyber recompetes').click(); });
    await tick();
    expect(patches).toEqual([{ email: 'pro@example.com', sessionId: 'a', pinned: true }]);
    // The server now holds the pin; GET-2 starts after the PATCH confirmed and answers first.
    sessions = sessions.map((s) => (s.id === 'a' ? { ...s, pinned_at: '2024-12-05T12:00:00Z' } : s));
    const callsBefore = listCalls;
    const ta = el.querySelector('textarea')!;
    const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setVal.call(ta, 'What is 8(a)?'); ta.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(listCalls).toBeGreaterThan(callsBefore); // GET-2 ran and resolved
    expect(titlesIn(el, 'pinned')).toContain('Navy cyber recompetes');
    // GET-1 finally lands with the pre-pin snapshot: it is older than GET-2, so it is dropped.
    await act(async () => { releaseOld(); });
    await tick();
    expect(titlesIn(el, 'pinned')).toContain('Navy cyber recompetes');
    expect(titlesIn(el, 'recents')).not.toContain('Navy cyber recompetes');
  });
});

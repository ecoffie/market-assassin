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
// 'throw_after_commit': the server applies the pin, then the response is lost (network error).
// 'gateway504_after_commit': the server applies the pin, then a gateway answers 504 with a non-JSON page.
let patchResult: 'ok' | 'http500' | 'throw' | 'pin_limit' | 'throw_after_commit' | 'gateway504_after_commit' = 'ok';
const deletes: string[] = [];
const openedSessionIds: string[] = [];
// When set, PATCH waits for this promise before answering (to observe the pending state).
let patchGate: Promise<void> | null = null;
// Per-call PATCH outcomes (consumed in order; patchResult once empty), and a gate on the Nth PATCH only.
let patchQueue: Array<typeof patchResult> = [];
let holdPatchCall = 0;
let patchCallGate: Promise<void> | null = null;
// List GETs: count them, and optionally hold the Nth one until listGate resolves.
let listCalls = 0;
let holdListCall = 0;
let listGate: Promise<void> | null = null;

vi.mock('../authHeaders', () => ({
  authedFetch: vi.fn(async (url: string, _email?: string, init?: { method?: string; body?: string }) => {
    if (url === '/api/app/chat-sessions' && init?.method === 'PATCH') {
      const body = JSON.parse(init.body || '{}');
      patches.push(body);
      const call = patches.length;
      const result = patchQueue.length ? patchQueue.shift()! : patchResult;
      if (patchGate) await patchGate;
      if (holdPatchCall === call && patchCallGate) await patchCallGate;
      if (result === 'pin_limit') return { ok: false, status: 409, json: async () => ({ error: 'pin_limit', message: 'You can pin up to 20 conversations. Unpin one first.' }) };
      if (result === 'throw') throw new Error('network');
      if (result === 'throw_after_commit') {
        sessions = sessions.map((s) => (s.id === body.sessionId ? { ...s, pinned_at: body.pinned ? '2024-12-05T12:00:00Z' : null } : s));
        throw new Error('network');
      }
      if (result === 'gateway504_after_commit') {
        sessions = sessions.map((s) => (s.id === body.sessionId ? { ...s, pinned_at: body.pinned ? '2024-12-05T12:00:00Z' : null } : s));
        return { ok: false, status: 504, json: async () => { throw new SyntaxError('Unexpected token <'); } };
      }
      if (result === 'http500') return { ok: false, status: 500, json: async () => ({ error: 'down' }) };
      // A successful PATCH persists, so a later list GET sees it (the server really holds the new state).
      sessions = sessions.map((s) => (s.id === body.sessionId ? { ...s, pinned_at: body.pinned ? '2024-12-05T12:00:00Z' : null } : s));
      const row = sessions.find((s) => s.id === body.sessionId)!;
      return { ok: true, status: 200, json: async () => ({ success: true, session: { ...row } }) };
    }
    if (url === '/api/app/chat') {
      const enc = new TextEncoder();
      return { ok: true, status: 200, body: new ReadableStream({ start(c) { c.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'token', content: 'Ok.' })}\n\n`)); c.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`)); c.close(); } }), json: async () => ({}) };
    }
    if (url === '/api/app/chat-sessions' && init?.method === 'DELETE') {
      const body = JSON.parse(init.body || '{}');
      deletes.push(body.sessionId);
      sessions = sessions.filter((s) => s.id !== body.sessionId);
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }
    if (url.includes('sessionId=')) {
      openedSessionIds.push(new URL(url, 'https://x').searchParams.get('sessionId') || '');
      return { ok: true, status: 200, json: async () => ({ success: true, messages: [] }) };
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
// #3025 P1-2: the live region is append-only; each result is its own entry, so a newer one never replaces an unspoken one.
const announcements = (el: HTMLElement) => [...el.querySelectorAll('[data-testid="chat-history-status-item"]')].map((n) => n.textContent);
const lastAnnouncement = (el: HTMLElement) => announcements(el).at(-1) ?? '';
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
  patches.length = 0; deletes.length = 0; openedSessionIds.length = 0; patchResult = 'ok'; patchGate = null; patchQueue = []; holdPatchCall = 0; patchCallGate = null; listCalls = 0; holdListCall = 0; listGate = null;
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
    expect(patches).toHaveLength(mode === 'throw' ? 2 : 1); // an ambiguous (thrown) PATCH is retried once
    expect(titlesIn(el, 'recents')).toEqual(['Navy cyber recompetes', 'SBA 8(a) basics']);
    expect(titlesIn(el, 'pinned')).toEqual(['DLA fuel', 'VA IT forecast']);
    // A thrown PATCH may have committed, so it is "unconfirmed", never "failed".
    expect(el.querySelector('[data-testid="chat-history-pin-error"]')?.textContent).toBe(mode === 'throw' ? "Couldn't confirm. Try again." : "Couldn't pin. Try again.");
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

  it('the conversation title is a real button: Tab reaches it and activating it opens the conversation', async () => {
    const el = await mount();
    const row = [...el.querySelectorAll('[data-testid="chat-history-row"]')].find((r) => r.querySelector('span')?.textContent === 'SBA 8(a) basics')!;
    const open = row.querySelector('[data-testid="chat-history-open"]') as HTMLButtonElement;
    expect(open.tagName).toBe('BUTTON');
    expect(open.getAttribute('type')).toBe('button');
    open.focus();
    expect(document.activeElement).toBe(open);
    await act(async () => { open.click(); });
    await tick();
    expect(openedSessionIds).toEqual(['c']);
  });

  it('keyboard focus follows a pinned row into Pinned (the control remounts there)', async () => {
    const el = await mount();
    const btn = pinBtn(el, 'Navy cyber recompetes');
    btn.focus();
    await act(async () => { btn.click(); });
    await tick();
    expect(titlesIn(el, 'pinned')).toContain('Navy cyber recompetes');
    expect(document.activeElement).toBe(pinBtn(el, 'Navy cyber recompetes'));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Unpin conversation');
  });

  it('pinning into a COLLAPSED Pinned section moves focus to the Pinned header, not <body>', async () => {
    const el = await mount();
    await act(async () => { header(el, 'pinned')!.click(); });
    const btn = pinBtn(el, 'Navy cyber recompetes');
    btn.focus();
    await act(async () => { btn.click(); });
    await tick();
    expect(document.activeElement).toBe(header(el, 'pinned'));
  });

  it('a failed pin is announced from the live region even when the row lands in a collapsed section', async () => {
    let release!: () => void;
    patchGate = new Promise<void>((r) => { release = r; });
    patchResult = 'http500';
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); }); // moves to Pinned, PATCH pending
    await act(async () => { header(el, 'recents')!.click(); });        // collapse where it will return
    await act(async () => { release(); });
    await tick();
    expect(el.querySelector('[data-testid="chat-history-pin-error"]')).toBeNull(); // row hidden in collapsed Recents
    const status = el.querySelector('[data-testid="chat-history-status"]')!;
    expect(status.getAttribute('role')).toBe('log');
    expect(status.getAttribute('aria-relevant')).toBe('additions');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.closest('[data-testid="chat-history-row"]')).toBeNull();
    expect(lastAnnouncement(el)).toBe("Couldn't pin SBA 8(a) basics. Try again.");
  });

  it('a successful pin is announced', async () => {
    const el = await mount();
    await act(async () => { pinBtn(el, 'Navy cyber recompetes').click(); });
    await tick();
    expect(lastAnnouncement(el)).toBe('Pinned Navy cyber recompetes.');
  });

  it('a list GET that started before a delete and answers after it does not bring the deleted row back', async () => {
    let release!: () => void;
    listGate = new Promise<void>((r) => { release = r; });
    holdListCall = 2; // GET-2 holds the pre-delete snapshot
    const el = await mount();
    const row = [...el.querySelectorAll('[data-testid="chat-history-row"]')].find((r) => r.querySelector('span')?.textContent === 'SBA 8(a) basics')!;
    await act(async () => { (row.querySelector('button[aria-label="Delete conversation"]') as HTMLButtonElement).click(); });
    await act(async () => { (el.querySelector('[data-testid="chat-history-delete-yes"]') as HTMLButtonElement).click(); });
    await tick();
    expect(deletes).toEqual(['c']);
    expect(titlesIn(el, 'recents')).toEqual(['Navy cyber recompetes']);
    await act(async () => { release(); });
    await tick();
    expect(titlesIn(el, 'recents')).toEqual(['Navy cyber recompetes']);
  });

  it('a definite refusal (HTTP 500) does not re-fetch the list', async () => {
    patchResult = 'http500';
    const el = await mount();
    const before = listCalls;
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(listCalls).toBe(before);
  });

  it('a lost PATCH response is retried once: a pin that DID commit shows as pinned, with no error (no list re-read)', async () => {
    patchQueue = ['throw_after_commit', 'ok'];
    const el = await mount();
    const before = listCalls;
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(patches).toHaveLength(2);
    expect(patches[1]).toEqual(patches[0]); // the SAME request: setting a pin state is idempotent
    expect(listCalls).toBe(before);
    expect(titlesIn(el, 'pinned')).toContain('SBA 8(a) basics');
    expect(lastAnnouncement(el)).toBe('Pinned SBA 8(a) basics.');
  });

  it('a gateway 504 is ambiguous: the PATCH is retried, never reported as a failure when it went through', async () => {
    patchQueue = ['gateway504_after_commit', 'ok'];
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(patches).toHaveLength(2);
    expect(titlesIn(el, 'pinned')).toContain('SBA 8(a) basics');
    expect(el.querySelector('[data-testid="chat-history-pin-error"]')).toBeNull();
  });

  it('first PATCH committed but lost, retry refused (JSON 500): unconfirmed, and the refresh shows it pinned', async () => {
    patchQueue = ['throw_after_commit', 'http500'];
    const el = await mount();
    const before = listCalls;
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(patches).toHaveLength(2);
    expect(listCalls).toBe(before + 1);                         // refreshed instead of trusting the rollback
    expect(titlesIn(el, 'pinned')).toContain('SBA 8(a) basics'); // the server holds it pinned, so it shows pinned
  });

  it('when the refresh shows the pin DID land, the stale "couldn\'t confirm" is cleared and the real state announced', async () => {
    patchQueue = ['throw_after_commit', 'http500'];
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(titlesIn(el, 'pinned')).toContain('SBA 8(a) basics');
    expect(el.querySelector('[data-testid="chat-history-pin-error"]')).toBeNull();
    expect(lastAnnouncement(el)).toBe('Pinned SBA 8(a) basics.');
  });

  it('a successful retry persists: a later REAL panel refresh keeps the row pinned', async () => {
    // SBA: thrown then ok (pinned). Navy: unconfirmed twice, which makes the panel itself refresh the list.
    patchQueue = ['throw', 'ok', 'throw', 'throw'];
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    const before = listCalls;
    await act(async () => { pinBtn(el, 'Navy cyber recompetes').click(); });
    await tick();
    expect(listCalls).toBe(before + 1);                          // the panel's own refresh ran
    expect(titlesIn(el, 'pinned')).toContain('SBA 8(a) basics');  // and the server still holds SBA pinned
  });

  it('a new attempt started during the refresh is not announced as done from its own optimistic state', async () => {
    patchQueue = ['throw', 'throw', 'http500'];
    const el = await mount();
    let releaseList!: () => void;
    listGate = new Promise<void>((r) => { releaseList = r; });
    holdListCall = listCalls + 1;                                 // hold the refresh after the unconfirmed rollback
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    let releasePatch!: () => void;
    patchCallGate = new Promise<void>((r) => { releasePatch = r; });
    holdPatchCall = 3;                                            // the user's new attempt stays in flight
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await act(async () => { releaseList(); });
    await tick();
    // NOT "Pinned SBA..." before any server confirmation: only the first attempt's result is in the log.
    expect(announcements(el)).toEqual(["Couldn't confirm the change to SBA 8(a) basics. Try again."]);
    await act(async () => { releasePatch(); });
    await tick();
    expect(announcements(el)).toEqual(["Couldn't confirm the change to SBA 8(a) basics. Try again.", "Couldn't pin SBA 8(a) basics. Try again."]);
  });

  it('unconfirmed twice but committed: the refresh moves the row to Pinned and keyboard focus goes with it', async () => {
    patchQueue = ['throw_after_commit', 'throw'];
    const el = await mount();
    let release!: () => void;
    listGate = new Promise<void>((r) => { release = r; });
    holdListCall = listCalls + 1; // hold the refresh that follows the unconfirmed rollback
    const btn = pinBtn(el, 'SBA 8(a) basics');
    btn.focus();
    await act(async () => { btn.click(); });
    await tick();
    expect(titlesIn(el, 'recents')).toContain('SBA 8(a) basics'); // rolled back while unconfirmed
    pinBtn(el, 'SBA 8(a) basics').focus();
    await act(async () => { release(); });
    await tick();
    expect(titlesIn(el, 'pinned')).toContain('SBA 8(a) basics'); // the server holds it pinned
    expect(document.activeElement).toBe(pinBtn(el, 'SBA 8(a) basics'));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Unpin conversation');
  });

  it('ambiguous twice: rolls back, says it could not CONFIRM (not "failed"), and refreshes the list', async () => {
    patchQueue = ['throw', 'throw'];
    const el = await mount();
    const before = listCalls;
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(patches).toHaveLength(2);
    expect(listCalls).toBe(before + 1);
    expect(titlesIn(el, 'recents')).toContain('SBA 8(a) basics');
    expect(lastAnnouncement(el)).toBe("Couldn't confirm the change to SBA 8(a) basics. Try again.");
  });

  it('an ambiguous attempt stays pending through the retry: no early result, no overlapping click', async () => {
    patchQueue = ['throw', 'http500'];
    let release!: () => void;
    patchCallGate = new Promise<void>((r) => { release = r; });
    holdPatchCall = 2; // hold the retry
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    const pending = pinBtn(el, 'SBA 8(a) basics');
    expect(pending.getAttribute('aria-disabled')).toBe('true');
    expect(lastAnnouncement(el)).toBe('');
    await act(async () => { pending.click(); });
    expect(patches).toHaveLength(2); // original + retry, nothing from the click
    await act(async () => { release(); });
    await tick();
    expect(titlesIn(el, 'recents')).toContain('SBA 8(a) basics');
    expect(lastAnnouncement(el)).toBe("Couldn't confirm the change to SBA 8(a) basics. Try again."); // first attempt was ambiguous
    expect(pinBtn(el, 'SBA 8(a) basics').getAttribute('aria-disabled')).toBeNull();
  });

  it('focus is captured when the row MOVES: focusing the pending control mid-request follows it back to Recents', async () => {
    patchQueue = ['http500'];
    let release!: () => void;
    patchCallGate = new Promise<void>((r) => { release = r; });
    holdPatchCall = 1;
    const el = await mount();
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); }); // mouse click: focus is NOT on the row
    expect(document.activeElement).toBe(document.body);
    pinBtn(el, 'SBA 8(a) basics').focus();                              // user tabs to it while the PATCH runs
    await act(async () => { release(); });
    await tick();
    expect(titlesIn(el, 'recents')).toContain('SBA 8(a) basics');
    expect(document.activeElement).toBe(pinBtn(el, 'SBA 8(a) basics'));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Pin conversation');
  });

  it('two identical failures in a row are both announced (each is a new log entry)', async () => {
    patchResult = 'http500';
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    expect(lastAnnouncement(el)).toBe("Couldn't pin SBA 8(a) basics. Try again.");
    let release!: () => void;
    patchGate = new Promise<void>((r) => { release = r; });
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    expect(announcements(el)).toHaveLength(1); // nothing new while the retry runs, and the first result is not wiped
    await act(async () => { release(); });
    await tick();
    expect(announcements(el)).toEqual(["Couldn't pin SBA 8(a) basics. Try again.", "Couldn't pin SBA 8(a) basics. Try again."]);
  });

  it('#3025 P1-2: overlapping results on two rows both reach the live region, in the order they happened', async () => {
    patchQueue = ['ok', 'http500'];
    let release!: () => void;
    patchCallGate = new Promise<void>((r) => { release = r; });
    holdPatchCall = 1; // hold A's PATCH
    const el = await mount();
    await act(async () => { pinBtn(el, 'Navy cyber recompetes').click(); }); // A: pending
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });        // B: fails at once
    await tick();
    expect(announcements(el)).toEqual(["Couldn't pin SBA 8(a) basics. Try again."]);
    await act(async () => { release(); });                                     // A's late success
    await tick();
    expect(announcements(el)).toEqual(["Couldn't pin SBA 8(a) basics. Try again.", 'Pinned Navy cyber recompetes.']);
  });

  it('failures on two different rows announce different strings (each names its conversation)', async () => {
    patchResult = 'http500';
    const el = await mount();
    await act(async () => { pinBtn(el, 'SBA 8(a) basics').click(); });
    await tick();
    const first = lastAnnouncement(el);
    await act(async () => { pinBtn(el, 'Navy cyber recompetes').click(); });
    await tick();
    expect(lastAnnouncement(el)).not.toBe(first);
    expect(lastAnnouncement(el)).toBe("Couldn't pin Navy cyber recompetes. Try again.");
  });
});

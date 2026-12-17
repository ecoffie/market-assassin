// @vitest-environment jsdom
/**
 * Stream-drop recovery for Research Mode in MindyChatPanel:
 * 1. When Safari/iPadOS drops the SSE stream mid-research (error or premature EOF), the panel polls
 *    /api/app/chat-sessions for that session and recovers the answer saved by server `after()`.
 * 2. When recovery finds nothing in time, the error summary records actual elapsed time (not frozen
 *    at the last progress step) and clicking that same session in Recents reloads it instead of
 *    being blocked by `sid === sessionId`.
 * 3. Explicitly clicking Stop does not poll for recovery.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
const enc = new TextEncoder();
const push = async (e: Record<string, unknown>) => {
  await act(async () => {
    ctrl!.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
    await new Promise((r) => setTimeout(r, 10));
  });
};

type SessionMockFn = (url: string) => { success: boolean; sessions?: unknown[]; messages?: unknown[] };
let sessionListData: Array<{ id: string; title: string | null; message_count: number; updated_at: string }> = [];
let sessionMessagesHandler: SessionMockFn = () => ({ success: true, messages: [] });
const sessionFetchUrls: string[] = [];

vi.mock('../authHeaders', () => ({
  authedFetch: vi.fn(async (url: string) => {
    if (url === '/api/app/chat') {
      return {
        ok: true,
        status: 200,
        body: new ReadableStream({ start(c) { ctrl = c; } }),
        json: async () => ({}),
      };
    }
    if (url.startsWith('/api/app/chat-sessions?') && url.includes('sessionId=')) {
      sessionFetchUrls.push(url);
      return { ok: true, status: 200, json: async () => sessionMessagesHandler(url) };
    }
    if (url.startsWith('/api/app/chat-sessions')) {
      return { ok: true, status: 200, json: async () => ({ success: true, sessions: sessionListData }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, suggestions: [] }) };
  }),
}));
vi.mock('../UpgradeModal', () => ({ UpgradeModal: () => null }));
vi.mock('@/lib/chat/research-recovery', async () => {
  const actual = await vi.importActual<typeof import('@/lib/chat/research-recovery')>('@/lib/chat/research-recovery');
  return {
    ...actual,
    pollForRecoveredAnswer: (opts: Parameters<typeof actual.pollForRecoveredAnswer>[0]) =>
      actual.pollForRecoveredAnswer({ ...opts, attempts: 3, intervalMs: 5 }),
  };
});

import MindyChatPanel from './MindyChatPanel';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let clock = 1_000_000;
beforeEach(() => {
  clock = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  sessionStorage.clear();
  document.body.innerHTML = '';
  Element.prototype.scrollIntoView = () => {};
  sessionListData = [];
  sessionMessagesHandler = () => ({ success: true, messages: [] });
  sessionFetchUrls.length = 0;
  ctrl = null;
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function mountAndAsk(prompt = 'Identify Top 25 Buyers & Future Bids for 541613 (NOT ON SAM)'): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<MindyChatPanel email="pro@example.com" tier="pro" />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const ta = el.querySelector('textarea')!;
  const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => { setVal.call(ta, prompt); ta.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return el;
}

describe('Ask Mindy /app: research stream-drop recovery', () => {
  it('recovers the persisted research answer from chat-sessions when the SSE stream drops mid-turn', async () => {
    let pollCount = 0;
    sessionMessagesHandler = () => {
      pollCount++;
      if (pollCount < 2) return { success: true, messages: [] };
      return {
        success: true,
        messages: [
          { id: 'u-db-1', role: 'user', content: 'Identify Top 25 Buyers & Future Bids for 541613 (NOT ON SAM)' },
          {
            id: 'a-db-1',
            role: 'assistant',
            content: 'Top 25 federal buyers for NAICS 541613 outside SAM.gov start with Army Marketing and VA.',
            research_mode: { label: 'Research · Beta' },
          },
        ],
      };
    };

    const el = await mountAndAsk();
    await push({ type: 'session', sessionId: 'sess-541613' });
    await push({ type: 'mode', mode: 'research', beta: true, label: 'Research · Beta' });
    await push({ type: 'progress', message: 'Checking buying offices.' });
    clock += 14_000;
    await push({ type: 'progress', message: 'Checking expiring contracts.' });
    clock += 60_000; // Safari idle drop 60s later

    await act(async () => {
      ctrl!.error(new TypeError('Load failed'));
      await new Promise((r) => setTimeout(r, 60));
    });

    expect(pollCount).toBe(2);
    expect(el.textContent).toContain('Top 25 federal buyers for NAICS 541613 outside SAM.gov');
    expect(el.textContent).not.toContain("Couldn't reach Mindy");
    expect(el.querySelector('[data-testid="research-summary"]')?.textContent).toContain('Researched · 2 steps · 1:14');
  });

  it('also recovers when the stream closes silently without a done or token event', async () => {
    sessionMessagesHandler = () => ({
      success: true,
      messages: [
        { id: 'u-db-1', role: 'user', content: 'Identify Top 25 Buyers' },
        { id: 'a-db-1', role: 'assistant', content: 'Recovered after silent EOF.' },
      ],
    });

    const el = await mountAndAsk('Identify Top 25 Buyers');
    await push({ type: 'session', sessionId: 'sess-eof' });
    await push({ type: 'mode', mode: 'research', beta: true, label: 'Research · Beta' });
    await push({ type: 'progress', message: 'Checking buying offices.' });

    await act(async () => {
      ctrl!.close();
      await new Promise((r) => setTimeout(r, 60));
    });

    expect(el.textContent).toContain('Recovered after silent EOF.');
    expect(el.textContent).not.toContain("Couldn't reach Mindy");
  });

  it('records full elapsed time on failure and lets clicking the active session in Recents reload the saved answer', async () => {
    sessionListData = [
      { id: 'sess-retry', title: 'Identify Top 25 Buyers & Future Bids', message_count: 2, updated_at: '2025-01-15T11:42:00Z' },
    ];
    let allowSaved = false;
    sessionMessagesHandler = () => {
      if (!allowSaved) return { success: true, messages: [] };
      return {
        success: true,
        messages: [
          { id: 'u-db-1', role: 'user', content: 'Identify Top 25 Buyers & Future Bids for 541613 (NOT ON SAM)' },
          { id: 'a-db-1', role: 'assistant', content: 'Loaded from Recents after server after() finished.' },
        ],
      };
    };

    const el = await mountAndAsk();
    await push({ type: 'session', sessionId: 'sess-retry' });
    await push({ type: 'mode', mode: 'research', beta: true, label: 'Research · Beta' });
    await push({ type: 'progress', message: 'Checking buying offices.' });
    clock += 14_000;
    await push({ type: 'progress', message: 'Checking agency forecasts.' });
    clock += 60_000;

    await act(async () => {
      ctrl!.error(new TypeError('Load failed'));
      await new Promise((r) => setTimeout(r, 80));
    });

    // Polling exhausted: shows connection_failed AND elapsed reflects 1:14, not frozen 0:14.
    expect(el.textContent).toContain("Couldn't reach Mindy. Check your connection and try again.");
    expect(el.querySelector('[data-testid="research-summary"]')?.textContent).toContain('Researched · 2 steps · 1:14');

    // Now the server finishes saving via after(); clicking the SAME session in Recents must reload it.
    allowSaved = true;
    const recentRow = Array.from(el.querySelectorAll('span')).find((s) => s.textContent?.includes('Identify Top 25 Buyers'))!;
    expect(recentRow).toBeTruthy();
    await act(async () => {
      recentRow.click();
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(el.textContent).toContain('Loaded from Recents after server after() finished.');
    expect(el.textContent).not.toContain("Couldn't reach Mindy");
  });

  it('does not poll for recovery when the user clicks Stop', async () => {
    sessionMessagesHandler = () => ({
      success: true,
      messages: [
        { id: 'u-db-1', role: 'user', content: 'q' },
        { id: 'a-db-1', role: 'assistant', content: 'Should not appear after Stop.' },
      ],
    });

    const el = await mountAndAsk();
    await push({ type: 'session', sessionId: 'sess-stop' });
    await push({ type: 'mode', mode: 'research', beta: true, label: 'Research · Beta' });
    await push({ type: 'progress', message: 'Checking buying offices.' });

    const stopBtn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Stop');
    expect(stopBtn).toBeTruthy();
    await act(async () => {
      stopBtn!.click();
      ctrl!.error(new DOMException('Aborted', 'AbortError'));
      await new Promise((r) => setTimeout(r, 60));
    });

    expect(sessionFetchUrls).toHaveLength(0);
    expect(el.textContent).not.toContain('Should not appear after Stop.');
  });
});

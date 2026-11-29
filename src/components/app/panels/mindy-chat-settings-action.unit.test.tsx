// @vitest-environment jsdom
/**
 * Phase B through the real /app chat panel: a settings.* action becomes the confirm card under the answer, and
 * nothing is written until the customer clicks it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

let sse: string[] = [];
const urls: string[] = [];
const bodies: Array<Record<string, unknown>> = [];
const posts: Array<Record<string, unknown>> = [];
vi.mock('../authHeaders', () => ({
  authedFetch: vi.fn(async (url: string, _email?: string, init?: { body?: string }) => {
    urls.push(url);
    if (url === '/api/app/chat' && init?.body) bodies.push(JSON.parse(init.body));
    if (url === '/api/app/chat') {
      const enc = new TextEncoder();
      return { ok: true, status: 200, body: new ReadableStream({ start(c) { for (const l of sse) c.enqueue(enc.encode(`data: ${l}\n\n`)); c.close(); } }), json: async () => ({}) };
    }
    if (url === '/api/alerts/preferences' && init?.body) { posts.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ success: true }) }; }
    if (url.startsWith('/api/alerts/preferences')) return { ok: true, status: 200, json: async () => ({ success: true, data: { alertsEnabled: true, frequency: 'daily', briefingsEnabled: true, briefingFrequency: 'daily' } }) };
    return { ok: true, status: 200, json: async () => ({ success: true, sessions: [], suggestions: [] }) };
  }),
}));
vi.mock('../UpgradeModal', () => ({ UpgradeModal: () => null }));
vi.mock('../activeWorkspace', async (orig) => ({ ...(await orig<typeof import('../activeWorkspace')>()), activeWorkspaceFor: () => null }));

import MindyChatPanel from './MindyChatPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function ask(onPanelChange?: (panel: string, ctx?: Record<string, unknown>) => void): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MindyChatPanel email="pro@example.com" tier="pro" onPanelChange={onPanelChange as never} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const ta = el.querySelector('textarea')!;
  const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => { setVal.call(ta, 'Federal market profile for RBA'); ta.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  return el;
}


beforeEach(() => { urls.length = 0; bodies.length = 0; posts.length = 0; sessionStorage.clear(); document.body.innerHTML = ''; Element.prototype.scrollIntoView = () => {}; });

describe('MindyChatPanel: settings confirm card (Phase B)', () => {
  it('settings.set_alerts renders the confirm line and "Change"; the click writes only the frequency', async () => {
    sse = [
      JSON.stringify({ type: 'token', content: 'Click Change to switch your alerts to weekly.' }),
      JSON.stringify({ type: 'action', id: 's1', name: 'settings.set_alerts', args: { frequency: 'weekly' }, needs_confirm: true }),
      JSON.stringify({ type: 'done' }),
    ];
    const el = await ask(vi.fn());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(el.querySelector('[data-testid="settings-action-line"]')?.textContent).toBe('Alerts: daily → weekly');
    const btn = el.querySelector('[data-testid="settings-action-confirm"]') as HTMLButtonElement;
    expect(btn.textContent).toBe('Change');
    expect(posts).toEqual([]);
    expect(el.querySelector('[data-testid="nav-action"]')).toBeNull();
    await act(async () => { btn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(posts).toEqual([{ email: 'pro@example.com', frequency: 'weekly' }]);
  });

  it('an invalid or unconfirmed settings action renders nothing', async () => {
    sse = [
      JSON.stringify({ type: 'token', content: 'Hmm.' }),
      JSON.stringify({ type: 'action', id: 's1', name: 'settings.set_alerts', args: { frequency: 'hourly' }, needs_confirm: true }),
      JSON.stringify({ type: 'action', id: 's2', name: 'settings.stop_emails', args: { scope: 'all' } }),
      JSON.stringify({ type: 'done' }),
    ];
    const el = await ask(vi.fn());
    expect(el.querySelector('[data-testid="settings-action"]')).toBeNull();
    expect(posts).toEqual([]);
  });
});

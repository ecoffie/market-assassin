// @vitest-environment jsdom
/**
 * Phase C through the real /app chat panel: pursuits.* / opportunities.save actions become confirm cards under the
 * answer, nothing is written until the click, and the click calls the route the page button uses.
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
    if (url === '/api/app/mindy-actions' && init?.body) { posts.push({ url, ...JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ ok: true, message: 'Added to My Pursuits.' }) }; }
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


const P = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
beforeEach(() => { urls.length = 0; bodies.length = 0; posts.length = 0; sessionStorage.clear(); document.body.innerHTML = ''; Element.prototype.scrollIntoView = () => {}; });

describe('MindyChatPanel: record confirm cards (Phase C)', () => {
  it('"Not now" writes nothing and announces nothing', async () => {
    sse = [
      JSON.stringify({ type: 'token', content: 'Click Move to put it in Bidding.' }),
      JSON.stringify({ type: 'action', id: 'r2', name: 'pursuits.set_stage', args: { pursuit_id: P, stage: 'bidding' }, needs_confirm: true }),
      JSON.stringify({ type: 'done' }),
    ];
    const changed = vi.fn();
    window.addEventListener('mindy:records-changed', changed);
    const el = await ask(vi.fn());
    expect((el.querySelector('[data-testid="record-action-confirm"]') as HTMLButtonElement).textContent).toBe('Move');
    await act(async () => { (el.querySelector('[data-testid="record-action-dismiss"]') as HTMLButtonElement).click(); });
    expect(posts).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="record-action"]')?.getAttribute('data-state')).toBe('dismissed');
    expect(el.querySelector('[data-testid="record-action-confirm"]')).toBeNull();
    window.removeEventListener('mindy:records-changed', changed);
  });

  it('pursuits.add renders "Add"; the click posts the confirmed write to mindy-actions and shows the route line', async () => {
    sse = [
      JSON.stringify({ type: 'token', content: 'Click Add to put it in My Pursuits.' }),
      JSON.stringify({ type: 'action', id: 'r1', name: 'pursuits.add', args: { kind: 'opportunity', notice_id: 'abc123def' }, needs_confirm: true }),
      JSON.stringify({ type: 'done' }),
    ];
    const changed = vi.fn();
    window.addEventListener('mindy:records-changed', changed);
    const el = await ask(vi.fn());
    expect(el.querySelector('[data-testid="record-action-line"]')?.textContent).toBe('Add opportunity abc123def to My Pursuits');
    const btn = el.querySelector('[data-testid="record-action-confirm"]') as HTMLButtonElement;
    expect(btn.textContent).toBe('Add');
    expect(posts).toEqual([]);
    await act(async () => { btn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(posts).toEqual([{ url: '/api/app/mindy-actions', email: 'pro@example.com', action_id: 'r1', name: 'add_to_pursuits', args: { kind: 'opportunity', notice_id: 'abc123def' }, confirmed: true }]);
    expect(el.querySelector('[data-testid="record-action"]')?.textContent).toMatch(/Added to My Pursuits\./);
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener('mindy:records-changed', changed);
  });

  it('several record actions render up to three cards; invalid ones (archived stage, bad id) render nothing', async () => {
    sse = [
      JSON.stringify({ type: 'token', content: 'Options.' }),
      JSON.stringify({ type: 'action', id: 'a', name: 'pursuits.set_stage', args: { pursuit_id: P, stage: 'bidding' }, needs_confirm: true }),
      JSON.stringify({ type: 'action', id: 'b', name: 'pursuits.set_stage', args: { pursuit_id: P, stage: 'archived' }, needs_confirm: true }),
      JSON.stringify({ type: 'action', id: 'c', name: 'opportunities.save', args: { notice_id: '<bad>' }, needs_confirm: true }),
      JSON.stringify({ type: 'action', id: 'd', name: 'opportunities.save', args: { notice_id: 'abc123def' }, needs_confirm: true }),
      JSON.stringify({ type: 'done' }),
    ];
    const el = await ask(vi.fn());
    const labels = [...el.querySelectorAll('[data-testid="record-action-confirm"]')].map((b) => b.textContent);
    expect(labels).toEqual(['Move', 'Save']);
    expect(posts).toEqual([]);
  });
});

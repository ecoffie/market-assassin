// @vitest-environment jsdom
/**
 * "Use a file from My Documents" through the real /app chat panel: shown with Attach (Vault uploads on), a pick rides
 * with the question as vaultDocuments, and New chat clears it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const CAP = '11111111-2222-4333-8444-555555555551';
const DOCX = '11111111-1111-4111-8111-111111111111';
const PDF = '11111111-1111-4111-8111-111111111112';
const RICH = '<!doctype html><h2>The read</h2><p>Pathways first</p><table><tr><td>Federal Highway Administration</td></tr></table>';

let sse: string[] = [];
const urls: string[] = [];
const bodies: Array<Record<string, unknown>> = [];
vi.mock('../authHeaders', () => ({
  authedFetch: vi.fn(async (url: string, _email?: string, init?: { body?: string }) => {
    urls.push(url);
    if (url === '/api/app/chat' && init?.body) bodies.push(JSON.parse(init.body));
    if (url.startsWith('/api/app/vault/doc-access')) return { ok: true, status: 200, json: async () => ({ success: true, uploads: true, generate: false }) };
    if (url.startsWith('/api/app/vault?')) return { ok: true, status: 200, json: async () => ({ success: true, documents: [{ id: CAP, original_filename: 'Capability Statement 2026.pdf', doc_class: 'company' }] }) };
    if (url === '/api/app/chat') {
      const enc = new TextEncoder();
      return { ok: true, status: 200, body: new ReadableStream({ start(c) { for (const l of sse) c.enqueue(enc.encode(`data: ${l}\n\n`)); c.close(); } }), json: async () => ({}) };
    }
    if (url.startsWith('/api/app/vault/documents/preview')) {
      return { ok: true, status: 200, json: async () => ({ success: true, html: RICH, title: 'RBA Federal Market Profile', version: 1 }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, sessions: [], suggestions: [] }) };
  }),
}));
vi.mock('../UpgradeModal', () => ({ UpgradeModal: () => null }));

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


beforeEach(() => { urls.length = 0; bodies.length = 0; sessionStorage.clear(); document.body.innerHTML = ''; Element.prototype.scrollIntoView = () => {}; });

describe('MindyChatPanel: Use a file from My Documents', () => {
  it('a picked Vault document is sent with the question as vaultDocuments', async () => {
    sse = [JSON.stringify({ type: 'token', content: 'Read it.' }), JSON.stringify({ type: 'done' })];
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => { root.render(<MindyChatPanel email="pro@example.com" tier="pro" />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const openBtn = el.querySelector('[data-testid="my-documents-open"]') as HTMLButtonElement;
    expect(openBtn).toBeTruthy();
    await act(async () => { openBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    await act(async () => { (el.querySelector('[data-testid="my-documents-item"]') as HTMLButtonElement).click(); });
    const ta = el.querySelector('textarea')!;
    const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setVal.call(ta, 'Summarize my capability statement'); ta.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(bodies[0]?.vaultDocuments).toEqual([CAP]);
  });
});

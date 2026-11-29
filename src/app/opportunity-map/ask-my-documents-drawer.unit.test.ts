/**
 * Map drawer: "Use a file from My Documents" (Eric, 2026-11-28) — the REAL drawer script (ASK_MINDY_JS) in jsdom.
 * Same gate as Attach; the acting scope's Vault documents from GET /api/app/vault; picks ride as vaultDocuments.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TextEncoder as NodeTextEncoder, TextDecoder as NodeTextDecoder } from 'node:util';
import { JSDOM } from 'jsdom';

const MAP = readFileSync(join(__dirname, 'route.ts'), 'utf8');
function drawerScript(): string {
  const a = MAP.indexOf('const ASK_MINDY_JS = `<script>');
  const b = MAP.indexOf('</script>`;', a);
  return MAP.slice(a + 'const ASK_MINDY_JS = `<script>'.length, b).replace(/\\\\/g, '\\');
}
const token = (email: string) => Buffer.from(JSON.stringify({ email, exp: Date.now() + 3_600_000 })).toString('base64').replace(/=+$/, '') + '.sig';

type Reply = { status: number; json: Record<string, unknown> };
const CAP = '11111111-2222-4333-8444-555555555551';
const DOCS = [
  { id: CAP, original_filename: 'Capability Statement 2026.pdf', doc_class: 'company' },
  { id: '11111111-2222-4333-8444-555555555552', original_filename: 'EFS assessment.docx', doc_class: 'generated', version: 2 },
];

function boot(opts: { uploads?: boolean; vault?: Reply } = {}) {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="amkOv"></div><aside id="amk" aria-hidden="true"><div class="amk-hd"><div id="amkCtx"></div><button id="amkX"></button></div>'
    + '<div id="amkBody"></div><div class="amk-foot"><div class="amk-in"><textarea id="amkIn"></textarea><button id="amkSend"></button></div></div></aside></body></html>',
    { url: 'https://getmindy.ai/opportunity-map', runScripts: 'outside-only' },
  );
  const w = dom.window as unknown as Record<string, unknown> & Window & { eval: (s: string) => unknown };
  const store: Record<string, string> = { mi_beta_auth_token: token('pro@example.com') };
  Object.defineProperty(w, 'localStorage', { value: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } } });
  w.TextDecoder = NodeTextDecoder as never;
  w.__mindyViewCtx = () => ({ count: 3, scope: 'all' });
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  const pending: Promise<unknown>[] = [];
  const reply = (r: Reply) => Promise.resolve({ ok: r.status < 300, status: r.status, json: async () => r.json });
  w.fetch = vi.fn((url: string, init: { method?: string; body?: unknown }) => {
    const method = init?.method || 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    let p: Promise<unknown>;
    if (url.startsWith('/api/app/vault/doc-access')) p = reply({ status: 200, json: { success: true, uploads: opts.uploads ?? true, generate: false } });
    else if (url.startsWith('/api/app/vault?')) p = reply(opts.vault ?? { status: 200, json: { success: true, documents: DOCS } });
    else if (url.startsWith('/api/app/chat/documents')) p = reply({ status: 200, json: { success: true, documents: [] } });
    else if (url.startsWith('/api/app/chat/capabilities')) p = reply({ status: 200, json: { success: true, screenshots: false, actions: false, connected_files: false } });
    else if (url.startsWith('/api/app/chat/suggestions')) p = reply({ status: 200, json: { suggestions: [] } });
    else {
      const enc = new NodeTextEncoder();
      const text = ['{"type":"token","content":"ok"}', '{"type":"done"}'].map((e) => `data: ${e}\n\n`).join('');
      p = Promise.resolve({ ok: true, status: 200, body: new ReadableStream({ start(c) { c.enqueue(enc.encode(text)); c.close(); } }), json: async () => ({}) });
    }
    pending.push(p.catch(() => undefined));
    return p;
  }) as never;
  w.eval(drawerScript());
  const settle = async () => { for (let i = 0; i < 10; i++) { await Promise.all(pending); await new Promise((r) => setTimeout(r, 0)); } };
  const doc = w.document;
  const q = (sel: string) => doc.querySelector(sel) as HTMLElement | null;
  const ask = async (text: string) => { (doc.getElementById('amkIn') as HTMLTextAreaElement).value = text; (doc.getElementById('amkSend') as HTMLButtonElement).click(); await settle(); };
  const chatBodies = () => calls.filter((c) => c.url === '/api/app/chat' && c.method === 'POST').map((c) => c.body!);
  const open = async () => { (w as unknown as { openAskMindy: () => void }).openAskMindy(); await settle(); };
  return { w, doc, q, calls, settle, ask, chatBodies, open };
}

describe('Map drawer: Use a file from My Documents', () => {
  it('no control when Vault uploads are off for this account', async () => {
    const t = boot({ uploads: false });
    await t.open();
    expect(t.q('[data-testid="amk-mydocs"]')).toBeNull();
  });

  it('shown next to Attach; nothing is fetched until opened; then the Vault documents are listed', async () => {
    const t = boot();
    await t.open();
    expect(t.q('[data-testid="amk-mydocs-open"]')!.textContent).toBe('My Documents');
    expect(t.calls.some((c) => c.url.startsWith('/api/app/vault?'))).toBe(false);
    t.q('[data-testid="amk-mydocs-open"]')!.click();
    await t.settle();
    const items = t.doc.querySelectorAll('[data-testid="amk-mydocs-item"]');
    expect(items.length).toBe(2);
    expect(items[1].textContent).toContain('Made by Mindy · version 2');
  });

  it('a pick is a chip and rides with the question as vaultDocuments; remove drops it', async () => {
    const t = boot();
    await t.open();
    t.q('[data-testid="amk-mydocs-open"]')!.click();
    await t.settle();
    (t.doc.querySelector('[data-testid="amk-mydocs-item"]') as HTMLButtonElement).click();
    expect(t.q('[data-testid="amk-mydocs-chip"]')!.textContent).toContain('Capability Statement 2026.pdf');
    await t.ask('Summarize my capability statement');
    expect(t.chatBodies()[0].vaultDocuments).toEqual([CAP]);
    (t.q('[data-testid="amk-mydocs-chip"] button') as HTMLButtonElement).click();
    await t.ask('Again');
    expect(t.chatBodies()[1].vaultDocuments).toBeUndefined();
  });

  it('New chat starts without picks', async () => {
    const t = boot();
    await t.open();
    t.q('[data-testid="amk-mydocs-open"]')!.click();
    await t.settle();
    (t.doc.querySelector('[data-testid="amk-mydocs-item"]') as HTMLButtonElement).click();
    await t.ask('First');
    (t.q('[data-testid="amk-new-chat"]') as HTMLButtonElement).click();
    await t.settle();
    expect(t.q('[data-testid="amk-mydocs-chip"]')).toBeNull();
    await t.ask('Fresh');
    expect(t.chatBodies().at(-1)!.vaultDocuments).toBeUndefined();
  });

  it('a refused list says so and links to My Documents (new tab), never the /app chat', async () => {
    const t = boot({ vault: { status: 401, json: { success: false } } });
    await t.open();
    t.q('[data-testid="amk-mydocs-open"]')!.click();
    await t.settle();
    const a = t.q('[data-testid="amk-mydocs-fallback"]') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('/app?panel=vault&section=documents');
    expect(a.getAttribute('target')).toBe('_blank');
  });

  it('ES5, nothing stored in the browser, no timers', () => {
    const js = drawerScript();
    const a = js.indexOf('var amkMyDocs=null');
    const b = js.indexOf('// The capability check must never break the drawer', a);
    const mod = js.slice(a, b);
    expect(mod.length).toBeGreaterThan(500);
    expect(mod).not.toMatch(/localStorage\.setItem|sessionStorage/);
    expect(mod).not.toMatch(/=>|\blet\b|\bconst\b|`/);
    expect(mod).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
  });
});

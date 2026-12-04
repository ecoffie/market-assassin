// @vitest-environment jsdom
/**
 * "Use a file from My Documents" (Eric, 2026-11-28): the acting scope's Vault documents from the existing list route,
 * picked as removable chips. Nothing is fetched until the list opens.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';

const fetchMock = vi.fn();
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOCS = [
  { id: '11111111-2222-4333-8444-555555555551', original_filename: 'Capability Statement 2026.pdf', doc_class: 'company' },
  { id: '11111111-2222-4333-8444-555555555552', original_filename: 'EFS Digital assessment.docx', doc_class: 'generated', version: 2 },
];
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });

async function mount() {
  const { MyDocumentsPicker } = await import('./MyDocumentsPicker');
  const picks: Array<Array<{ id: string; name: string }>> = [];
  function Host() {
    const [p, setP] = useState<Array<{ id: string; name: string }>>([]);
    return <MyDocumentsPicker email="pat@example.com" picked={p} onChange={(n) => { picks.push(n); setP(n); }} />;
  }
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<Host />); });
  const q = (s: string) => el.querySelector(s) as HTMLElement | null;
  const open = async () => { await act(async () => { q('[data-testid="my-documents-open"]')!.click(); }); await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
  return { el, q, open, picks };
}

beforeEach(() => { fetchMock.mockReset(); document.body.innerHTML = ''; });

describe('MyDocumentsPicker', () => {
  it('fetches nothing until opened; then lists the Vault documents from GET /api/app/vault', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, documents: DOCS }));
    const t = await mount();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(t.q('[data-testid="my-documents-open"]')!.textContent).toContain('Use a file from My Documents');
    await t.open();
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/app/vault?email=pat%40example.com');
    const items = t.el.querySelectorAll('[data-testid="my-documents-item"]');
    expect(items.length).toBe(2);
    expect(items[1].textContent).toContain('Made by Mindy · version 2');
  });

  it('a pick becomes a chip; picking it again adds nothing; the chip removes it', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, documents: DOCS }));
    const t = await mount();
    await t.open();
    await act(async () => { (t.el.querySelector('[data-testid="my-documents-item"]') as HTMLButtonElement).click(); });
    expect(t.picks.at(-1)).toEqual([{ id: DOCS[0].id, name: 'Capability Statement 2026.pdf' }]);
    expect(t.q('[data-testid="my-documents-chip"]')!.textContent).toContain('Capability Statement 2026.pdf');
    await t.open();
    await act(async () => { (t.el.querySelector('[data-testid="my-documents-item"]') as HTMLButtonElement).click(); });
    expect(t.el.querySelectorAll('[data-testid="my-documents-chip"]').length).toBe(1);
    await act(async () => { (t.q('[data-testid="my-documents-chip"] button') as HTMLButtonElement).click(); });
    expect(t.q('[data-testid="my-documents-chip"]')).toBeNull();
  });

  it('an empty Vault says how to add one; a failed list says so plainly', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { success: true, documents: [] }));
    const t = await mount();
    await t.open();
    expect(t.q('[data-testid="my-documents-menu"]')!.textContent).toContain('No documents yet');
    document.body.innerHTML = '';
    fetchMock.mockResolvedValueOnce(json(401, { success: false }));
    const t2 = await mount();
    await t2.open();
    expect(t2.el.textContent).toContain('Your documents could not be loaded');
  });
});

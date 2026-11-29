// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const fetchMock = vi.fn();
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });

async function mount(props: Record<string, unknown> = {}) {
  const { ClientPackageBuilder } = await import('./ClientPackageBuilder');
  const el = document.createElement('div');
  document.body.appendChild(el);
  const onSaved = vi.fn();
  await act(async () => { createRoot(el).render(<ClientPackageBuilder email="coach@example.com" clientName="Example Client LLC" onSaved={onSaved} {...props} />); });
  const q = (s: string) => el.querySelector(s) as HTMLElement | null;
  const type = async (s: string, v: string) => {
    const i = q(s) as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { set.call(i, v); i.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  const click = async (s: string) => { await act(async () => { q(s)!.click(); }); await act(async () => {}); };
  return { el, q, type, click, onSaved };
}

beforeEach(() => { fetchMock.mockReset(); document.body.innerHTML = ''; });

describe('ClientPackageBuilder', () => {
  it('index not saved (200, index null + indexError): says so; never reads as a complete package', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, rows: [{ recipe: 'capability_statement@1', name: 'Capability statement', status: 'built', version: 1 }], index: null, indexError: 'render_failed' }));
    const t = await mount({ defaultUei: 'ZZTEST000001' });
    await t.click('[data-testid="client-package-build"]');
    expect(t.q('[data-testid="client-package-index-error"]')?.textContent).toMatch(/index could not be saved/);
    expect(t.el.textContent).not.toContain('render_failed');
  });

  it('a dropped connection or a server error never claims "Nothing was saved" (sections may already be filed)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 504, json: async () => { throw new Error('not json'); } });
    const t = await mount({ defaultUei: 'ZZTEST000001' });
    await t.click('[data-testid="client-package-build"]');
    expect(t.q('[data-testid="client-package-error"]')?.textContent).toBe('We couldn\u2019t confirm the result. Check this client\u2019s My Documents before building again.');
    fetchMock.mockRejectedValue(new Error('network'));
    await t.click('[data-testid="client-package-build"]');
    expect(t.q('[data-testid="client-package-error"]')?.textContent).not.toMatch(/Nothing was saved/);
  });

  it('nothing is sent until a valid UEI and the click; the POST carries the UEI and agency', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, rows: [] }));
    const t = await mount();
    expect((t.q('[data-testid="client-package-build"]') as HTMLButtonElement).disabled).toBe(true);
    await t.type('[data-testid="client-package-uei"]', 'zztest000001');
    await t.type('[data-testid="client-package-agency"]', 'Department of the Navy');
    expect(fetchMock).not.toHaveBeenCalled();
    await t.click('[data-testid="client-package-build"]');
    const [url, email, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/app/client-package');
    expect(email).toBe('coach@example.com');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ email: 'coach@example.com', uei: 'ZZTEST000001', target_agency: 'Department of the Navy' });
  });

  it('lists every section: built with its version, not built with its reason', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, index: { documentId: 'i1', version: 1 }, rows: [
      { recipe: 'capability_statement@1', name: 'Capability statement', status: 'built', version: 2 },
      { recipe: 'prime_list@0', name: 'Prime list', status: 'not_built', reason: "coming soon: not part of this package yet" },
    ] }));
    const t = await mount({ defaultUei: 'ZZTEST000001' });
    await t.click('[data-testid="client-package-build"]');
    expect(t.q('[data-testid="client-package-result"]')?.textContent).toContain('Example Client LLC: 1 of 2 sections built');
    const rows = t.q('[data-testid="client-package-rows"]')!.textContent!;
    expect(rows).toContain('Capability statement built (version 2)');
    expect(rows).toContain("Prime list not built: coming soon: not part of this package yet");
    expect(t.onSaved).toHaveBeenCalledTimes(1);
    expect(t.q('[data-testid="client-package-index-error"]')).toBeNull();
  });

  it("outside client scope the server's note is shown and nothing is reported as saved", async () => {
    fetchMock.mockResolvedValue(json(409, { success: false, error: 'client_scope_required', note: 'Open the client in Coach Mode first. A client package is filed in that client’s workspace only.' }));
    const t = await mount({ defaultUei: 'ZZTEST000001' });
    await t.click('[data-testid="client-package-build"]');
    expect(t.q('[data-testid="client-package-error"]')?.textContent).toMatch(/Open the client in Coach Mode first/);
    expect(t.onSaved).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const fetchMock = vi.fn();
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
const NOTES = {
  history: 'Award history could not be checked', tailored: false,
  kept: [{ field: 'competencies', text: 'Help desk support for Veterans Affairs.', sources: ['award:B'] }],
  dropped: [{ field: 'competencies', text: 'Trusted by NASA.', reason: 'uncited_agency', detail: 'nasa' }],
  pastPerformance: [], facts: [], before: null, wontDo: ["It doesn't predict wins."], certificationRecords: [],
};

async function mount(props: Record<string, unknown> = {}) {
  const { CapstatRebuild } = await import('./CapstatRebuild');
  const el = document.createElement('div');
  document.body.appendChild(el);
  const onSaved = vi.fn();
  await act(async () => { createRoot(el).render(<CapstatRebuild email="pro@example.com" onSaved={onSaved} {...props} />); });
  const q = (s: string) => el.querySelector(s) as HTMLElement | null;
  const type = async (s: string, v: string) => {
    const input = q(s) as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  const click = async (s: string) => { await act(async () => { q(s)!.click(); }); await act(async () => {}); };
  return { el, q, type, click, onSaved };
}

beforeEach(() => { fetchMock.mockReset(); document.body.innerHTML = ''; });

describe('CapstatRebuild', () => {
  it('nothing is sent until a valid UEI and the click; the POST carries the UEI, agency and document', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, title: 'Example Systems LLC Capability Statement', notes: NOTES }));
    const t = await mount({ documentId: 'doc-1', documentName: 'current.pdf' });
    expect((t.q('[data-testid="capstat-run"]') as HTMLButtonElement).disabled).toBe(true);
    await t.type('[data-testid="capstat-uei"]', 'zztest000001');
    await t.type('[data-testid="capstat-agency"]', 'Department of Veterans Affairs');
    expect(fetchMock).not.toHaveBeenCalled();
    await t.click('[data-testid="capstat-run"]');
    const [url, email, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/app/recipes/capability-statement-rebuild');
    expect(email).toBe('pro@example.com');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ email: 'pro@example.com', uei: 'ZZTEST000001', target_agency: 'Department of Veterans Affairs', document_id: 'doc-1' });
    expect(t.onSaved).toHaveBeenCalledTimes(1);
  });

  it('shows the Rebuild notes: history as unknown (never 0), what was kept, what was removed and why; downloads the notes file', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, title: 'Example Systems LLC Capability Statement', notes: NOTES }));
    const createURL = vi.fn(() => 'blob:x'); const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: createURL, revokeObjectURL: revoke });
    const t = await mount({ defaultUei: 'ZZTEST000001' });
    await t.click('[data-testid="capstat-run"]');
    expect(t.q('[data-testid="capstat-history"]')?.textContent).toBe('Award history could not be checked.');
    expect(t.el.textContent).not.toMatch(/\b0 awards\b/);
    expect(t.q('[data-testid="capstat-kept"]')?.textContent).toContain('Help desk support for Veterans Affairs.');
    expect(t.q('[data-testid="capstat-dropped"]')?.textContent).toContain('named an agency no cited fact names');
    const clicks: string[] = [];
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { clicks.push(this.download); };
    await t.click('[data-testid="capstat-download-notes"]');
    HTMLAnchorElement.prototype.click = orig;
    expect(clicks).toEqual(['Example-Systems-LLC-rebuild-notes.md']);
    expect(createURL).toHaveBeenCalledTimes(1);
  });

  it("a failed run shows the route's note and saves nothing", async () => {
    fetchMock.mockResolvedValue(json(404, { success: false, error: 'entity_not_found', note: 'No SAM registration was found for that UEI.' }));
    const t = await mount({ defaultUei: 'ZZTEST000001' });
    await t.click('[data-testid="capstat-run"]');
    expect(t.q('[data-testid="capstat-error"]')?.textContent).toBe('No SAM registration was found for that UEI.');
    expect(t.onSaved).not.toHaveBeenCalled();
    expect(t.q('[data-testid="capstat-notes"]')).toBeNull();
  });
});

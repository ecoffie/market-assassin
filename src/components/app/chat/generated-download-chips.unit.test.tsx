/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { GeneratedDownloadChips, labelForFormat } from './GeneratedDownloadChips';

const fetchMock = vi.fn();
vi.mock('@/components/app/authHeaders', () => ({
  authedFetch: (...args: unknown[]) => fetchMock(...args),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('labelForFormat', () => {
  it('names common formats for the Export menu', () => {
    expect(labelForFormat('pdf')).toBe('PDF');
    expect(labelForFormat('docx')).toBe('Word');
    expect(labelForFormat('xlsx')).toBe('Excel');
    expect(labelForFormat('csv')).toBe('CSV');
  });
});

describe('GeneratedDownloadChips', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    document.body.innerHTML = '';
  });
  afterEach(() => { document.body.innerHTML = ''; });

  async function mount(files: Array<{ format: string; document_id: string; file_name?: string }>, pdfNote?: string) {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => {
      root.render(<GeneratedDownloadChips email="pro@example.com" files={files} pdfNote={pdfNote} />);
    });
    return el;
  }

  it('shows one Export toggle; formats appear only after open', async () => {
    const el = await mount([
      { format: 'pdf', document_id: 'p1', file_name: 'Strategy.pdf' },
      { format: 'docx', document_id: 'd1', file_name: 'Strategy.docx' },
    ]);
    expect(el.querySelector('[data-testid="export-toggle"]')?.textContent).toMatch(/Export/);
    expect(el.querySelector('[data-testid="download-pdf"]')).toBeNull();
    await act(async () => {
      (el.querySelector('[data-testid="export-toggle"]') as HTMLButtonElement).click();
    });
    expect(el.querySelector('[data-testid="download-pdf"]')?.textContent).toBe('PDF');
    expect(el.querySelector('[data-testid="download-docx"]')?.textContent).toBe('Word');
  });

  it('shows pdf_note when PDF missing', async () => {
    const el = await mount(
      [{ format: 'docx', document_id: 'd1' }],
      'The PDF could not be produced right now; the Word file was saved.',
    );
    expect(el.textContent).toMatch(/PDF could not be produced/);
  });

  function fakeTab() {
    return { closed: false, opener: {} as unknown, close: vi.fn(), location: { replace: vi.fn() } };
  }
  async function exportAs(format: 'pdf' | 'docx', url: string | null) {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(url ? { ok: true, json: async () => ({ url }) } : { ok: false, json: async () => ({ error: 'gone' }) });
    const el = await mount([{ format, document_id: format === 'pdf' ? 'p1' : 'w1' }]);
    await act(async () => { (el.querySelector('[data-testid="export-toggle"]') as HTMLButtonElement).click(); });
    await act(async () => { (el.querySelector(`[data-testid="download-${format}"]`) as HTMLButtonElement).click(); });
    return el;
  }

  it('PDF: a new tab opens inside the click (before the fetch) and receives the signed URL; the page never navigates', async () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true });
    const tab = fakeTab();
    const order: string[] = [];
    const open = vi.spyOn(window, 'open').mockImplementation(() => { order.push('open'); return tab as unknown as Window; });
    fetchMock.mockImplementation(async () => { order.push('fetch'); return { ok: true, json: async () => ({ url: 'https://signed.example/file.pdf' }) }; });
    const el = await mount([{ format: 'pdf', document_id: 'p1' }]);
    await act(async () => { (el.querySelector('[data-testid="export-toggle"]') as HTMLButtonElement).click(); });
    await act(async () => { (el.querySelector('[data-testid="download-pdf"]') as HTMLButtonElement).click(); });
    expect(order).toEqual(['open', 'fetch']);
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(String(fetchMock.mock.calls[0][0])).toContain('id=p1');
    expect(tab.location.replace).toHaveBeenCalledWith('https://signed.example/file.pdf');
    expect(tab.opener).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('Word: same new-tab path, never the app page', async () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true });
    const tab = fakeTab();
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    await exportAs('docx', 'https://signed.example/file.docx');
    expect(tab.location.replace).toHaveBeenCalledWith('https://signed.example/file.docx');
    expect(assign).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('a blocked popup shows a "Download" link that opens in a new tab (still never the app page)', async () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const el = await exportAs('pdf', 'https://signed.example/file.pdf');
    const link = el.querySelector('[data-testid="export-ready"] a') as HTMLAnchorElement;
    expect(link.textContent).toBe('Download PDF');
    expect(link.getAttribute('href')).toBe('https://signed.example/file.pdf');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(assign).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('a failed mint closes the empty tab and says so', async () => {
    const tab = fakeTab();
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    const el = await exportAs('pdf', null);
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toMatch(/could not be downloaded/);
    open.mockRestore();
  });

  it('the component source never navigates the page', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/components/app/chat/GeneratedDownloadChips.tsx', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/window\.location|location\.(assign|href\s*=)/);
  });
});

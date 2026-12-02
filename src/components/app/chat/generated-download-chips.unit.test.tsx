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

  // Production 2026-11-28: the signed URL is an attachment, so assigning it downloads the file and the page stays. A
  // pre-opened tab sent to it after the fetch stayed blank and delivered nothing, so that path is gone.
  async function exportAs(format: 'pdf' | 'docx', url: string | null) {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(url ? { ok: true, json: async () => ({ url }) } : { ok: false, json: async () => ({ error: 'gone' }) });
    const el = await mount([{ format, document_id: format === 'pdf' ? 'p1' : 'w1' }]);
    await act(async () => { (el.querySelector('[data-testid="export-toggle"]') as HTMLButtonElement).click(); });
    await act(async () => { (el.querySelector(`[data-testid="download-${format}"]`) as HTMLButtonElement).click(); });
    return el;
  }

  it.each([['pdf', 'https://signed.example/file.pdf'], ['docx', 'https://signed.example/file.docx']] as const)('%s: mints the signed attachment URL and hands it to the browser; no new tab', async (format, url) => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await exportAs(format, url);
    expect(String(fetchMock.mock.calls[0][0])).toContain(format === 'pdf' ? 'id=p1' : 'id=w1');
    expect(assign).toHaveBeenCalledWith(url);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('a failed mint says so and never navigates', async () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true });
    const el = await exportAs('pdf', null);
    expect(assign).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toMatch(/could not be downloaded/);
  });
});

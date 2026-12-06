// @vitest-environment jsdom
/** The saved-opportunities list re-reads after an Ask Mindy "Save" card, and only for that action. */
import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, saved: [], opportunities: [] }) }));
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => (fetchMock as unknown as (...x: unknown[]) => unknown)(...a) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('SavedOnMapList listens for mindy:records-changed', () => {
  it('opportunities.save re-reads the list; a pursuit change does not', async () => {
    const { default: SavedOnMapList } = await import('./SavedOnMapList');
    const el = document.createElement('div');
    document.body.appendChild(el);
    await act(async () => { createRoot(el).render(<SavedOnMapList email="pro@example.com" />); });
    await act(async () => {});
    const gets = () => fetchMock.mock.calls.filter((c) => String((c as unknown[])[0]).startsWith('/api/opportunities/save?')).length;
    const before = gets();
    await act(async () => { window.dispatchEvent(new CustomEvent('mindy:records-changed', { detail: { name: 'pursuits.add' } })); });
    expect(gets()).toBe(before);
    await act(async () => { window.dispatchEvent(new CustomEvent('mindy:records-changed', { detail: { name: 'opportunities.save' } })); });
    await act(async () => {});
    expect(gets()).toBe(before + 1);
  });
});

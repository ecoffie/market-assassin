// @vitest-environment jsdom
/**
 * A 503 from the award lookup must not read as "not found" (2026-12-24): live USAspending did not answer, so an award
 * cannot be ruled out. When Mindy's weekly copy has the award, the contract panel opens and shows it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('./awards/AwardDetailDrawer', () => ({ default: ({ piid }: { piid?: string }) => <div data-testid="drawer">{piid}</div> }));

import GlobalLookup from './GlobalLookup';

const PIID = '77344421F0104';
const res = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
const FOUND = { state: 'found', award: { awardId: 'CONT_AWD_X', recipientName: 'ACME FEDERAL LLC' }, loaded_at: null, label: 'l', note: null };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

async function search(q: string) {
  act(() => root.render(<GlobalLookup email="u@example.com" />));
  const input = host.querySelector('input')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(input, q); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await flush();
}

describe('GlobalLookup — contract number while USAspending does not answer', () => {
  it('503 with no award anywhere: says USASpending did not answer, never "not found"', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('award-detail')
      ? res(503, { success: false, unavailable: true, error: 'USASpending could not be reached. Try again.', warehouse: { state: 'not_in_warehouse', loaded_at: null } })
      : res(200, { success: false }))));
    await search(PIID);
    expect(document.body.textContent).not.toMatch(/No award or stored solicitation found/);
    expect(document.body.textContent).toMatch(/USASpending didn't answer, so we couldn't check whether "77344421F0104" is an award, and Mindy's weekly copy doesn't have it/);
  });

  it('503 with the award in the weekly copy: opens the contract panel', async () => {
    const f = vi.fn(async (url: string) => (String(url).includes('award-detail')
      ? res(503, { success: false, unavailable: true, warehouse: FOUND })
      : res(200, { success: false })));
    vi.stubGlobal('fetch', f);
    await search(PIID);
    expect(host.querySelector('[data-testid="drawer"]')?.textContent).toBe(PIID);
    expect(f.mock.calls.some((c) => String(c[0]).includes('solicitation-incumbent'))).toBe(false);
  });

  it('a confirmed miss (404) still says not found', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('award-detail') ? res(404, { success: false }) : res(200, { success: false }))));
    await search(PIID);
    expect(document.body.textContent).toMatch(/No award or stored solicitation found for "77344421F0104"/);
  });
});

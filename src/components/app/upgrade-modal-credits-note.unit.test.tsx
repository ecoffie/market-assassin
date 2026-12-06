// @vitest-environment jsdom
/**
 * A credit-pack buyer (credits, no Pro/Team/trial) who hits the web-app upgrade prompt must be told
 * their credits work now through the Mindy connector in Claude or ChatGPT, and that the web app
 * itself needs Pro. Truth from code: a top-up grants credits only (stripe-topup.ts), never a tier;
 * /api/access/check derives the app tier from subscriptions/trials only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { UpgradeModal } from './UpgradeModal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function renderWithBalance(featureId: string, body: unknown, status = 200) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<UpgradeModal featureId={featureId} onClose={() => {}} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null; host = null;
  vi.unstubAllGlobals();
});

const note = (el: HTMLElement) => el.querySelector('[data-testid="upgrade-credits-connector-note"]');

describe('UpgradeModal credits note', () => {
  it('shows a credit holder that credits work in Claude/ChatGPT via /mcp/setup, above the trial button', async () => {
    const el = await renderWithBalance('chat', { success: true, balance: 1000 });
    const n = note(el);
    expect(n).not.toBeNull();
    expect(n!.textContent).toContain('1,000 Mindy credits');
    expect(n!.textContent).toContain('Claude or ChatGPT');
    expect(n!.textContent).toContain('needs Mindy Pro');
    expect(n!.querySelector('a')!.getAttribute('href')).toBe('/mcp/setup');
    const trial = Array.from(el.querySelectorAll('a')).find((a) => a.getAttribute('href') === '/checkout/mindy-pro-monthly')!;
    expect(n!.compareDocumentPosition(trial) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows nothing when the balance is zero, unknown, or the read fails', async () => {
    expect(note(await renderWithBalance('chat', { success: true, balance: 0 }))).toBeNull();
    afterEachCleanup();
    expect(note(await renderWithBalance('chat', { success: true, balance: null }))).toBeNull();
    afterEachCleanup();
    expect(note(await renderWithBalance('chat', { error: 'Not signed in' }, 401))).toBeNull();
  });

  it('does not show on the Teams (My Clients) upsell, which is not a Pro trial', async () => {
    expect(note(await renderWithBalance('coach', { success: true, balance: 1000 }))).toBeNull();
  });
});

function afterEachCleanup() {
  act(() => root?.unmount());
  host?.remove();
  root = null; host = null;
  vi.unstubAllGlobals();
}

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * Settings re-reads when an Ask Mindy card changed the customer's email settings (mindy:settings-saved, source
 * 'ask-mindy'), but never over unsaved edits and never for its own saves.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/account/CreditsConsole', () => ({ default: () => <div data-testid="credits-console" /> }));
vi.mock('@/components/billing/SubscriptionsCard', () => ({ default: () => <div data-testid="subscriptions" /> }));
vi.mock('./TargetingCard', () => ({ default: () => <div data-testid="targeting" /> }));

const EMAIL = 'tabs@example.com';

async function stubFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/app/workspace') {
    return Response.json({
      success: true,
      workspace: { name: 'Test' },
      settings: { display_name: 'Ada' },
      profile: { notification: { naics_codes: ['541511'], keywords: [], agencies: [], aggregated_profile: {} } },
    });
  }
  if (url.pathname === '/api/alerts/preferences') return Response.json({ data: { frequency: 'daily', locationStates: [] } });
  return Response.json({});
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has no layout
  vi.stubGlobal('fetch', vi.fn(stubFetch));
  window.history.replaceState(null, '', '/app?panel=settings&section=credits&tab=billing');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const tabBtn = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.startsWith(label));
const panel = (id: string) => host.querySelector<HTMLElement>(`#settings-tab-${id}`)!;

async function render(section?: 'credits' | 'profile') {
  const { ToastHost } = await import('@/components/app/Toast');
  const { default: UnifiedSettingsPanel } = await import('./UnifiedSettingsPanel');
  await act(async () => { root.render(<ToastHost><UnifiedSettingsPanel email={EMAIL} tier="pro" initialSection={section} /></ToastHost>); });
  for (let i = 0; i < 200 && !tabBtn('Profile'); i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
}

const prefsReads = () => (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) => new URL(String(c[0]), 'http://localhost').pathname === '/api/alerts/preferences').length;
const fire = async (detail: unknown) => {
  await act(async () => { window.dispatchEvent(new CustomEvent('mindy:settings-saved', { detail })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};

describe('Settings refreshes after an Ask Mindy settings card', () => {
  it('re-reads on an ask-mindy change when nothing is unsaved; ignores its own (detail-less) save event', async () => {
    await render('profile');
    const before = prefsReads();
    await fire(undefined);
    expect(prefsReads()).toBe(before);
    await fire({ source: 'ask-mindy' });
    expect(prefsReads()).toBe(before + 1);
  });

  it('never re-reads over unsaved edits', async () => {
    await render('profile');
    const name = panel('profile').querySelector<HTMLInputElement>('input[placeholder="John Doe"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setValue.call(name, 'Grace'); name.dispatchEvent(new Event('input', { bubbles: true })); });
    const before = prefsReads();
    await fire({ source: 'ask-mindy' });
    expect(prefsReads()).toBe(before);
    expect(name.value).toBe('Grace');
  });
});

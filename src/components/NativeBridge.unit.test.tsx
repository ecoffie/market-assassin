// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NativeBridge from './NativeBridge';

const { listeners, getLaunchUrl, completeNativeOAuth } = vi.hoisted(() => ({
  listeners: new Set<(event: { url: string }) => void>(),
  getLaunchUrl: vi.fn(),
  completeNativeOAuth: vi.fn(async () => true),
}));
vi.mock('@capacitor/app', () => ({
  App: {
    getLaunchUrl,
    addListener: async (event: string, handler: (event: { url: string }) => void) => {
      if (event === 'appUrlOpen') listeners.add(handler);
      return { remove: async () => { listeners.delete(handler); } };
    },
  },
}));
vi.mock('@capacitor/browser', () => ({ Browser: { close: vi.fn(async () => {}) } }));
vi.mock('@/lib/native/oauth-pkce', () => ({ completeNativeOAuth }));
vi.mock('@/lib/native/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/native/platform')>(),
  isNativeApp: () => true,
  nativePlatform: () => 'android',
}));

let root: Root;
let host: HTMLElement;

async function renderBridge(element: ReactNode) {
  await act(async () => { root.render(element); });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', webcrypto);
  sessionStorage.clear();
  vi.clearAllMocks();
  getLaunchUrl.mockReset();
  vi.stubEnv('NEXT_PUBLIC_MOBILE_PUSH_PLATFORMS', '');
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.unstubAllGlobals();
  listeners.clear();
  vi.unstubAllEnvs();
});

describe('NativeBridge Android launch', () => {
  it('redeems the initial OAuth return when Android starts the app from a stopped state', async () => {
    getLaunchUrl.mockResolvedValue({ url: 'ai.getmindy.app://auth?code=cold-start&to=%2F' });
    await renderBridge(<NativeBridge />);
    await vi.waitFor(() => expect(completeNativeOAuth).toHaveBeenCalledWith('cold-start'));
  });

  it('redeems the same OAuth return only once when Android delivers both sources', async () => {
    const url = 'ai.getmindy.app://auth?code=duplicate-launch&to=%2F';
    getLaunchUrl.mockImplementation(async () => {
      for (const listener of listeners) listener({ url });
      return { url };
    });
    await renderBridge(<NativeBridge />);
    await vi.waitFor(() => expect(completeNativeOAuth).toHaveBeenCalledWith('duplicate-launch'));
    expect(completeNativeOAuth).toHaveBeenCalledTimes(1);
  });

  it('ignores a consumed launch code in a new WebView document', async () => {
    getLaunchUrl.mockResolvedValue({ url: 'ai.getmindy.app://auth?code=consumed-launch&to=%2F' });
    await renderBridge(<NativeBridge />);
    await vi.waitFor(() => expect(completeNativeOAuth).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(sessionStorage.getItem('mindy.native.oauth-returns')).toMatch(/^[0-9a-f]{64}$/));
    const readCompletion = vi.spyOn(Storage.prototype, 'getItem');

    vi.resetModules();
    const { default: ReloadedBridge } = await import('./NativeBridge');
    await renderBridge(<ReloadedBridge />);
    await vi.waitFor(() => expect(readCompletion).toHaveBeenCalledWith('mindy.native.oauth-returns'));
    readCompletion.mockRestore();
    expect(completeNativeOAuth).toHaveBeenCalledTimes(1);
  });

  it('does not replay a failed cold-start launch URL in a new WebView document', async () => {
    completeNativeOAuth.mockResolvedValueOnce(false);
    getLaunchUrl.mockResolvedValue({ url: 'ai.getmindy.app://auth?code=failed-launch&to=%2F' });
    await renderBridge(<NativeBridge />);
    await vi.waitFor(() => expect(completeNativeOAuth).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(sessionStorage.getItem('mindy.native.oauth-returns')).toMatch(/^[0-9a-f]{64}$/));
    const readCompletion = vi.spyOn(Storage.prototype, 'getItem');

    vi.resetModules();
    const { default: ReloadedBridge } = await import('./NativeBridge');
    await renderBridge(<ReloadedBridge />);
    await vi.waitFor(() => expect(readCompletion).toHaveBeenCalledWith('mindy.native.oauth-returns'));
    readCompletion.mockRestore();
    expect(completeNativeOAuth).toHaveBeenCalledTimes(1);
  });

  it('never carries an injected fragment into the WebView or redeems anything for it', async () => {
    const url = 'ai.getmindy.app://auth?to=%2Fapp%23access_token%3Dattacker%26refresh_token%3Dx';
    getLaunchUrl.mockResolvedValue(null);
    await renderBridge(<NativeBridge />);
    await act(async () => { for (const listener of listeners) listener({ url }); });
    expect(window.location.hash).toBe('');
    expect(completeNativeOAuth).not.toHaveBeenCalled();
  });
});

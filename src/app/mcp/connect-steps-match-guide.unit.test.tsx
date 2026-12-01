// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import McpConsole from './mcp-console';
import McpSetupPage from './setup/page';
import { mpRawHeaderHtml } from '@/lib/public-site/html';

/**
 * The "Connect your AI" menu item went to /mcp, whose Claude tab said
 * "Claude Desktop → Settings → Connectors → Add custom connector" while the beginner guide
 * (/mcp/setup) says Plugins → Connectors tab → Browse plugins → Add. /mcp also had no
 * ChatGPT tab although the menu item promises ChatGPT. A beginner following one page got
 * lost on the other.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const plain = (html: string) =>
  html.replace(/<[^>]+>/g, '').replace(/&rsquo;|&#x27;|’/g, "'").replace(/\s+/g, ' ');

describe('"Connect your AI" menu item', () => {
  it('opens the step-by-step guide, not /mcp', () => {
    const header = mpRawHeaderHtml();
    const link = header.match(/<a[^>]*href="([^"]*)"[^>]*>(?:(?!<\/a>).)*Connect your AI/s);
    expect(link, 'Connect your AI link in the header').not.toBeNull();
    expect(link![1]).toBe('/mcp/setup');
  });
});

describe('/mcp connect card matches the /mcp/setup guide', () => {
  it('shows Claude and ChatGPT tabs (no "Claude Desktop" only tab)', () => {
    const html = renderToStaticMarkup(<McpConsole />);
    const tabs = [...html.matchAll(/role="tab"[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(tabs).toEqual(['Claude', 'ChatGPT', 'Claude Code', 'Cursor', 'Other agent']);
  });

  it('Claude steps follow the guide path and link to /mcp/setup#claude', () => {
    const html = renderToStaticMarkup(<McpConsole />);
    const text = plain(html);
    expect(text).toContain('Claude → Settings → open Plugins, then the Connectors tab.');
    expect(text).toContain('Click Browse plugins, search Mindy, then click Add.');
    expect(text).not.toContain('Claude Desktop → Settings → Connectors');
    expect(html).toContain('href="/mcp/setup#claude"');

    // The guide's own Claude section uses the same menu names.
    const guide = plain(renderToStaticMarkup(<McpSetupPage />));
    expect(guide).toContain('open Plugins, then click the Connectors tab');
    expect(guide).toContain('Browse plugins');
    expect(guide).toContain('Search Mindy, then click Add');
  });

  describe('clicking the ChatGPT tab', () => {
    let host: HTMLDivElement;
    let root: Root;
    beforeEach(() => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 401 }))));
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
    });
    afterEach(() => {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    });

    it('shows the ChatGPT steps and links to /mcp/setup#chatgpt', async () => {
      await act(async () => { root.render(<McpConsole />); });
      const tab = [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent === 'ChatGPT') as HTMLButtonElement;
      expect(tab, 'ChatGPT tab').toBeTruthy();
      await act(async () => { tab.click(); });
      expect(tab.getAttribute('aria-selected')).toBe('true');
      const text = (host.querySelector('#connect')?.textContent ?? '').replace(/\s+/g, ' ');
      expect(text).toContain('ChatGPT → Settings → Security and login → turn on Developer mode.');
      expect(text).toContain('set Authentication to OAuth');
      expect(host.querySelector('#connect a[href="/mcp/setup#chatgpt"]')).not.toBeNull();
    });
  });
});

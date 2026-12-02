/**
 * A new user signed in to Mindy had no in-app way to the step-by-step "connect Mindy to your AI"
 * guide (/mcp/setup), and no way to tell whether the connection worked. The shared account menu
 * (rendered on /app and every map surface) now links straight to the guide and says how to check:
 * ask your AI for your Mindy balance (get_balance costs 0 credits).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACCOUNT_MENU_HTML, accountMenuHtml } from './account-menu';
import { creditsFor } from '@/lib/mcp/tool-registry';

const items = (html: string) =>
  Array.from(html.matchAll(/<a href="([^"]+)"[^>]*role="menuitem"[^>]*>([\s\S]*?)<\/a>/g)).map((m) => ({
    href: m[1],
    raw: m[2],
    text: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  }));

describe('account menu: connect Mindy to your AI', () => {
  for (const [name, html] of [
    ['default menu', ACCOUNT_MENU_HTML],
    ['signed-in /app menu', accountMenuHtml({ email: 'someone@example.com' })],
  ] as const) {
    it(`${name} links once to the step-by-step setup guide with a plain label`, () => {
      const connect = items(html).filter((i) => i.href === '/mcp/setup');
      expect(connect).toHaveLength(1);
      expect(connect[0].text).toContain('Connect Mindy to Claude or ChatGPT');
    });

    it(`${name} says how to check the connection worked`, () => {
      const [connect] = items(html).filter((i) => i.href === '/mcp/setup');
      expect(connect.text).toContain('To check, ask your AI: “What is my Mindy balance?”');
    });

    it(`${name} puts the connect link before the example prompts`, () => {
      const hrefs = items(html).map((i) => i.href);
      expect(hrefs.indexOf('/mcp/setup')).toBeGreaterThan(-1);
      expect(hrefs.indexOf('/mcp/setup')).toBeLessThan(hrefs.indexOf('/mcp/gallery'));
    });
  }

  it('the balance check is free, so suggesting it never costs the user credits', () => {
    expect(creditsFor('get_balance')).toBe(0);
  });

  it('the /app page and the map pages render this shared menu (call sites)', () => {
    const app = readFileSync(join(process.cwd(), 'src/app/app/page.tsx'), 'utf8');
    expect(app).toMatch(/html=\{accountMenuHtml\(\{ email \}\)\}/);
    for (const route of ['vault', 'pursuits', 'reports']) {
      const src = readFileSync(join(process.cwd(), `src/app/opportunity-map/${route}/route.ts`), 'utf8');
      expect(src).toMatch(/\$\{ACCOUNT_MENU_HTML\}/);
    }
  });
});

/**
 * Example prompts (/mcp/gallery) and the 2027 Roadmap (/roadmap) were in the account menu from 2026-11-26
 * until the owner cut the menu to five items (2026-12-03). They stay reachable from the public site's
 * top bar (MP_HEADER_PRODUCT_LINKS, pinned in learn-nav.unit.test.ts). This file pins that they left the menu.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACCOUNT_MENU_HTML, accountMenuHtml } from './account-menu';

describe('account menu: example prompts + 2027 Roadmap are not menu items', () => {
  for (const [name, html] of [
    ['default menu', ACCOUNT_MENU_HTML],
    ['signed-in /app menu', accountMenuHtml({ email: 'someone@example.com' })],
  ] as const) {
    it(`${name} does not link the gallery or the roadmap`, () => {
      expect(html).not.toContain('href="/mcp/gallery"');
      expect(html).not.toContain('href="/roadmap"');
    });
  }

  it('the /app page renders this shared menu (call site)', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/app/page.tsx'), 'utf8');
    expect(src).toMatch(/import \{[^}]*\baccountMenuHtml\b[^}]*\} from '@\/app\/opportunity-map\/account-menu'/);
    expect(src).toMatch(/html=\{accountMenuHtml\(\{ email \}\)\}/);
  });
});

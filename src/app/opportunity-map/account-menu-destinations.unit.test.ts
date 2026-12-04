/**
 * CUTOVER GUARD — Bucket A item 6. The account menu must not send users into the legacy /app panels.
 * (Owner, 2026-12-03: the menu is now five fixed items, including App → /app itself; Pipeline and
 * Proposals are no longer in it. The note below is kept for any future Proposals entry.)
 *
 * ⚠️ "Proposals" DELIBERATELY POINTS AT PURSUITS, NOT AT THE PROPOSAL WORKSPACE.
 *
 * Verified in a real browser 2026-08-23: /opportunity-map/proposal with no ?pursuit= renders a
 * workspace titled "Untitled pursuit" — a proposal editor for a proposal that does not exist.
 * Its loadPursuit() only auto-selects when the user happens to have EXACTLY ONE pursuit
 * (`list.length===1`); with zero or several it mounts an empty shell.
 *
 * So there is no legitimate standalone proposal destination. Pointing the menu there would
 * trade an /app escape for a Maps-native DEAD END, which is not an improvement. The workspace's
 * own back-link reads "Back to Pursuits" — Pursuits IS the parent entry point, and a proposal
 * is reached THROUGH a pursuit.
 *
 * If a real standalone proposal index is ever built, this test is the thing to update — and it
 * should be updated deliberately, with evidence, not because the URL "looks wrong".
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const menu = () => {
  const src = readFileSync(join(process.cwd(), 'src/app/opportunity-map/account-menu.ts'), 'utf8');
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
            .replace(/^([^\n]*?)\/\/.*$/gm, '$1');
};

describe('account menu destinations', () => {
  // Owner, 2026-12-03: Pipeline (My Pursuits) and Proposals left the account menu (five items only).
  // The guard against a pursuit-less proposal workspace still holds for anything this file links to.
  it('never links a pursuit-less proposal workspace', () => {
    const c = menu();
    expect(c).not.toContain('/app?panel=proposals');
    expect(c).not.toContain('href="/opportunity-map/proposal"');
  });

  it('every /app destination in the menu is one of the known bridges', () => {
    // Unique /app references in this file:
    //   • /app — the "App" item (owner, 2026-12-03).
    //   • /app?panel=settings — the ONE Settings (switches in place inside /app).
    //   • /app?panel=settings&section=credits&tab=billing — the header Pro badge / "Add credits" chip
    //     (outside the dropdown, painted by paintPlan).
    //   • /app?next= — the sign-in button's FALLBACK, used only if openSignInModal is absent.
    const appLinks = Array.from(new Set(menu().match(/href="\/app[^"]*"/g) || [])).sort();
    expect(appLinks).toEqual(['href="/app?next="', 'href="/app?panel=settings&section=credits&tab=billing"']);
    // The dropdown items themselves come from ACCOUNT_MENU_ITEMS (pinned in account-menu-items.unit.test.ts).
    expect(menu()).toContain("href: '/app'");
    expect(menu()).toContain("href: '/app?panel=settings'");
  });

  it('no menu item points at the legacy pipeline or proposals panels', () => {
    const c = menu();
    for (const dead of ['panel=pipeline', 'panel=proposals']) {
      expect(c).not.toContain(dead);
    }
  });
});

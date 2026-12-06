// @vitest-environment jsdom
/**
 * QA sweep (2026-11-29): on phones the floating "Get help" button (src/lib/support/help-widget.ts) covered the
 * drawer's bottom actions ("View on USASpending"). While a drawer is open at phone width it is hidden; it
 * returns when the drawer closes, and desktop is unchanged.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAP = readFileSync(join(__dirname, 'route.ts'), 'utf8');
const RULE = '@media(max-width:640px){body:has(.oppdrawer.show) .mhw-btn,body:has(.oppdrawer.show) .mhw-p{display:none!important}}';

describe('the floating help button never covers an open drawer on phones', () => {
  it('the Map stylesheet hides it only while a drawer is open, only at phone width', () => {
    expect(MAP).toContain(RULE);
  });

  it('the selector matches the real drawer markup and the help widget classes', () => {
    expect(MAP).toContain('<aside class="oppdrawer" id="oppDrawer">');
    expect(MAP).toContain(".oppdrawer.show{");
    const widget = readFileSync(join(process.cwd(), 'src/lib/support/help-widget.ts'), 'utf8');
    expect(widget).toContain('.mhw-btn{position:fixed;');
    expect(widget).toContain('.mhw-p{position:fixed;');
  });

  it('jsdom understands the selector: matches with the drawer open, not when closed', () => {
    document.body.innerHTML = '<aside class="oppdrawer" id="oppDrawer"></aside><button class="mhw-btn">Get help</button>';
    const sel = 'body:has(.oppdrawer.show) .mhw-btn';
    expect(document.querySelector(sel)).toBeNull();
    document.getElementById('oppDrawer')!.classList.add('show');
    expect(document.querySelector(sel)?.textContent).toBe('Get help');
  });
});

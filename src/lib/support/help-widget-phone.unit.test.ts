import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// 2026-12-03: on phones the "Get help" pill covered the homepage "or see plans & pricing" link.
describe('Get help button on phones', () => {
  const src = readFileSync('src/lib/support/help-widget.ts', 'utf8');
  it('shrinks to a 48px round icon under 620px and hides the text', () => {
    expect(src).toContain('@media (max-width:620px){.mhw-btn{width:48px;height:48px;padding:0;justify-content:center;gap:0}.mhw-tx{display:none}');
  });
  it('keeps an accessible name when the text is hidden', () => {
    expect(src).toContain('btn.setAttribute("aria-label","Get help")');
    expect(src).toContain('<span class="mhw-tx">Get help</span>');
  });
});

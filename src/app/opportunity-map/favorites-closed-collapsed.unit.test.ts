/**
 * Saved opportunities (/opportunity-map/favorites): the Closed group is a COLLAPSED disclosure
 * (owner, 2026-12-03 — "closed or past due" lives in a separate list, closed by default).
 * The page is emitted client JS, so this pins the emitted source; which rows land in the group is
 * pinned by favorites-grouping.unit.test.ts (a real OPEN row whose deadline already passed).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(__dirname, 'favorites', 'route.ts'), 'utf8');

describe('Saved page — Closed group is collapsed by default', () => {
  it('labels the group "Closed or past due"', () => {
    expect(SRC).toContain("closed:{cls:'closed',title:'Closed or past due'}");
  });

  it('starts collapsed and toggles on click', () => {
    expect(SRC).toContain('var CLOSED_OPEN=false;');
    expect(SRC).toContain('window.toggleClosedGroup=function(){ CLOSED_OPEN=!CLOSED_OPEN; render(); };');
  });

  it('renders a button with aria-expanded + count, and the cards only while open', () => {
    const a = SRC.indexOf("if(k==='closed'){");
    expect(a).toBeGreaterThan(0);
    const block = SRC.slice(a, SRC.indexOf('return;', a));
    expect(block).toContain('aria-expanded="\'+(CLOSED_OPEN?\'true\':\'false\')+\'"');
    expect(block).toContain('onclick="toggleClosedGroup()"');
    expect(block).toContain('<span class="gcount">(\'+b.length+\')</span>');
    expect(block).toContain("(CLOSED_OPEN?'<div class=\"grid\">'+b.map(cardHTML).join('')+'</div>':'')");
  });
});

/**
 * Map search panel, "Saved searches" rows (B's follow-up to #3038): an UNKNOWN per-search count (null) must render
 * distinctly, never like "nothing new". Runs the real inline block sliced from the page source.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const SRC = readFileSync(join(process.cwd(), 'src/app/opportunity-map/route.ts'), 'utf8');
const start = SRC.indexOf('var counts={};', SRC.indexOf("var pBadge=fetch('/api/app/saved-searches?badge=1"));
const end = SRC.indexOf('box.innerHTML=h;', start);
const BLOCK = SRC.slice(start, end).replace(/^\s*if\(!list\.length\)[^\n]*\n/m, '');

function render(perSearch: Array<{ id: string; count: number | null }>) {
  const list = perSearch.map((p) => ({ id: p.id, name: `S-${p.id}` }));
  // eslint-disable-next-line no-new-func
  const fn = new Function('bd', 'list', 'ICON', 'esc', `${BLOCK}; return h;`);
  return fn({ success: true, perSearch }, list, { star: '' }, (x: string) => x) as string;
}

describe('Map watchlist rows: unknown is never "nothing new"', () => {
  it('an unknown search shows a muted "?" with an explanation; known counts and zero are unchanged', () => {
    const h = render([{ id: 'u', count: null }, { id: 'k', count: 3 }, { id: 'z', count: 0 }]);
    const rows = h.split('<button').slice(1);
    expect(rows[0]).toMatch(/class="badge unk"[^>]*>\?<\/b>/);
    expect(rows[0]).toMatch(/Couldn&#39;t check this search/);
    expect(rows[1]).toMatch(/class="badge"[^>]*>3<\/b>/);
    expect(rows[2]).not.toMatch(/badge/);
  });
});

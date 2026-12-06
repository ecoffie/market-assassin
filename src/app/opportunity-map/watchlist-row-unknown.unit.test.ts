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

const esc = (x: string) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);
function render(perSearch: Array<{ id: string; count: number | null }>, opts: { ids?: string[]; badge?: unknown; modes?: Record<string, string> } = {}) {
  const list = (opts.ids ?? perSearch.map((p) => p.id)).map((id) => ({ id, name: `S-${id}`, mode: opts.modes?.[id] }));
  // eslint-disable-next-line no-new-func
  const fn = new Function('bd', 'list', 'ICON', 'esc', `${BLOCK}; return h;`);
  const bd = 'badge' in opts ? opts.badge : { success: true, perSearch };
  return fn(bd, list, { star: '' }, esc) as string;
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

  it('a search MISSING from the badge response, or a failed badge call, is unknown too, never "nothing new"', () => {
    const missing = render([{ id: 'k', count: 2 }], { ids: ['k', 'gone'] }).split('<button').slice(1);
    expect(missing[1]).toMatch(/class="badge unk"/);
    const failed = render([], { ids: ['a', 'b'], badge: null }).split('<button').slice(1);
    expect(failed.every((r) => /class="badge unk"/.test(r))).toBe(true);
  });

  it('a non-open (recompete) search is never counted by the badge route, so it draws nothing \u2014 never a permanent "?"', () => {
    const rows = render([{ id: 'o', count: 2 }], { ids: ['o', 'rc'], modes: { o: 'open', rc: 'recompete' } }).split('<button').slice(1);
    expect(rows[0]).toMatch(/class="badge"[^>]*>2<\/b>/);
    expect(rows[1]).not.toMatch(/badge/);
    const failed = render([], { ids: ['rc'], badge: null, modes: { rc: 'recompete' } }).split('<button').slice(1);
    expect(failed[0]).not.toMatch(/badge/);
  });

  it('saved-search names are still escaped', () => {
    const h = render([], { ids: ['<img src=x>'], badge: { success: true, perSearch: [{ id: '<img src=x>', count: 1 }] } });
    expect(h).not.toContain('<img src=x>');
  });
});

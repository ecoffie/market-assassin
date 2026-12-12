/**
 * #1673: the forecasts page renders an unestablished buyer as a coverage gap, an unknown total as "Count unavailable",
 * and partial coverage with the uncovered buyers named. Never "0 forecasts match" for a measurement Mindy cannot make.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(__dirname, 'route.ts'), 'utf8');
function fn(name: string): string {
  const start = SRC.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = SRC.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (depth === 0) return SRC.slice(start, i + 1); }
  }
  throw new Error('unbalanced');
}

type St = { acc: unknown[]; total: number | null; hasMore?: boolean; coverage?: string | null; gaps?: unknown[] };
function render(st: St) {
  const list = { innerHTML: '' }, countEl = { innerHTML: '' };
  const doc = { getElementById: () => null };
  new Function('document', 'list', 'countEl', 'st', `
    var acc=st.acc, total=st.total, hasMore=!!st.hasMore, coverage=st.coverage||null, gaps=st.gaps||[], offset=0, LIMIT=30;
    function cardHtml(){ return '<div class="card"></div>'; } function load(){}
    ${fn('h')}
    ${fn('render')}
    render();`)(doc, list, countEl, st);
  return { list: list.innerHTML, count: countEl.innerHTML };
}

describe('forecasts page (#1673)', () => {
  it('reads total as unknown when the API sends null, and coverage from discovery', () => {
    expect(SRC).toContain("total=(d.pagination&&typeof d.pagination.total==='number')?d.pagination.total:null;");
    expect(SRC).toContain('coverage=(d.discovery&&d.discovery.coverage)||null;');
    expect(SRC).not.toContain('total=(d.pagination&&d.pagination.total)||0;');
  });

  it('an empty list for an unestablished buyer is a coverage gap, not "No forecasts match"', () => {
    const r = render({ acc: [], total: 0, coverage: 'unestablished' });
    expect(r.list).toContain('No published forecasts for this buyer');
    expect(r.list).toContain('coverage gap, not zero planned buying');
    expect(r.list).not.toContain('No forecasts match');
  });

  it('an empty list with PARTIAL coverage still names the uncovered buyers (Reviewer B, #3258)', () => {
    const r = render({ acc: [], total: 0, coverage: 'partial', gaps: [{ requested: 'NOAA', label: 'National Oceanic and Atmospheric Administration' }, { requested: 'HUD' }] });
    expect(r.list).toContain('No forecasts match');
    expect(r.list).toContain('Not covered: National Oceanic and Atmospheric Administration, HUD');
    expect(r.list).toContain('coverage gap there, not zero planned buying');
    expect(r.list).toContain('data-coverage="partial"');
  });

  it('the .gapnote rule is indented like its neighbours', () => {
    expect(SRC).toContain('\n  .gapnote{color:var(--sub);margin-left:8px}\n');
  });

  it('an empty list for a covered buyer is still "No forecasts match"', () => {
    expect(render({ acc: [], total: 0, coverage: 'ok' }).list).toContain('No forecasts match');
  });

  it('an unknown total reads "Count unavailable", never 0, and Load more follows hasMore', () => {
    const r = render({ acc: [1, 2], total: null, hasMore: true, coverage: 'ok' });
    expect(r.count).toContain('Count unavailable — showing 2');
    expect(r.count).not.toMatch(/<b>0<\/b>/);
    expect(r.list).toContain('id="fmore"');
  });

  it('partial coverage names the uncovered buyers by label', () => {
    const r = render({ acc: [1], total: 1, coverage: 'partial', gaps: [{ requested: 'FAA', label: 'Federal Aviation Administration' }, { requested: 'NOAA' }] });
    expect(r.count).toContain('Not covered: Federal Aviation Administration, NOAA');
  });
});

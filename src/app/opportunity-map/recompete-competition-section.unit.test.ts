/**
 * The recompete drawer's "How the current award was competed" section (Agent 4, 2026-11-28).
 * Executes the REAL rcCompetitionHTML extracted from route.ts against the compact competition fields that
 * #2605 / #2592 return, and pins: offers labelled when they are the parent vehicle's, the set-aside and its
 * source, "Options to" only when the potential end is later than the current end, and unknown never shown
 * as zero.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAP = readFileSync(join(__dirname, 'route.ts'), 'utf8');

function slice(start: string, end: string) {
  const a = MAP.indexOf(start);
  if (a < 0) throw new Error(`marker not found: ${start}`);
  const b = MAP.indexOf(end, a);
  if (b < 0) throw new Error(`end marker not found: ${end}`);
  return MAP.slice(a, b).replace(/\\\\/g, '\\');
}

const SRC = slice('  function rcCompetitionHTML(c){', '  window.__rcCompetitionHTML=rcCompetitionHTML;');
type C = Record<string, unknown>;
const render = new Function(
  'sec', 'empty', 'esc', 'longDate',
  SRC + '\nreturn rcCompetitionHTML;',
)(
  (t: string, inner: string, id: string) => `<section id="${id}"><h>${t}</h>${inner}</section>`,
  (m: string) => `<empty>${m}</empty>`,
  (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
  (d: string) => `D(${d})`,
) as (c: C | null) => string;

const base = { class: 'competed', label: 'Competed · 4 offers', offers: 4, offers_source: 'usaspending_award', set_aside: 'SDVOSB', set_aside_source: 'usaspending_award', current_end: '2026-09-30', potential_end: '2029-09-30' };

describe('recompete drawer: how the current award was competed', () => {
  it('shows offers, set-aside and options remaining from the award record', () => {
    const h = render(base);
    expect(h).toContain('How the current award was competed');
    expect(h).toContain('Offers received</div><div class="bf-v">4</div>');
    expect(h).toContain('Set-aside on the award</div><div class="bf-v">SDVOSB</div>');
    expect(h).toContain('Current period ends</div><div class="bf-v">D(2026-09-30)</div>');
    expect(h).toContain('Options to</div><div class="bf-v">D(2029-09-30)</div>');
    expect(h.indexOf('Current period ends')).toBeLessThan(h.indexOf('Options to'));
    expect(h).toContain('From the USASpending award record.');
  });

  it('labels offers and set-aside read from the parent vehicle', () => {
    const h = render({ ...base, offers_source: 'usaspending_parent_idv', set_aside_source: 'usaspending_parent_idv' });
    expect(h).toContain('4 (on the parent vehicle, not this order)');
    expect(h).toContain('SDVOSB (from the parent vehicle)');
  });

  it('unknown is never zero: missing offers / set-aside say "Not reported"', () => {
    const h = render({ ...base, offers: null, set_aside: null });
    expect(h).toContain('Offers received</div><div class="bf-v">Not reported on the award record');
    expect(h).toContain('Set-aside on the award</div><div class="bf-v">Not reported on the award record');
    expect(h).not.toMatch(/bf-v">0</);
  });

  it('no options remaining: shows the potential end without claiming options', () => {
    const h = render({ ...base, potential_end: '2026-09-30' });
    expect(h).not.toContain('Options to');
    expect(h).toContain('Potential end</div><div class="bf-v">D(2026-09-30) (no options left)');
    expect(h).not.toContain('Current period ends');
  });

  it('nothing on the record: one honest line, no table', () => {
    const h = render({ class: 'unknown', label: '', offers: null, offers_source: null, set_aside: null, set_aside_source: null, current_end: null, potential_end: null });
    expect(h).toContain('<empty>Competition isn’t reported on this award’s USASpending record.</empty>');
    expect(h).not.toContain('bf-grid');
    expect(render(null)).toBe('');
  });

  it('is wired: a slot after the contract history, loaded when the drawer paints, stale responses ignored', () => {
    expect(MAP).toContain("+ histSec\n      + '<div id=\"rcCompBox\"></div>'");
    expect(MAP).toContain('    loadRecompeteCompetition(o); // offers, set-aside on the record, options remaining');
    const loader = slice('  function loadRecompeteCompetition(o){', '  function paintRecompeteDrawer(o){');
    expect(loader).toContain("fetch('/api/app/recompete-competition?id='");
    expect(loader).toContain("if(String(window.__recompeteOpenedId||'')!==want){ return; }");
    expect(loader).toMatch(/catch\(function\(\)\{[^}]*innerHTML=''/);
  });

  it('the section source is plain ES5', () => {
    expect(SRC + slice('  function loadRecompeteCompetition(o){', '  function paintRecompeteDrawer(o){')).not.toMatch(/=>|\blet\s|\bconst\s|`/);
  });
});

/**
 * #1701 (client): an unknown unplaced total (null) stays unknown in the horizon part, and the aggregation then counts
 * only the rows actually listed: TOTAL adds the listed rows, and "not shown on map" subtracts the same rows, so nothing
 * is dropped or double-counted. Presentation only: no change to fetchView, rounds, counts=0 pans or boot.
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
const partFrom = new Function(`
  function horizonCount(d){ return { total: typeof d.totalForFilters==='number'?d.totalForFilters:null, state: 'ok', gaps: [] }; }
  function toRow(p){ return p; } function unplacedToRow(u){ return u; }
  ${fn('_partFrom')}
  return _partFrom;`)() as (m: string, dv: Record<string, unknown>, tt: unknown) => Record<string, unknown>;
const truthOf = new Function(`${fn('_truthOf')}\n  return _truthOf;`)() as (d: Record<string, unknown>) => Record<string, unknown>;

// The two aggregation expressions, as written in the client.
const listedSubtract = (p: { unplacedTotal: number | null; unplaced: unknown[] }) =>
  (typeof p.unplacedTotal === 'number' ? p.unplacedTotal : (p.unplaced ? p.unplaced.length : 0));
const listedAdd = (p: { unplacedTotal: number | null; unplaced: unknown[] }) =>
  (typeof p.unplacedTotal === 'number' && p.unplacedTotal ? p.unplacedTotal : p.unplaced.length);

describe('map client: unknown unplaced total (#1701)', () => {
  it('a null unplacedTotal stays null in the part; a missing one (open/recompete) stays 0', () => {
    expect(partFrom('forecast', { pins: [], unplaced: [{ id: 'u1' }], unplacedTotal: null }, null).unplacedTotal).toBeNull();
    expect(partFrom('forecast', { pins: [], unplaced: [], unplacedTotal: 7 }, null).unplacedTotal).toBe(7);
    expect(partFrom('open', { pins: [] }, null).unplacedTotal).toBe(0);
  });

  it('the real fetch path (market truth via _truthOf) keeps null too — the browser never sees a fake 0', () => {
    const resp = { pins: [], unplaced: [{ id: 'u1' }], unplacedTotal: null, totalForFilters: 188 };
    expect(truthOf(resp).unplacedTotal).toBeNull();
    expect(partFrom('forecast', { pins: [] }, truthOf(resp)).unplacedTotal).toBeNull();
    expect(partFrom('forecast', { pins: [] }, truthOf({ ...resp, unplacedTotal: 5 })).unplacedTotal).toBe(5);
    expect(partFrom('open', { pins: [] }, truthOf({ pins: [] })).unplacedTotal).toBe(0);
  });

  it('an unknown in-view count (null) falls back to the pins actually drawn, never 0 (no false "none in view")', () => {
    expect(partFrom('recompete', { pins: [{ id: 'a' }, { id: 'b' }], totalInView: null }, null).inview).toBe(2);
    expect(partFrom('recompete', { pins: [], totalInView: null }, null).inview).toBe(0);
    expect(partFrom('recompete', { pins: [{ id: 'a' }], totalInView: 412 }, null).inview).toBe(412);
    // maybeJumpToSearch only zooms out when INVIEW is 0 and TOTAL > 0, so drawn pins keep the map where it is.
    const jump = fn('maybeJumpToSearch');
    expect(jump).toContain('(INVIEW||0)>0 || (TOTAL||0)===0');
    const wouldJump = (INVIEW: number, TOTAL: number) => !((INVIEW || 0) > 0 || (TOTAL || 0) === 0);
    expect(wouldJump(partFrom('recompete', { pins: [{ id: 'a' }, { id: 'b' }], totalInView: null }, null).inview as number, 50)).toBe(false);
  });

  it('the aggregation counts only the listed rows when the unplaced total is unknown', () => {
    expect(SRC).toContain("unmappedTot+=Math.max(0,(p.unmappedTotal||0)-(typeof p.unplacedTotal==='number'?p.unplacedTotal:(p.unplaced?p.unplaced.length:0)));");
    expect(SRC).toContain("unplacedTot+=(typeof p.unplacedTotal==='number'&&p.unplacedTotal?p.unplacedTotal:p.unplaced.length);");
    // 40 unmapped, 3 listed, unplaced total unknown: TOTAL adds 3, "not shown" is 37 — together still 40.
    const p = { unplacedTotal: null, unplaced: [1, 2, 3], unmappedTotal: 40 };
    expect(listedAdd(p) + Math.max(0, p.unmappedTotal - listedSubtract(p))).toBe(40);
  });

  it('the fix stays out of fetch scheduling (no change to fetchView, counts=0 or the generation counter)', () => {
    expect(fn('_partFrom')).not.toMatch(/fetch\(|_fetchGen|counts=0/);
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasWorkLine, intersects, resolveOverlaps } from '../../app/admin/orbital/label-layout.js';

type Box = { x1: number; x2: number; y1: number; y2: number; pinned?: boolean };
const box = (x: number, y: number, w = 220, h = 34, pinned = false): Box => ({ x1: x, x2: x + w, y1: y, y2: y + h, pinned });
const noPairIntersects = (bs: Box[]) => { for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) if (intersects(bs[i], bs[j])) return [i, j]; return null; };
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }

describe('resolveOverlaps: no two labels intersect', () => {
  it('Eric 22:47Z: the approval plaque (pinned) never moves and nothing covers it; stacked cards separate', () => {
    const gate = box(400, 300, 230, 30, true), review = box(420, 305), rA = box(100, 200), a2 = box(110, 205), rB = box(600, 150), a3 = box(640, 160);
    const out = resolveOverlaps([gate, review, rA, a2, rB, a3], { top: 4, bottom: 690 });
    expect(out[0]).toEqual(gate);
    expect(noPairIntersects(out)).toBeNull();
    for (const b of out) expect(b.x1).toBe([gate, review, rA, a2, rB, a3][out.indexOf(b)].x1); // only y moves
  });
  it('randomised: 300 layouts of 12 labels inside a 1000x700 stage, with ships as obstacles', () => {
    const r = rng(7);
    for (let n = 0; n < 300; n++) {
      const labs: Box[] = Array.from({ length: 12 }, (_, i) => box(r() * 780, r() * 600, 120 + r() * 160, 22 + r() * 20, i === 0));
      const obstacles = Array.from({ length: 4 }, () => box(r() * 900, r() * 600, 80, 60));
      const out = resolveOverlaps(labs, { top: 4, bottom: 696, obstacles });
      expect(noPairIntersects(out), `layout ${n}`).toBeNull();
    }
  });
  it('too many labels for the stage still never intersect (the overflow runs past the bottom, never on top of another)', () => {
    const labs = Array.from({ length: 30 }, () => box(100, 100, 220, 40));
    const out = resolveOverlaps(labs, { top: 4, bottom: 300 });
    expect(noPairIntersects(out)).toBeNull();
  });
  it('regression: an exact edge that rounds back into a collision terminates (it looped forever before)', () => {
    const lab = { x1: 159.06762493637459, x2: 359.0676249363746, y1: 248.15115908140663, y2: 278.1511590814066 };
    const obstacle = { x1: 292.42348587554034, x2: 352.42348587554034, y1: 432.2534589681704, y2: 488.2534589681704 };
    const below = { x1: 150, x2: 400, y1: 460, y2: 690 };
    const out = resolveOverlaps([{ ...lab, y1: 420, y2: 450 }, below as Box], { top: 4, bottom: 470, obstacles: [obstacle] });
    expect(noPairIntersects(out)).toBeNull();
  });
  it('randomised with Math.random-scale floats and 60 obstacles: 2000 layouts finish fast and never intersect', () => {
    const r = rng(42); const t0 = Date.now();
    for (let n = 0; n < 2000; n++) {
      const labs: Box[] = Array.from({ length: 11 }, (_, i) => box(r() * 800, r() * 600, 200, 29.99999999999997, i === 0));
      const obstacles = Array.from({ length: 60 }, () => box(r() * 1000, r() * 650, 60, 56));
      expect(noPairIntersects(resolveOverlaps(labs, { top: 4, bottom: 690, obstacles }))).toBeNull();
    }
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it('obstacles are avoided when there is room', () => {
    const out = resolveOverlaps([box(100, 100)], { top: 4, bottom: 700, obstacles: [box(90, 90, 300, 80)] });
    expect(intersects(out[0], box(90, 90, 300, 80))).toBe(false);
  });
});

describe('a second line only for real work', () => {
  it('a reported status with a job, or a job naming a PR, gets the line', () => {
    expect(hasWorkLine({ job: '#2766 Orbital: accurate feed' }, 'working')).toBe(true);
    expect(hasWorkLine({ job: 'Release train follow-ups' }, 'waiting')).toBe(true);
    expect(hasWorkLine({ job: '#2761 follow-ups' }, 'unknown')).toBe(true); // stale status, real PR
  });
  it('"not visible on GitHub", no job, or an unknown status without a PR: name and dot only', () => {
    expect(hasWorkLine({ job: 'Work not visible on GitHub — reported by Max (Grok Bot)' }, 'idle')).toBe(false);
    expect(hasWorkLine({ job: 'Work not visible on GitHub — reported by Max (Grok Bot)' }, 'unknown')).toBe(false);
    expect(hasWorkLine(null, 'unknown')).toBe(false);
    expect(hasWorkLine({ job: '' }, 'working')).toBe(false);
    expect(hasWorkLine({ job: 'No report' }, 'unknown')).toBe(false);
  });
});

describe('the scene uses these rules', () => {
  const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
  it('labels sit in fixed perimeter slots (perimeterSlots), with the view zoomed to fit (perimeter-slots.unit.test.ts)', () => {
    expect(src).toMatch(/import \* as LL from '\.\/label-layout\.js';/);
    expect(src).toMatch(/LL\.perimeterSlots\(items\.map\(/);
    expect(src).toMatch(/const placedM = G\.slots \|\| \[\];/); // slots come from fitMargins, not from this frame's camera
    expect(src).not.toMatch(/const obs = \[\];/); // Reviewer A nit: the unused obstacle list is gone
    expect(src).toMatch(/LL\.fitZoom\(vehicleBoxes\(c, proj1\), plan\.safe/);
    expect(src).toMatch(/\.lab3d\.gate\{transform:translate\(-50%,0\) !important\}/);
    expect(src).not.toMatch(/for \(let pass = 0; pass < 6; pass\+\+\)/);
  });
  it('no-work stations hide the line (full text kept in the title); cards capped at 280px with ellipsis', () => {
    expect(src).toMatch(/const work = LL\.hasWorkLine\(a, st\); lab\.classList\.toggle\('nowork', !work\)/);
    expect(src).toMatch(/\.lab3d\.ship\.nowork \.job\{display:none !important\}/);
    expect(src).toMatch(/\.lab3d\.ship\{max-width:280px\}/);
    expect(src).toMatch(/text-overflow:ellipsis/);
  });
});

import { describe, expect, it } from 'vitest';
import { bandHeightFor, fitZoom, intersects, marginLayout, marginPlan } from '../../app/admin/orbital/label-layout.js';

type Box = { x1: number; x2: number; y1: number; y2: number };
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
const zoomBox = (b: Box, k: number, cx: number, cy: number): Box => ({ x1: cx + (b.x1 - cx) * k, x2: cx + (b.x2 - cx) * k, y1: cy + (b.y1 - cy) * k, y2: cy + (b.y2 - cy) * k });
const zoomPt = (x: number, y: number, k: number, cx: number, cy: number) => ({ x: cx + (x - cx) * k, y: cy + (y - cy) * k });

// Eric: labels in the outer margins; no label may cover a vehicle or rocket at desktop or phone widths.
function scenario(W: number, H: number, seed: number) {
  const r = rng(seed), cx = W / 2, cy = H / 2;
  const vehicles: Box[] = Array.from({ length: 12 }, () => { const x = r() * W, y = r() * H; return { x1: x - 40, x2: x + 40, y1: y - 30, y2: y + 30 }; });
  const items = vehicles.slice(0, 11).map((v, i) => ({ key: 'k' + i, ax: (v.x1 + v.x2) / 2, ay: (v.y1 + v.y2) / 2, w: W < 620 ? 70 + r() * 40 : 140 + r() * 120, h: W < 620 ? 22 : 34 }));
  let plan = marginPlan(W, H);
  if (plan.mode === 'bands') plan = marginPlan(W, H, { bandH: bandHeightFor(items, W, H) });
  const k = fitZoom(vehicles, plan.safe, cx, cy);
  const zv = vehicles.map((v) => zoomBox(v, k, cx, cy));
  const zi = items.map((it) => { const p = zoomPt(it.ax, it.ay, k, cx, cy); return { ...it, ax: p.x, ay: p.y }; });
  return { plan, k, vehicles: zv, labels: marginLayout(zi, W, H, plan) };
}

describe('labels live in the outer margins and never cover a vehicle', () => {
  for (const [W, H, name] of [[1370, 690, 'desktop'], [1054, 640, 'laptop'], [390, 520, 'phone'], [360, 460, 'small phone']] as const) {
    it(`${name} (${W}×${H}): 200 random layouts, no label over any vehicle, no two labels overlap, all inside the stage`, () => {
      for (let s = 1; s <= 200; s++) {
        const { vehicles, labels, plan } = scenario(W, H, s);
        for (const L of labels) {
          for (const v of vehicles) expect(intersects(L, v), `${name} seed ${s} ${L.key}`).toBe(false);
          expect(L.x1).toBeGreaterThanOrEqual(0); expect(L.x2).toBeLessThanOrEqual(W);
          expect(L.y1, `${name} seed ${s} ${L.key} under the legend`).toBeGreaterThanOrEqual(36);
        }
        for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) expect(intersects(labels[i], labels[j]), `${name} seed ${s}`).toBe(false);
        expect(plan.mode).toBe(W < 620 ? 'bands' : 'columns');
      }
    });
  }
  it('zoom fits the vehicles inside the safe rect (and never zooms in)', () => {
    const safe = { x1: 200, x2: 800, y1: 10, y2: 590 };
    expect(fitZoom([{ x1: 300, x2: 700, y1: 100, y2: 500 }], safe, 500, 300)).toBe(1);
    const k = fitZoom([{ x1: 0, x2: 1000, y1: 0, y2: 600 }], safe, 500, 300);
    expect(k).toBeCloseTo(0.6, 5);
    // a vehicle wholly on one side is limited only by that side's edge (regression: it used to collapse the zoom to the floor)
    expect(fitZoom([{ x1: 600, x2: 700, y1: 300, y2: 400 }], safe, 500, 300)).toBe(1);
    expect(fitZoom([{ x1: 520, x2: 1100, y1: 320, y2: 340 }], safe, 500, 300)).toBeCloseTo(0.5, 5);
  });
  it('columns keep each side in its vehicles\' top-to-bottom order (leader lines do not cross)', () => {
    const items = [{ key: 'a', ax: 100, ay: 400, w: 150, h: 34 }, { key: 'b', ax: 200, ay: 100, w: 150, h: 34 }, { key: 'c', ax: 900, ay: 300, w: 150, h: 34 }];
    const out = marginLayout(items, 1200, 700, marginPlan(1200, 700));
    const left = out.filter((b) => b.side === 'l').sort((p, q) => p.y1 - q.y1).map((b) => b.key);
    expect(left).toEqual(['b', 'a']);
    expect(out.find((b) => b.key === 'c')!.side).toBe('r');
  });
});

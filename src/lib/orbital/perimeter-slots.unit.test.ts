import { describe, expect, it } from 'vitest';
import { DOCK_KEYS, intersects, perimeterSlots, TOP_INSET } from '../../app/admin/orbital/label-layout.js';

// Eric's sample: left Agent 1, Agent 2, Agent 3, Reviewer A; right Design & Output, Watcher, Claude Local, Reviewer B
const AGENTS = [
  { key: 'agent1', side: 'l' }, { key: 'agent2', side: 'l' }, { key: 'agent3', side: 'l' }, { key: 'reviewerA', side: 'l' },
  { key: 'design', side: 'r' }, { key: 'watcher', side: 'r' }, { key: 'local', side: 'r' }, { key: 'reviewerB', side: 'r' },
];
const ORDER = ['agent1', 'agent2', 'agent3', 'reviewerA', 'design', 'watcher', 'local', 'reviewerB', 'review', 'gate', 'bay'];
const items = (W: number) => [
  ...AGENTS.map((a) => ({ ...a, w: W < 620 ? 90 : 230, h: W < 620 ? 22 : 34 })),
  ...DOCK_KEYS.map((k) => ({ key: k, side: 'b', w: W < 620 ? 96 : 190, h: W < 620 ? 22 : 30 })),
];

describe('Eric’s perimeter: agents left/right in fixed even slots, docks along the bottom', () => {
  for (const [W, H, name] of [[1370, 690, 'desktop'], [1054, 640, 'laptop'], [1920, 1000, 'full screen'], [390, 520, 'phone']] as const) {
    it(`${name}: docks on the bottom row, agents on the sides (or top band), no overlaps, all inside, clear of the legend`, () => {
      const { slots, safe } = perimeterSlots(items(W), W, H, ORDER);
      expect(slots).toHaveLength(11);
      for (const k of DOCK_KEYS) { const s = slots.find((x) => x.key === k)!; expect(s.side).toBe('b'); expect(s.y2).toBeLessThanOrEqual(H); expect(s.y1).toBeGreaterThan(H * 0.6); }
      for (const a of AGENTS) { const s = slots.find((x) => x.key === a.key)!; expect(s.side).toBe(W < 620 ? 't' : a.side); expect(s.y1).toBeGreaterThanOrEqual(TOP_INSET); }
      for (const s of slots) { expect(s.x1).toBeGreaterThanOrEqual(0); expect(s.x2).toBeLessThanOrEqual(W); expect(intersects(s, safe), `${s.key} inside the vehicles' safe rect`).toBe(false); }
      for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) expect(intersects(slots[i], slots[j]), `${slots[i].key} x ${slots[j].key}`).toBe(false);
    });
  }
  it('slots never depend on the camera: same inputs give the same slots (labels stay put while the cinematic camera moves)', () => {
    expect(perimeterSlots(items(1370), 1370, 690, ORDER)).toEqual(perimeterSlots(items(1370), 1370, 690, ORDER));
  });
  it('agent panels in a column are evenly spaced, in the stable order', () => {
    const { slots } = perimeterSlots(items(1370), 1370, 690, ORDER);
    const left = slots.filter((s) => s.side === 'l').sort((a, b) => a.y1 - b.y1);
    expect(left.map((s) => s.key)).toEqual(['agent1', 'agent2', 'agent3', 'reviewerA']);
    const gaps = left.slice(1).map((s, i) => Math.round(s.y1 - left[i].y2));
    expect(new Set(gaps).size).toBe(1);
  });
  it('cards in a column are equal size; the three docks are equal-width boxes in the order Review Dock, Approval, Max (Grok Bot)', () => {
    const { slots } = perimeterSlots(items(1370), 1370, 690, ORDER);
    const right = slots.filter((s) => s.side === 'r');
    expect(new Set(right.map((s) => Math.round(s.x2 - s.x1))).size).toBe(1);
    expect(new Set(right.map((s) => Math.round(s.y2 - s.y1))).size).toBe(1);
    const docks = slots.filter((s) => s.side === 'b').sort((a, b) => a.x1 - b.x1);
    expect(docks.map((d) => d.key)).toEqual(['review', 'gate', 'bay']);
    expect(new Set(docks.map((d) => Math.round(d.x2 - d.x1))).size).toBe(1);
  });
});

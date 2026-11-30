/**
 * Orbital station labels: legibility rules (plain JS, imported by orbital-scene.js; unit-tested).
 */

/** Gap kept between label boxes, in px. */
export const LABEL_GAP = 4;

/**
 * Place label boxes so that NO two intersect. Pinned boxes (the Eric approval plaque) stay put; the rest are placed in
 * top-to-bottom order at the first free spot at or below their wanted position (then above it, if that runs off the
 * bottom). Obstacles (ships, cargo) are avoided when there is room; label-vs-label separation always wins.
 * Boxes: {x1, x2, y1, y2, pinned?}. Returns new boxes in the same order (x unchanged, y moved).
 */
export function resolveOverlaps(boxes, opts = {}) {
  const gap = opts.gap ?? LABEL_GAP, top = opts.top ?? -Infinity, bottom = opts.bottom ?? Infinity;
  const obstacles = opts.obstacles || [];
  const out = boxes.map((b) => ({ ...b }));
  const placed = out.filter((b) => b.pinned);
  const xo = (a, b) => a.x1 < b.x2 + gap && a.x2 + gap > b.x1;
  const clash = (b, y, h, set) => set.find((p) => xo(b, p) && y < p.y2 + gap && y + h + gap > p.y1);
  // each move clears the blocker by an extra 0.01 px: an exact edge can round back into a collision and loop forever
  // (found by a randomised test); `steps` bounds the walk at one move per box as a backstop
  const down = (b, y, h, set) => { let p, steps = set.length + 1; while (steps-- > 0 && (p = clash(b, y, h, set))) y = p.y2 + gap + 0.01; return y; };
  const up = (b, y, h, set) => { let p, steps = set.length + 1; while (steps-- > 0 && y >= top && (p = clash(b, y, h, set))) y = p.y1 - gap - h - 0.01; return y >= top && !clash(b, y, h, set) ? y : null; };
  for (const b of out.filter((x) => !x.pinned).sort((a, c) => a.y1 - c.y1)) {
    const h = b.y2 - b.y1, want = Math.max(b.y1, top);
    const withObs = placed.concat(obstacles);
    let y = down(b, want, h, withObs);
    if (y + h > bottom) {
      const tries = [() => up(b, bottom - h, h, withObs), () => { const d = down(b, want, h, placed); return d + h <= bottom ? d : null; }, () => up(b, bottom - h, h, placed)];
      for (const t of tries) { const v = t(); if (v != null) { y = v; break; } }
    }
    b.y1 = y; b.y2 = y + h; placed.push(b);
  }
  return out;
}

/** True when two boxes intersect (touching edges do not). */
export const intersects = (a, b) => a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;

/**
 * Whether a station label gets a second (work) line: only for real work, meaning a reported status, or a job that
 * names a PR. "Work not visible on GitHub" and "No report" go to the hover title and drawer, not the label.
 */
export function hasWorkLine(agent, st) {
  const job = agent && typeof agent.job === 'string' ? agent.job.trim() : '';
  if (!job || /not visible on GitHub/i.test(job)) return false;
  return st !== 'unknown' || /#\d{3,6}/.test(job);
}

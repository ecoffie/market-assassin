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

/**
 * Eric: "move all the text to the outside of the spacecrafts so we can see the vehicles moving … don't cover the
 * rockets, vehicles." Labels live in the stage's OUTER margins (left/right columns on desktop, top/bottom bands on a
 * narrow stage); the 3D view zooms so every vehicle sits inside the remaining safe rect; a leader line joins each label
 * to its vehicle. These helpers are pure so the "no label over a vehicle" rule is unit-tested.
 */
export const MARGIN_GAP = 8;
/** Room kept free at the top of the stage for the status legend. */
export const TOP_INSET = 36;

/** The margin plan for a stage: 'columns' (wide) or 'bands' (narrow), the column width, and the safe rect for vehicles. */
export function marginPlan(W, H, opts = {}) {
  const narrow = W < (opts.narrowBelow ?? 620);
  if (!narrow) {
    const colW = Math.round(Math.max(170, Math.min(250, W * 0.2)));
    return { mode: 'columns', colW, top: TOP_INSET, safe: { x1: colW + 2 * MARGIN_GAP, x2: W - colW - 2 * MARGIN_GAP, y1: MARGIN_GAP, y2: H - MARGIN_GAP } };
  }
  const bandH = opts.bandH ?? 64;
  return { mode: 'bands', bandH, top: TOP_INSET, safe: { x1: MARGIN_GAP, x2: W - MARGIN_GAP, y1: TOP_INSET + bandH + MARGIN_GAP, y2: H - bandH - MARGIN_GAP } };
}

/**
 * Zoom factor (≤ 1) so the vehicles' screen bounds, measured at zoom 1, fit the safe rect. Zoom scales about the view
 * centre (cx, cy). Returns 1 when they already fit.
 */
export function fitZoom(vehicleBoxes, safe, cx, cy, maxZoom = 1) {
  let k = maxZoom;
  // each point is limited only by the safe edge on ITS side of the centre (zoom pulls points toward the centre)
  const lim = (v, c, lo, hi) => (v < c ? (lo - c) / (v - c) : v > c ? (hi - c) / (v - c) : Infinity);
  for (const b of vehicleBoxes) for (const x of [b.x1, b.x2]) for (const y of [b.y1, b.y2]) k = Math.min(k, lim(x, cx, safe.x1, safe.x2), lim(y, cy, safe.y1, safe.y2));
  return Math.max(0.2, Math.min(maxZoom, k));
}

/**
 * Place labels in the margins. items: {key, ax, ay, w, h} (anchor = the vehicle point, label size). Columns: anchors
 * left of centre go to the left column, the rest right; each column keeps its anchors' top-to-bottom order and no two
 * labels overlap. Bands: anchors above centre go to the top band, the rest bottom; each band flows left to right in
 * anchor order, wrapping into rows. Returns {key, x1, x2, y1, y2, side}.
 */
export function marginLayout(items, W, H, plan) {
  const out = [];
  if (plan.mode === 'columns') {
    for (const side of ['l', 'r']) {
      const col = items.filter((it) => (side === 'l') === (it.ax < W / 2)).sort((a, b) => a.ay - b.ay);
      const boxes = col.map((it) => { const w = Math.min(it.w, plan.colW); const x1 = side === 'l' ? MARGIN_GAP : W - MARGIN_GAP - w; return { key: it.key, side, x1, x2: x1 + w, y1: it.ay - it.h / 2, y2: it.ay + it.h / 2 }; });
      out.push(...resolveOverlaps(boxes, { top: plan.top ?? MARGIN_GAP, bottom: H - MARGIN_GAP, gap: 6 }));
    }
    return out;
  }
  for (const side of ['t', 'b']) {
    const band = items.filter((it) => (side === 't') === (it.ay < H / 2)).sort((a, b) => a.ax - b.ax);
    const rows = [[]]; let x = MARGIN_GAP;
    for (const it of band) { if (x + it.w > W - MARGIN_GAP && rows[rows.length - 1].length) { rows.push([]); x = MARGIN_GAP; } rows[rows.length - 1].push({ it, x }); x += it.w + 6; }
    const rowH = Math.max(0, ...band.map((it) => it.h)) + 4;
    rows.forEach((row, r) => {
      const y1 = side === 't' ? (plan.top ?? MARGIN_GAP) + r * rowH : H - MARGIN_GAP - (rows.length - r) * rowH;
      for (const { it, x: rx } of row) out.push({ key: it.key, side, x1: rx, x2: rx + it.w, y1, y2: y1 + it.h });
    });
  }
  return out;
}

/** Band height a narrow stage needs for these labels (rows × row height), so the safe rect leaves room for them. */
export function bandHeightFor(items, W, H) {
  let worst = 0;
  for (const side of ['t', 'b']) {
    const band = items.filter((it) => (side === 't') === (it.ay < H / 2)).sort((a, b) => a.ax - b.ax);
    let rows = band.length ? 1 : 0, x = MARGIN_GAP;
    for (const it of band) { if (x + it.w > W - MARGIN_GAP && x > MARGIN_GAP) { rows++; x = MARGIN_GAP; } x += it.w + 6; }
    const rowH = Math.max(0, ...band.map((it) => it.h)) + 4;
    worst = Math.max(worst, rows * rowH);
  }
  return worst + MARGIN_GAP;
}

/**
 * Eric's perimeter spec: agent panels in FIXED, evenly spaced slots down the LEFT and RIGHT edges; the docks (Review
 * Dock, the Eric approval checkpoint, Release Bay) in a row along the LOWER edge. Slots depend only on the stage size,
 * the label sizes and a stable order (each side sorted once by its vehicles' default positions), never on the moving
 * camera, so panels stay put while only the leader lines follow the ships. Returns {key, side, x1, x2, y1, y2} and
 * the safe rect the vehicles must fit in.
 */
export const DOCK_KEYS = ['review', 'gate', 'bay'];
export function perimeterSlots(items, W, H, order) {
  const top = TOP_INSET, gap = MARGIN_GAP;
  const docks = items.filter((it) => DOCK_KEYS.includes(it.key));
  const agents = items.filter((it) => !DOCK_KEYS.includes(it.key));
  const rank = (k) => { const i = order.indexOf(k); return i < 0 ? 1e9 : i; };
  const narrow = W < 620;
  const out = [];
  // bottom row: docks, centred, in stable order; wraps to a second row only if it must
  const rowH = Math.max(0, ...docks.map((d) => d.h)) + 4;
  const rows = [[]]; let rowW = 0;
  for (const d of [...docks].sort((a, b) => rank(a.key) - rank(b.key))) { const w = Math.min(d.w, W - 2 * gap); if (rowW + w > W - 2 * gap && rows[rows.length - 1].length) { rows.push([]); rowW = 0; } rows[rows.length - 1].push({ d, w }); rowW += w + 8; }
  const bottomH = docks.length ? rows.length * rowH + gap : 0;
  rows.forEach((row, r) => {
    const total = row.reduce((s, x) => s + x.w, 0) + 8 * (row.length - 1); let x = (W - total) / 2;
    const y1 = H - gap - (rows.length - r) * rowH;
    for (const { d, w } of row) { out.push({ key: d.key, side: 'b', x1: x, x2: x + w, y1, y2: y1 + d.h }); x += w + 8; }
  });
  if (narrow) {
    // phone: agents in a top band (rows), docks already at the bottom
    const r2 = [[]]; let x = gap; const aH = Math.max(0, ...agents.map((a) => a.h)) + 4;
    for (const a of [...agents].sort((p, q) => rank(p.key) - rank(q.key))) { const w = Math.min(a.w, W - 2 * gap); if (x + w > W - gap && r2[r2.length - 1].length) { r2.push([]); x = gap; } r2[r2.length - 1].push({ a, x, w }); x += w + 6; }
    r2.forEach((row, r) => { for (const { a, x: rx, w } of row) out.push({ key: a.key, side: 't', x1: rx, x2: rx + w, y1: top + r * aH, y2: top + r * aH + a.h }); });
    const topH = agents.length ? r2.length * aH : 0;
    return { slots: out, safe: { x1: gap, x2: W - gap, y1: top + topH + gap, y2: H - bottomH - gap } };
  }
  const colW = Math.round(Math.max(170, Math.min(250, W * 0.2)));
  const colBottom = H - bottomH - gap;
  for (const side of ['l', 'r']) {
    const col = agents.filter((a) => a.side === side).sort((p, q) => rank(p.key) - rank(q.key)); // side is fixed per station, never from the moving camera
    const hs = col.map((a) => a.h), sum = hs.reduce((s, h) => s + h, 0);
    const free = Math.max(0, colBottom - top - sum), step = col.length > 1 ? Math.min(free / (col.length - 1), 28) : 0; // even spacing, capped so short columns stay compact
    let y = top + (col.length > 1 ? Math.max(0, (free - step * (col.length - 1)) / 2) : 0);
    col.forEach((a, i) => { const w = Math.min(a.w, colW); const x1 = side === 'l' ? gap : W - gap - w; out.push({ key: a.key, side, x1, x2: x1 + w, y1: y, y2: y + hs[i] }); y += hs[i] + step; });
  }
  return { slots: out, safe: { x1: colW + 2 * gap, x2: W - colW - 2 * gap, y1: top, y2: colBottom - gap } };
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DOCK_KEYS } from '../../app/admin/orbital/label-layout.js';

// Reviewer A (#2835): a station key missing from SLOT_LEFT / SLOT_RIGHT would become a 5th left card and could
// overlap. Read the station positions and the slot columns from the generated scene and require full coverage.
const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
const arr = (name: string) => { const m = src.match(new RegExp(`${name} = \\[([^\\]]*)\\]`)); if (!m) throw new Error(name + ' not found'); return [...m[1].matchAll(/'([a-zA-Z0-9]+)'/g)].map((x) => x[1]); };
const posKeys = () => { const m = src.match(/const POS = \{([^}]*)\}/); if (!m) throw new Error('POS not found'); return [...m[1].matchAll(/([a-zA-Z0-9]+): \[/g)].map((x) => x[1]); };

describe('every station has exactly one perimeter slot', () => {
  const left = arr('SLOT_LEFT'), right = arr('SLOT_RIGHT');
  it('each station on the deck (except the hub and the docks) is in the left or right column, once', () => {
    const stations = posKeys().filter((k) => k !== 'hub' && !DOCK_KEYS.includes(k));
    expect(stations.length).toBeGreaterThanOrEqual(8);
    for (const k of stations) expect([...left, ...right].filter((x) => x === k), k).toHaveLength(1);
  });
  it('the columns hold only real stations, four each, and no dock', () => {
    const all = posKeys();
    for (const k of [...left, ...right]) { expect(all).toContain(k); expect(DOCK_KEYS).not.toContain(k); }
    expect(left).toHaveLength(4); expect(right).toHaveLength(4);
  });
});

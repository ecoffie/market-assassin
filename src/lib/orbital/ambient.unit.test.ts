import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AMBIENT, ambientFrame, sweepLevel } from '../../app/admin/orbital/ambient.js';

const REST = { sway: 0, engK: 1, sweepAt: null, sweepK: 0, fieldK: 1 };
const peak = (state: string, key: 'sway' | 'engK' | 'fieldK') => { let m = 0; for (let t = 0; t < 12; t += 0.05) m = Math.max(m, Math.abs(ambientFrame(state, t, 0.3, true)[key] - (key === 'sway' ? 0 : 1))); return m; };

describe('ambient life is status-linked and subtle', () => {
  it('working is the most alive; waiting restrained; standby minimal; blocked and unknown still', () => {
    expect(peak('working', 'sway')).toBeGreaterThan(peak('waiting', 'sway'));
    expect(peak('waiting', 'sway')).toBeGreaterThan(peak('idle', 'sway'));
    expect(peak('idle', 'sway')).toBeGreaterThan(0);
    expect(peak('working', 'engK')).toBeGreaterThan(peak('waiting', 'engK'));
    expect(peak('idle', 'engK')).toBe(0);
    for (const s of ['blocked', 'unknown', 'not-a-state']) expect(ambientFrame(s, 3.2, 1, true)).toEqual(REST);
  });
  it('subtle: roll stays under ~2 degrees and the glow pulse under 30%', () => {
    expect(peak('working', 'sway')).toBeLessThan(0.036); // radians
    expect(peak('working', 'engK')).toBeLessThanOrEqual(0.28 + 1e-9);
    for (const s of Object.keys(AMBIENT)) expect(AMBIENT[s as keyof typeof AMBIENT].pulse).toBeLessThan(0.3);
  });
  it('Reduce motion / reduced Effects: every station rests, whatever its state', () => {
    for (const s of Object.keys(AMBIENT)) for (const t of [0, 1.7, 9.4]) expect(ambientFrame(s, t, 2, false)).toEqual(REST);
  });
  it('the pad sweep is a narrow highlight that only exists when sweeping', () => {
    expect(sweepLevel(1, 1, 1)).toBeCloseTo(1, 5);
    expect(sweepLevel(1 + Math.PI / 2, 1, 1)).toBeCloseTo(0, 5);
    expect(sweepLevel(1.4, 1, 1)).toBeLessThan(0.5); // narrow
    expect(sweepLevel(1, null, 1)).toBe(0);
    expect(ambientFrame('working', 2, 0, true).sweepAt).not.toBeNull();
    expect(ambientFrame('idle', 2, 0, true).sweepAt).toBeNull();
  });
});

describe('the scene is wired', () => {
  const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
  it('applies ambient every frame, off under Reduce motion and reduced Effects; cargo and takeoff untouched', () => {
    expect(src).toMatch(/import \* as AM from '\.\/ambient\.js';/);
    expect(src).toMatch(/applyAmbient\(t, animate && !lowFx\);/);
    expect(src).toMatch(/AM\.ambientFrame\(S\.state \|\| 'unknown', t, S\.phase, enabled\)/);
    expect(src).toMatch(/function launchRocket\(\) \{ if \(!G\.ok \|\| reduced\) return;/); // takeoff unchanged
    expect(src).toMatch(/function flyPkg\(/); // cargo transfer unchanged
  });
});

import { describe, expect, it } from 'vitest';
import { currentGolden, driftIsEmpty, goldenDrift, readGoldenManifest, GOLDEN_GROUPS, type GoldenManifest } from './golden';

describe('frozen golden set (loop 2)', () => {
  it('no golden case moved, vanished or was added without re-pinning (npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts --refreeze, reviewed)', () => {
    const d = goldenDrift(readGoldenManifest().groups, currentGolden());
    expect(d, 'a golden question or expected answer changed: re-pin only in a reviewed PR that says why').toEqual({ changed: [], removed: [], added: [], blockerFlagChanged: [] });
  });

  it('pins suites A, B and D, and A carries the loop-2 failure cases as blockers', () => {
    const m = readGoldenManifest();
    expect(Object.keys(m.groups).sort()).toEqual(Object.keys(GOLDEN_GROUPS).sort());
    expect(m.groups.A.blockers.some((id) => id.startsWith('ask-mindy/fail:'))).toBe(true);
  });

  const g = (cases: Record<string, string>, blockers: string[] = []): GoldenManifest['groups'] => ({ A: { suites: ['s'], what: '', cases, blockers } });
  it('reports an edited expectation, a removed case, a new case and a dropped blocker flag', () => {
    const d = goldenDrift(g({ x: '1', y: '2' }, ['x']), g({ x: '9', z: '3' }, []));
    expect(d).toEqual({ changed: ['A:x'], removed: ['A:y'], added: ['A:z'], blockerFlagChanged: ['A:x'] });
    expect(driftIsEmpty(goldenDrift(g({ x: '1' }), g({ x: '1' })))).toBe(true);
  });
});

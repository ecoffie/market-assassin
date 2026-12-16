/**
 * The args replay (scripts/eval/harness-args-replay.mts) must find traces at any depth (runs keep them in
 * <run>/<suite>/traces/<arm>/), skip cases whose codes may come from an attached file, and line up the low and
 * high replays of one call by its index.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { caseExcluded, listTraceFiles, replayTrace } from '../../../../scripts/eval/harness-args-replay.mts';

const root = mkdtempSync(join(tmpdir(), 'args-replay-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('harness args replay', () => {
  it('walks nested trace folders', () => {
    const leaf = join(root, 'run', 'suite', 'traces', 'arm');
    mkdirSync(leaf, { recursive: true });
    writeFileSync(join(root, 'top.json'), '{}');
    writeFileSync(join(leaf, 'a.json'), '{}');
    writeFileSync(join(leaf, 'notes.txt'), 'x');
    expect(listTraceFiles(root).map((f) => f.slice(root.length + 1))).toEqual(['run/suite/traces/arm/a.json', 'top.json']);
  });
  it('excludes cases bare or with a suite prefix, and nothing else', () => {
    expect(caseExcluded('bench:B1', ['B1', 'B3'])).toBe(true);
    expect(caseExcluded('B3', ['B1', 'B3'])).toBe(true);
    expect(caseExcluded('bench:B10', ['B1'])).toBe(false);
    expect(caseExcluded('r10:R1', [])).toBe(false);
  });
  it('tags each dropped call with its index', () => {
    const r = replayTrace('t.json', {
      case_id: 'bench:B4', run: 1, ask: 'Who buys janitorial services in Georgia?',
      tools: [
        { tool: 'assess_market_depth', status: 'success', args: { naics: ['561720'] }, result_excerpt: '{"total":3}' },
        { tool: 'get_expiring_contracts', status: 'success', args: { naics: ['561210'] }, result_excerpt: '{"total":2}' },
      ],
    });
    expect(r.rowsUpper.map((x) => x.call)).toEqual([0, 1]);
  });
});

/**
 * The CI gate for deterministic eval suites (#2970 "evals first"): every deterministic suite in the registry runs
 * against its committed baseline (evals/baselines/<suite>.json). A blocker regression fails this test, so it fails
 * `verify`. A non-blocker regression or a missing baseline fails too: re-record the baseline on purpose
 * (`npm run eval -- --suite <name> --record-baseline`) and explain the change in the PR.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { suiteRegistry } from './registry';
import { runSuite, compareToBaseline } from './harness';
import type { Baseline, SuiteContext } from './types';

const ctx: SuiteContext = { config: null, outDir: '/tmp', args: {}, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false };

const deterministic = Object.entries(suiteRegistry()).map(([name, make]) => [name, make()] as const).filter(([, s]) => s.kind === 'deterministic');

describe('deterministic eval suites vs their committed baselines', () => {
  it('there is at least one deterministic suite', () => {
    expect(deterministic.length).toBeGreaterThan(0);
  });
  for (const [name, suite] of deterministic) {
    it(`${name}: no regression vs evals/baselines/${name}.json`, async () => {
      const path = join(process.cwd(), 'evals', 'baselines', `${name}.json`);
      expect(existsSync(path), `missing baseline ${path}: run npm run eval -- --suite ${name} --record-baseline`).toBe(true);
      const base = JSON.parse(readFileSync(path, 'utf8')) as Baseline;
      const run = await runSuite(suite, ctx);
      const c = compareToBaseline(base, run);
      expect(c.regressions, `\n${c.table}`).toEqual([]);
      // A new gold case needs a re-recorded baseline, so its expected result is reviewed in the PR.
      expect(c.added, 'new cases without a baseline entry: re-record the baseline').toEqual([]);
    });
  }
});

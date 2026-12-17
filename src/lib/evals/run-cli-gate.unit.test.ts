import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Regression guard: run-cli.unit.test.ts spawns the real eval CLI as a subprocess (execFileSync). On a slow
 * GitHub Actions runner that spawn can exceed its 40s execFileSync timeout and turn `verify` red on unrelated
 * PRs (CI run 49223191595, 2026-12-14). The test must stay gated behind RUN_EVAL_CLI_TEST=1 so it runs on demand
 * only, never in the blocking unit suite. This guard fails if someone removes the gate. It mirrors the source-text
 * assertion pattern used by the unit-suite tripwire guard (src/lib/bigquery/guard.unit.test.ts).
 */
describe('run-cli.unit.test.ts is gated behind RUN_EVAL_CLI_TEST', () => {
  it('spawns the eval CLI only when RUN_EVAL_CLI_TEST=1 is set (never in the blocking unit suite)', () => {
    const src = readFileSync(new URL('./run-cli.unit.test.ts', import.meta.url), 'utf8');
    // The opt-in flag must be present...
    expect(src).toMatch(/RUN_EVAL_CLI_TEST/);
    // ...and must gate the spawn via a conditional skip, not a try/catch that swallows the failure.
    expect(src).toMatch(/describe\.skipIf/);
  });
});

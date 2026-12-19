import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * #3034 item 3: CLI-level coverage of the run fingerprint. The harness tests inject a prebuilt fingerprint; this
 * runs the real CLI (scripts/eval/run.mts) on a deterministic, offline suite into a temp --out (never the repo:
 * --no-history) and checks what it writes: manifest.json carries one fingerprint per config, and the run summary
 * carries the run's fingerprint (the same id for a complete run, no `partial`).
 *
 * Gated behind RUN_EVAL_CLI_TEST=1. This test spawns the real eval CLI as a subprocess (execFileSync). On a
 * 2-core GitHub Actions runner under the full unit-suite load (up to 8 workers, ~26k tests) the tsx startup plus
 * the run can exceed the 40s execFileSync timeout, throwing ETIMEDOUT and turning `verify` red on PRs that do not
 * touch the eval CLI (CI run 49223191595, 2026-12-14; 1 failed of 26,274). It is a deterministic, offline check of
 * eval-CLI plumbing, not a product regression, so it runs on demand instead of on every push:
 *   RUN_EVAL_CLI_TEST=1 npx vitest run src/lib/evals/run-cli.unit.test.ts
 * The assertion is unchanged when the flag is set. A regression guard (run-cli-gate.unit.test.ts) keeps the gate.
 */
const RUN_EVAL_CLI = process.env.RUN_EVAL_CLI_TEST === '1';
const out = mkdtempSync(join(tmpdir(), 'eval-cli-test-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe.skipIf(!RUN_EVAL_CLI)('scripts/eval/run.mts writes the run fingerprint', () => {
  it('manifest.json.fingerprints and summary-default.json.fingerprint agree on a complete deterministic run', () => {
    const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
    execFileSync(process.execPath, [tsxCli, 'scripts/eval/run.mts', '--suite', 'ask-mindy-routing', '--out', out, '--no-history'], {
      cwd: process.cwd(), stdio: 'pipe', timeout: 40_000,
    });
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    const summary = JSON.parse(readFileSync(join(out, 'summary-default.json'), 'utf8'));
    const planned = manifest.fingerprints.default;
    expect(planned.id).toMatch(/^[0-9a-f]{64}$/);
    expect(planned.suite).toBe('ask-mindy-routing');
    expect(planned.cases).toMatch(/^[0-9a-f]{64}$/);
    expect(summary.fingerprint.id).toBe(planned.id);
    expect(summary.fingerprint).not.toHaveProperty('partial');
  });
});

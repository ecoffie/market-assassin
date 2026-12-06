/**
 * `db` suite: scripts/verify-oracles.mjs, one case per check (`--only <check> --json`). The script reports each
 * record as pass / fail / unmeasured; a case passes only when every record of its check passed. An unmeasured record
 * (the surface could not be observed) makes the case ungraded, never a pass. A run without live credentials
 * (exit 2) is ungraded too.
 *
 *   npm run eval -- --suite verify-oracles [--only contacts,scope]      (needs .env.local)
 */
import type { CaseOutcome, EvalCase, Suite } from '../types';
import { runProcess, tail, type ProcessRunner } from './oracle-process';

/** The `--only` ids verify-oracles.mjs accepts (its `want('<id>')` blocks). */
export const ORACLE_CHECKS = [
  'contacts', 'scope', 'report', 'alert', 'pricing', 'mwin', 'filters', 'strategy', 'freshness',
  'recompete-count', 'forecast-match', 'awards-schema', 'players', 'events',
] as const;

interface OracleRecord { name: string; pass: boolean; status: 'pass' | 'fail' | 'unmeasured'; detail: string }

/** Map one check's JSON report onto a case outcome. Exported for tests. */
export function outcomeFromOracleJson(id: string, stdout: string): CaseOutcome {
  let parsed: { results?: OracleRecord[] };
  // The report is the last pretty-printed object on stdout; earlier lines may be progress output.
  const at = stdout.lastIndexOf('\n{\n');
  try { parsed = JSON.parse(stdout.slice(at >= 0 ? at + 1 : stdout.indexOf('{'))); } catch { return { id, pass: null, failures: [], error: 'verify-oracles printed no JSON report' }; }
  const records = parsed.results ?? [];
  if (!records.length) return { id, pass: null, failures: [], error: `check ${id} recorded nothing` };
  const failed = records.filter((r) => r.status === 'fail');
  const unmeasured = records.filter((r) => r.status === 'unmeasured');
  const failures = [...failed.map((r) => `${r.name}: ${r.detail}`), ...unmeasured.map((r) => `unmeasured: ${r.name}: ${r.detail}`)];
  if (failed.length) return { id, pass: false, failures, cost_usd: 0 };
  if (unmeasured.length) return { id, pass: null, failures, error: `${unmeasured.length} record(s) unmeasured`, cost_usd: 0 };
  return { id, pass: true, failures: [], score: records.length, max: records.length, cost_usd: 0 };
}

export function verifyOraclesSuite(run: ProcessRunner = runProcess): Suite<EvalCase> {
  return {
    name: 'verify-oracles',
    kind: 'db',
    description: 'Live-data oracles for the non-search surfaces (scripts/verify-oracles.mjs), one case per check.',
    cases: () => ORACLE_CHECKS.map((id) => ({ id, blocker: true })),
    async runCase(c) {
      const r = await run('npx', ['tsx', '--tsconfig', 'tsconfig.json', 'scripts/verify-oracles.mjs', '--only', c.id, '--json'], { timeoutMs: 600_000 });
      if (r.code === 2) return { id: c.id, pass: null, failures: [], error: `no live credentials: ${tail(r.stderr)}` };
      const o = outcomeFromOracleJson(c.id, r.stdout);
      return o.pass === null && !o.error ? { ...o, error: tail(r.stderr) } : o;
    },
    fingerprint: () => ({ pipelineFiles: ['scripts/verify-oracles.mjs'] }),
  };
}

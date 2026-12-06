/**
 * `db` suite: the recompete compute-once parity oracle (scripts/recompete-parity.ts). The script runs every fixture
 * once (re-running a difference on both sides so sync churn is not a parity failure) and writes one JSON row per
 * fixture; this suite runs it once per eval run and maps each fixture onto a case. IDENTICAL or CHURN is a pass,
 * DIFF is a failure, and a fixture missing from the report is ungraded.
 *
 *   npm run eval -- --suite recompete-parity [--only canon:drones]      (needs DATABASE_URL + Supabase env)
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recompeteParityFixtures } from '@/lib/recompete/parity-fixtures';
import type { CaseOutcome, EvalCase, Suite } from '../types';
import { stableJson } from '../fingerprint';
import { runProcess, tail, type ProcessRunner } from './oracle-process';

export interface ParityRow { id: string; status: string; differs: string[]; oldMs?: number; newMs?: number }

export function outcomeFromParityRow(id: string, row: ParityRow | undefined): CaseOutcome {
  if (!row) return { id, pass: null, failures: [], error: 'fixture missing from the parity report' };
  const base = { id, cost_usd: 0, latency_ms: row.newMs ?? null };
  if (row.status === 'IDENTICAL' || row.status.startsWith('CHURN')) return { ...base, pass: true, failures: [] };
  return { ...base, pass: false, failures: [`differs: ${row.differs.join(', ') || row.status}`] };
}

export function recompeteParitySuite(run: ProcessRunner = runProcess): Suite<EvalCase> {
  let report: Promise<{ rows: Map<string, ParityRow> | null; error: string | null }> | null = null;
  const load = () => (report ??= (async () => {
    const out = join(mkdtempSync(join(tmpdir(), 'recompete-parity-')), 'rows.json');
    const r = await run('npx', ['tsx', '--tsconfig', 'tsconfig.json', 'scripts/recompete-parity.ts', '--json', out], { timeoutMs: 3_600_000 });
    try {
      const rows = JSON.parse(readFileSync(out, 'utf8')) as ParityRow[];
      return { rows: new Map(rows.map((x) => [x.id, x])), error: null };
    } catch {
      return { rows: null, error: `parity run wrote no report (exit ${r.code}): ${tail(r.stderr || r.stdout)}` };
    }
  })());
  return {
    name: 'recompete-parity',
    kind: 'db',
    description: 'Recompete compute-once SQL vs the live multi-read path, byte identity per fixture (scripts/recompete-parity.ts).',
    cases: () => recompeteParityFixtures().map((f) => ({ id: f.id, blocker: true })),
    async runCase(c) {
      const { rows, error } = await load();
      if (!rows) return { id: c.id, pass: null, failures: [], error: error ?? 'no report' };
      return outcomeFromParityRow(c.id, rows.get(c.id));
    },
    // The case carries only an id: hash the fixture itself as the prompt, and the parity script as the pipeline.
    fingerprint: () => ({
      prompts: Object.fromEntries(recompeteParityFixtures().map((f) => [f.id, stableJson(f)])),
      pipelineFiles: ['scripts/recompete-parity.ts', 'src/lib/recompete/parity-fixtures.ts'],
    }),
  };
}

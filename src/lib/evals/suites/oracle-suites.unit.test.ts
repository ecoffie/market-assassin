import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyOraclesSuite, outcomeFromOracleJson, ORACLE_CHECKS } from './verify-oracles';
import { recompeteParitySuite, outcomeFromParityRow } from './recompete-parity';
import { findReplaySuite, outcomeFromReplay } from './find-replay';
import { horizonSignature } from '@/lib/discovery/replay-diff';
import { recompeteParityFixtures } from '@/lib/recompete/parity-fixtures';
import { MCP_FIXTURES } from '@/lib/discovery/replay-fixtures';
import type { SuiteContext } from '../types';
import type { ProcessRunner } from './oracle-process';

const ctx = (args: Record<string, string | undefined> = {}): SuiteContext => ({ config: null, outDir: '/tmp', args, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false });
const report = (results: Array<{ name: string; status: 'pass' | 'fail' | 'unmeasured' }>) =>
  `progress line {not json}\n${JSON.stringify({ ok: false, results: results.map((r) => ({ ...r, pass: r.status === 'pass', detail: 'd' })) }, null, 2)}\n`;

describe('verify-oracles suite', () => {
  it('one case per --only check, every check a blocker', () => {
    expect(verifyOraclesSuite().cases().map((c) => c.id)).toEqual([...ORACLE_CHECKS]);
  });
  it('pass only when every record passed; a fail fails; an unmeasured record is ungraded, never a pass', () => {
    expect(outcomeFromOracleJson('scope', report([{ name: 'a', status: 'pass' }, { name: 'b', status: 'pass' }]))).toMatchObject({ pass: true, score: 2, max: 2 });
    expect(outcomeFromOracleJson('scope', report([{ name: 'a', status: 'pass' }, { name: 'b', status: 'fail' }]))).toMatchObject({ pass: false, failures: ['b: d'] });
    expect(outcomeFromOracleJson('scope', report([{ name: 'a', status: 'pass' }, { name: 'b', status: 'unmeasured' }]))).toMatchObject({ pass: null });
    expect(outcomeFromOracleJson('scope', report([])).pass).toBeNull();
    expect(outcomeFromOracleJson('scope', 'no json here').pass).toBeNull();
  });
  it('runs the script with --only <check> --json; no credentials (exit 2) is ungraded', async () => {
    const calls: string[][] = [];
    const run: ProcessRunner = async (_cmd, args) => { calls.push(args); return { code: 2, stdout: '', stderr: '✗ missing NEXT_PUBLIC_SUPABASE_URL' }; };
    const o = await verifyOraclesSuite(run).runCase({ id: 'contacts', blocker: true }, ctx());
    expect(calls[0]).toEqual(expect.arrayContaining(['scripts/verify-oracles.mjs', '--only', 'contacts', '--json']));
    expect(o).toMatchObject({ pass: null, error: expect.stringMatching(/no live credentials: ✗ missing/) });
  });
});

describe('recompete-parity suite', () => {
  it('cases are the parity fixtures (48 on this tree), all blockers', () => {
    const ids = recompeteParitySuite().cases().map((c) => c.id);
    expect(ids).toEqual(recompeteParityFixtures().map((f) => f.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('IDENTICAL and CHURN pass, DIFF fails, a missing fixture is ungraded', () => {
    expect(outcomeFromParityRow('x', { id: 'x', status: 'IDENTICAL', differs: [] }).pass).toBe(true);
    expect(outcomeFromParityRow('x', { id: 'x', status: 'CHURN (identical on re-run)', differs: [] }).pass).toBe(true);
    expect(outcomeFromParityRow('x', { id: 'x', status: 'DIFF', differs: ['pins'] })).toMatchObject({ pass: false, failures: ['differs: pins'] });
    expect(outcomeFromParityRow('x', undefined).pass).toBeNull();
  });
  it('runs the script once per eval run and maps rows by fixture id', async () => {
    let n = 0;
    const [a, b] = recompeteParityFixtures();
    const run: ProcessRunner = async (_cmd, args) => {
      n++;
      writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify([{ id: a.id, status: 'IDENTICAL', differs: [] }, { id: b.id, status: 'DIFF', differs: ['total'] }]));
      return { code: 1, stdout: '', stderr: '' };
    };
    const s = recompeteParitySuite(run);
    expect((await s.runCase({ id: a.id }, ctx())).pass).toBe(true);
    expect((await s.runCase({ id: b.id }, ctx())).pass).toBe(false);
    expect(n).toBe(1);
  });
  it('a run that wrote no report leaves every case ungraded with the error line', async () => {
    const run: ProcessRunner = async () => ({ code: 1, stdout: '', stderr: '    at x\nError: supabaseUrl is required.\n    at y' });
    const o = await recompeteParitySuite(run).runCase({ id: 'gate:nonsense' }, ctx());
    expect(o).toMatchObject({ pass: null, error: expect.stringMatching(/Error: supabaseUrl is required/) });
  });
});

describe('mcp-find-replay suite', () => {
  const h = (matched: number, ids: string[]) => ({ status: 'grounded', matched_count: matched, error: null, evidence_counts: null, items: ids.map((id) => ({ id })) });
  const snap = (open: ReturnType<typeof h>) => ({ horizons: { open_now: open, coming_back: h(0, []), coming_soon: h(0, []) } });

  it('cases are the MCP replay fixtures', () => {
    expect(findReplaySuite(async () => ({})).cases().map((c) => c.id)).toEqual(MCP_FIXTURES.map((f) => f.id));
  });
  it('unchanged passes; an unclassified change fails; a classified change with matching signatures passes', () => {
    const old = { janitorial: snap(h(3, ['a', 'b', 'c'])) };
    expect(outcomeFromReplay('janitorial', old, snap(h(3, ['a', 'b', 'c'])), {})).toMatchObject({ pass: true, axes: { unchanged: true } });
    const changed = snap(h(4, ['a', 'b', 'c', 'd']));
    expect(outcomeFromReplay('janitorial', old, changed, {})).toMatchObject({ pass: false, failures: [expect.stringMatching(/open_now unexplained/)] });
    const cls = { janitorial: { open_now: { cls: 'bug_correction' as const, why: 'fixed recall', before: horizonSignature(old.janitorial.horizons.open_now)!, after: horizonSignature(changed.horizons.open_now)! } } };
    expect(outcomeFromReplay('janitorial', old, changed, cls)).toMatchObject({ pass: true, axes: { unchanged: false } });
    const regression = { janitorial: { open_now: { ...cls.janitorial.open_now, cls: 'unexpected_regression' as const } } };
    expect(outcomeFromReplay('janitorial', old, changed, regression).pass).toBe(false);
  });
  it('a fixture missing from the reference is ungraded; no --snapshot throws (ungraded in the harness)', async () => {
    expect(outcomeFromReplay('janitorial', {}, {}, {}).pass).toBeNull();
    const s = findReplaySuite(async () => ({}));
    await expect(s.runCase(s.cases()[0], ctx())).rejects.toThrow(/needs --snapshot/);
  });
  it('runs find in process against the snapshot, retrying a transient query failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'replay-'));
    const f = MCP_FIXTURES[0];
    const ok = { horizons: { open_now: { status: 'grounded', matched_count: 1, items: [{ identity: { id: 'n1' }, title: 't' }] }, coming_back: { status: 'grounded', matched_count: 0, items: [] }, coming_soon: { status: 'grounded', matched_count: 0, items: [] } } };
    let calls = 0;
    const find = async () => { calls++; if (calls === 1) return { horizons: { open_now: { status: 'unavailable', error: { class: 'query_failed' } } } }; return ok; };
    const { normalizeFindResult } = await import('@/lib/discovery/replay-fixtures');
    writeFileSync(join(dir, 'old.json'), JSON.stringify({ [f.id]: normalizeFindResult(ok) }));
    const o = await findReplaySuite(find).runCase({ id: f.id, input: f.input }, ctx({ snapshot: join(dir, 'old.json') }));
    expect(calls).toBe(2);
    expect(o.pass).toBe(true);
  });
});

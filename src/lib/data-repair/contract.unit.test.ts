import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildPlan, canonical, planHash, readPlan, runRepair, type Json, type RepairSpec } from './contract';

type Pre = { [k: string]: Json; dup_keys: number; extra: string };
type Post = { [k: string]: Json; remaining: number };

function harness(opts: { pre: () => Pre; post?: () => Post; applyThrows?: boolean; rollback?: boolean }) {
  const applied = vi.fn();
  const rolledBack = vi.fn();
  const spec: RepairSpec<Pre, Post> = {
    name: 'test-repair',
    measurePre: async () => opts.pre(),
    plan: (pre) => ({ filter: 'dup txn_ids', count: pre.dup_keys, sample: [{ id: 'a' }, { id: 'b' }], expectedPost: { remaining: 0 }, payload: { ids: ['a', 'b'] } }),
    apply: async (p) => { if (opts.applyThrows) throw new Error('ASSERT failed — rolled back'); applied(p.hash); },
    measurePost: async () => (opts.post ?? (() => ({ remaining: 0 })))(),
    ...(opts.rollback ? { rollback: async () => { rolledBack(); } } : {}),
  };
  return { spec, applied, rolledBack };
}

const dir = () => mkdtempSync(join(tmpdir(), 'repair-'));
const runs = (d: string) => readFileSync(join(d, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
async function dryHash(d: string, pre: Pre) {
  const lines: string[] = [];
  expect(await runRepair(harness({ pre: () => pre }).spec, ['--dry'], (m) => lines.push(m), d)).toBe(0);
  return /--apply --plan ([0-9a-f]{12})/.exec(lines.join('\n'))![1];
}

describe('data-repair contract', () => {
  const PRE: Pre = { dup_keys: 140, extra: '38462048.71' };

  it('--dry prints count/filter/sample/expected, writes the plan file, and writes nothing else', async () => {
    const d = dir();
    const lines: string[] = [];
    const h = harness({ pre: () => PRE });
    expect(await runRepair(h.spec, ['--dry'], (m) => lines.push(m), d)).toBe(0);
    const out = lines.join('\n');
    expect(out).toMatch(/count:\s+140/);
    expect(out).toMatch(/filter:\s+dup txn_ids/);
    expect(out).toMatch(/expected: \{"remaining":0\}/);
    expect(out).toMatch(/sample 2: \{"id":"b"\}/);
    expect(h.applied).not.toHaveBeenCalled();
    expect(readdirSync(d).filter((f) => f.startsWith('test-repair-'))).toHaveLength(1);
  });

  it('--apply --plan with an unchanged pre-state applies, verifies the post-state, and records the run', async () => {
    const d = dir();
    const hash = await dryHash(d, PRE);
    const h = harness({ pre: () => PRE });
    expect(await runRepair(h.spec, ['--apply', '--plan', hash], () => {}, d)).toBe(0);
    expect(h.applied).toHaveBeenCalledTimes(1);
    expect(runs(d)).toMatchObject([{ name: 'test-repair', plan: hash, outcome: 'applied', count: 140 }]);
  });

  it('a drifted pre-state refuses BEFORE any write and records refused_drift', async () => {
    const d = dir();
    const hash = await dryHash(d, PRE);
    const h = harness({ pre: () => ({ dup_keys: 141, extra: '38462100.00' }) });
    const lines: string[] = [];
    expect(await runRepair(h.spec, ['--apply', '--plan', hash], (m) => lines.push(m), d)).toBe(1);
    expect(h.applied).not.toHaveBeenCalled();
    expect(lines.join('\n')).toMatch(/drifted from the approved plan/);
    expect(runs(d)[0].outcome).toBe('refused_drift');
  });

  it('a post-state mismatch fails, runs the rollback hook when present, and records it', async () => {
    const d = dir();
    const hash = await dryHash(d, PRE);
    const h = harness({ pre: () => PRE, post: () => ({ remaining: 3 }), rollback: true });
    expect(await runRepair(h.spec, ['--apply', '--plan', hash], () => {}, d)).toBe(1);
    expect(h.rolledBack).toHaveBeenCalledTimes(1);
    expect(runs(d)[0]).toMatchObject({ outcome: 'post_state_mismatch' });
  });

  it('an apply that throws (self-asserting transaction rolled back) is recorded as apply_failed', async () => {
    const d = dir();
    const hash = await dryHash(d, PRE);
    expect(await runRepair(harness({ pre: () => PRE, applyThrows: true }).spec, ['--apply', '--plan', hash], () => {}, d)).toBe(1);
    expect(runs(d)[0].outcome).toBe('apply_failed');
  });

  it('refuses --apply without --plan, a malformed hash, and an edited plan file', async () => {
    const d = dir();
    expect(await runRepair(harness({ pre: () => PRE }).spec, ['--apply'], () => {}, d)).toBe(1);
    expect(() => readPlan('test-repair', 'xyz', d)).toThrow(/12-hex plan hash/);
    const hash = await dryHash(d, PRE);
    const f = join(d, `test-repair-${hash}.json`);
    const plan = JSON.parse(readFileSync(f, 'utf8'));
    plan.expectedPost = { remaining: 5 };
    writeFileSync(f, JSON.stringify(plan));
    expect(() => readPlan('test-repair', hash, d)).toThrow(/edited after --dry/);
  });

  it('the hash is key-order independent and covers payload; at most 3 sample rows', () => {
    expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 }));
    const base = { name: 'n', filter: 'f', count: 1, sample: [], preState: { x: 1 }, expectedPost: { y: 0 } };
    expect(planHash({ ...base, payload: { ids: ['a'] } })).not.toBe(planHash({ ...base, payload: { ids: ['b'] } }));
    expect(() => buildPlan('n', { x: 1 }, { filter: 'f', count: 4, sample: [1, 2, 3, 4], expectedPost: {} })).toThrow(/at most 3 sample rows/);
  });
});

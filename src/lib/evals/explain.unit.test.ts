import { describe, it, expect } from 'vitest';
import { findFlip, diffFingerprints, isolateCause, explainMarkdown, type Change } from './explain';
import { buildRunFingerprint, type FingerprintSource } from './fingerprint';
import { historyRow, type HistoryRow } from './history';
import type { SuiteRun } from './types';

const src: FingerprintSource = {
  git: { sha: 'a'.repeat(40), dirty: false }, suite: 'ask-mindy', config: 'terra-low',
  staging: { name: 'terra-low', value: { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra' } } }, models: ['openai:gpt-6.1-terra'],
  prompts: { 'case:r10:R1': 'Where should I start?', 'system:research-static': 'You are Mindy.' },
  tools: [{ name: 'find_opportunities' }], cases: ['r10:R1', 'r10:R2'], settings: { runs_per_case: 3 },
};

function row(at: string, r1: boolean | null, over: Partial<FingerprintSource> = {}): HistoryRow {
  const run: SuiteRun = {
    suite: 'ask-mindy', kind: 'model', config: over.config ?? 'terra-low', sha: null, at, runs_per_case: 3, stopped: null,
    fingerprint: buildRunFingerprint({ ...src, ...over }),
    results: [
      { id: 'r10:R1', pass: r1, failures: [], blocker: true, held_out: false, runs: 3, passes: r1 ? 3 : 0 },
      { id: 'r10:R2', pass: true, failures: [], blocker: true, held_out: false, runs: 3, passes: 3 },
    ],
  };
  return historyRow(run);
}

describe('eval --explain (Q15): last passing run vs first failing run', () => {
  it('findFlip: the LAST pass before the FIRST fail after it (ignores an ungraded run in between)', () => {
    const h = [row('2030-01-01T00:00:00Z', true), row('2030-01-02T00:00:00Z', true), row('2030-01-03T00:00:00Z', null), row('2030-01-04T00:00:00Z', false), row('2030-01-05T00:00:00Z', false)];
    const f = findFlip(h, 'r10:R1')!;
    expect(f.lastPass.at).toBe('2030-01-02T00:00:00Z');
    expect(f.firstFail.at).toBe('2030-01-04T00:00:00Z');
    expect(findFlip(h, 'r10:R2')).toBeNull(); // never failed
    expect(findFlip([row('2030-01-01T00:00:00Z', false)], 'r10:R1')).toBeNull(); // no prior pass
  });

  it('diffFingerprints names exactly what changed: model, a named prompt, tools, staging config, a setting, the commit', () => {
    const before = buildRunFingerprint(src);
    const after = buildRunFingerprint({
      ...src, git: { sha: 'b'.repeat(40), dirty: false }, models: ['openai:gpt-6-luna'],
      prompts: { ...src.prompts, 'system:research-static': 'You are Mindy (edited).' },
      tools: [...src.tools!, { name: 'search_contractors' }],
      staging: { name: 'terra-low', value: { env: { CHAT_OPENAI_MODEL: 'gpt-6-luna' } } }, settings: { runs_per_case: 1 },
    });
    const kinds = diffFingerprints(historyFp(before), historyFp(after)).map((c) => `${c.kind}:${c.key ?? ''}`).sort();
    // Same config name, changed resolved value: ONE `staging` change that carries its models (not model + staging).
    expect(kinds).toEqual(['git:', 'prompt:system:research-static', 'setting:runs_per_case', 'staging:', 'tools:'].sort());
    expect(diffFingerprints(historyFp(before), historyFp(before))).toEqual([]);
  });

  it('pass → fail → pass → fail: explains the LATEST regression, not the first', () => {
    const h = [row('2030-01-01T00:00:00Z', true), row('2030-01-02T00:00:00Z', false), row('2030-01-03T00:00:00Z', true), row('2030-01-04T00:00:00Z', false)];
    const f = findFlip(h, 'r10:R1')!;
    expect(f.lastPass.at).toBe('2030-01-03T00:00:00Z');
    expect(f.firstFail.at).toBe('2030-01-04T00:00:00Z');
  });

  it('a single recorded change is labelled NOT replayed (a flaky case could look the same)', async () => {
    const h = [row('2030-01-01T00:00:00Z', true), row('2030-01-02T00:00:00Z', false, { git: { sha: 'c'.repeat(40), dirty: false } })];
    const f = findFlip(h, 'r10:R1')!;
    const changes = diffFingerprints(f.lastPass.fingerprint, f.firstFail.fingerprint);
    const md = explainMarkdown('ask-mindy', 'r10:R1', f, changes, await isolateCause(changes, async () => true));
    expect(md).toMatch(/only RECORDED change, not replayed/);
  });

  it('a config SWITCH is one change (config + its models + its staging value), never three causes', () => {
    const before = buildRunFingerprint(src);
    const after = buildRunFingerprint({ ...src, config: 'luna-low', staging: { name: 'luna-low', value: { env: { CHAT_OPENAI_MODEL: 'gpt-6-luna' } } }, models: ['openai:gpt-6-luna'] });
    const changes = diffFingerprints(historyFp(before), historyFp(after));
    expect(changes.map((c) => c.kind)).toEqual(['config']);
  });

  it('a run with no fingerprint is "unrecorded" and never named as the cause (not a commit change)', async () => {
    const changes = diffFingerprints(historyFp(buildRunFingerprint(src)), null);
    expect(changes).toEqual([expect.objectContaining({ kind: 'unrecorded' })]);
    const r = await isolateCause(changes, async () => true);
    expect(r).toMatchObject({ method: 'inconclusive', cause: [] });
  });

  it('a pass on one preview and a fail on another shows as a change (host hash), without publishing the host', () => {
    const a = historyFp(buildRunFingerprint({ ...src, settings: { runs_per_case: 3, host: 'https://a.vercel.app' } }));
    const b = historyFp(buildRunFingerprint({ ...src, settings: { runs_per_case: 3, host: 'https://b.vercel.app' } }));
    const changes = diffFingerprints(a, b);
    expect(changes.map((c) => `${c.kind}:${c.key}`)).toEqual(['setting:host_sha256']);
    expect(JSON.stringify([a, b])).not.toMatch(/vercel\.app/);
  });

  it('ONE change between the runs: --explain names it, with no re-run needed', async () => {
    const h = [row('2030-01-01T00:00:00Z', true), row('2030-01-02T00:00:00Z', false, { models: ['openai:gpt-6-luna'] })];
    const f = findFlip(h, 'r10:R1')!;
    const changes = diffFingerprints(f.lastPass.fingerprint, f.firstFail.fingerprint);
    expect(changes.map((c) => c.kind)).toEqual(['model']);
    const r = await isolateCause(changes, async () => { throw new Error('must not re-run for a single change'); });
    expect(r).toMatchObject({ cause: [{ kind: 'model' }], method: 'single-change' });
    expect(explainMarkdown('ask-mindy', 'r10:R1', f, changes, r)).toMatch(/caused by: model/i);
  });

  it('SEVERAL changes: re-runs each alone and names the one that flips the case', async () => {
    const h = [row('2030-01-01T00:00:00Z', true), row('2030-01-02T00:00:00Z', false, {
      models: ['openai:gpt-6-luna'], settings: { runs_per_case: 1 }, prompts: { ...src.prompts, 'system:research-static': 'You are Mindy (edited).' },
    })];
    const f = findFlip(h, 'r10:R1')!;
    const changes = diffFingerprints(f.lastPass.fingerprint, f.firstFail.fingerprint);
    expect(changes).toHaveLength(3);
    const tried: string[] = [];
    // Synthetic runner: the case fails only when the prompt change is applied.
    const runner = async (applied: Change) => { tried.push(`${applied.kind}:${applied.key ?? ''}`); return applied.kind !== 'prompt'; };
    const r = await isolateCause(changes, runner);
    expect(tried.sort()).toEqual(['model:', 'prompt:system:research-static', 'setting:runs_per_case'].sort());
    expect(r.method).toBe('isolated');
    expect(r.cause).toEqual([expect.objectContaining({ kind: 'prompt', key: 'system:research-static' })]);
    expect(explainMarkdown('ask-mindy', 'r10:R1', f, changes, r)).toMatch(/caused by: prompt system:research-static/i);
  });

  it('a change the runner cannot apply alone (e.g. a new commit) is reported as not isolatable, never guessed', async () => {
    const changes: Change[] = [{ kind: 'git', before: 'a'.repeat(40), after: 'b'.repeat(40) }, { kind: 'model', before: 'x', after: 'y' }];
    const r = await isolateCause(changes, async (c) => (c.kind === 'git' ? null : true));
    expect(r.cause).toEqual([]);
    expect(r.notIsolatable).toEqual([expect.objectContaining({ kind: 'git' })]);
    expect(r.method).toBe('inconclusive');
  });

  it('no change at all between pass and fail: says so (flaky or outside the fingerprint), never invents a cause', async () => {
    const r = await isolateCause([], async () => true);
    expect(r).toMatchObject({ cause: [], method: 'no-change' });
  });
});

function historyFp(fp: ReturnType<typeof buildRunFingerprint>): HistoryRow['fingerprint'] {
  return historyRow({ suite: 's', kind: 'model', config: fp.config, sha: null, at: '2030-01-01T00:00:00Z', runs_per_case: 1, stopped: null, fingerprint: fp, results: [] }).fingerprint;
}

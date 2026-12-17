import { describe, it, expect } from 'vitest';
import { buildRunFingerprint, stagingConfigFingerprint, toolListHash, type FingerprintSource } from './fingerprint';
import { runSuite } from './harness';
import type { EvalCase, Suite, SuiteContext } from './types';

const base: FingerprintSource = {
  git: { sha: 'a'.repeat(40), dirty: false },
  suite: 'ask-mindy',
  config: 'terra-low',
  staging: { name: 'terra-low', value: { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra' }, answerReasoningEffort: 'low' } },
  models: ['openai:gpt-6.1-terra'],
  prompts: { 'case:r10:R1': 'Where should I start?', 'system:research': 'You are Mindy…' },
  tools: [{ name: 'find_opportunities', inputSchema: { type: 'object' } }],
  cases: ['r10:R1', 'r10:R2'],
};

describe('run fingerprint (Q13): git SHA, model ids, prompt hashes, tool-list hash, staging config', () => {
  it('records every part, hashes prompts individually, and derives a stable id', () => {
    const fp = buildRunFingerprint(base);
    expect(fp.git_sha).toBe('a'.repeat(40));
    expect(fp.git_dirty).toBe(false);
    expect(fp.models).toEqual(['openai:gpt-6.1-terra']);
    expect(Object.keys(fp.prompts).sort()).toEqual(['case:r10:R1', 'system:research']);
    expect(fp.prompts['case:r10:R1']).toMatch(/^[0-9a-f]{64}$/);
    expect(fp.tools).toMatch(/^[0-9a-f]{64}$/);
    expect(fp.staging_config).toMatchObject({ name: 'terra-low' });
    expect(fp.staging_config.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(fp.id).toMatch(/^[0-9a-f]{64}$/);
    expect(buildRunFingerprint(base).id).toBe(fp.id); // deterministic
  });

  it('the id changes when ANY part changes (so a changed run is never mistaken for the same run)', () => {
    const id = buildRunFingerprint(base).id;
    const variants: FingerprintSource[] = [
      { ...base, git: { sha: 'b'.repeat(40), dirty: false } },
      { ...base, git: { sha: base.git.sha, dirty: true } },
      { ...base, models: ['openai:gpt-6-luna'] },
      { ...base, prompts: { ...base.prompts, 'system:research': 'You are Mindy (edited)…' } },
      { ...base, tools: [...base.tools!, { name: 'search_contractors' }] },
      { ...base, staging: { name: 'terra-low', value: { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra' }, answerReasoningEffort: 'medium' } } },
      { ...base, config: 'luna-low', staging: { name: 'luna-low', value: { env: { CHAT_OPENAI_MODEL: 'gpt-6-luna' } } } },
      { ...base, cases: ['r10:R1'] },
    ];
    for (const v of variants) expect(buildRunFingerprint(v).id).not.toBe(id);
  });

  it('is independent of key and list order where order carries no meaning', () => {
    const shuffled: FingerprintSource = {
      ...base,
      prompts: { 'system:research': base.prompts['system:research'], 'case:r10:R1': base.prompts['case:r10:R1'] },
      tools: [{ inputSchema: { type: 'object' }, name: 'find_opportunities' }],
      cases: ['r10:R2', 'r10:R1'],
      staging: { name: 'terra-low', value: { answerReasoningEffort: 'low', env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra' } } },
    };
    expect(buildRunFingerprint(shuffled).id).toBe(buildRunFingerprint(base).id);
    expect(toolListHash([{ name: 'b' }, { name: 'a' }])).toBe(toolListHash([{ name: 'a' }, { name: 'b' }]));
  });

  it('unknown is never a value: a missing SHA, model list or tool list stays null (not "" or [])', () => {
    const fp = buildRunFingerprint({ ...base, git: { sha: null, dirty: null }, models: null, tools: null, staging: null });
    expect(fp.git_sha).toBeNull();
    expect(fp.git_dirty).toBeNull();
    expect(fp.models).toBeNull();
    expect(fp.tools).toBeNull();
    expect(fp.staging_config).toEqual({ name: null, hash: null });
    // …and "unknown" is distinguishable from "known to be empty".
    expect(buildRunFingerprint({ ...base, tools: [] }).tools).not.toBeNull();
    expect(buildRunFingerprint({ ...base, models: [] }).id).not.toBe(fp.id);
  });

  it('stagingConfigFingerprint hashes the resolved config, not just its name', () => {
    const a = stagingConfigFingerprint('current', { env: {} });
    const b = stagingConfigFingerprint('current', { env: { CHAT_OPENAI_MODEL: 'gpt-6-luna' } });
    expect(a.name).toBe('current');
    expect(a.hash).not.toBe(b.hash);
  });
});

describe('runSuite carries the fingerprint into the run (summary + run file)', () => {
  it('attaches the fingerprint passed in, unchanged', async () => {
    const ctx: SuiteContext = { config: null, outDir: '/tmp', args: {}, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false };
    const suite: Suite<EvalCase> = { name: 't', kind: 'deterministic', description: 't', cases: () => [{ id: 'a' }], runCase: async (c) => ({ id: c.id, pass: true, failures: [] }) };
    const fp = buildRunFingerprint({ ...base, suite: 't', config: null, staging: null, models: null, tools: null, prompts: {}, cases: ['a'] });
    const run = await runSuite(suite, ctx, { fingerprint: fp });
    expect(run.fingerprint).toEqual(fp);
    expect((await runSuite(suite, ctx)).fingerprint).toBeNull();
  });
});

describe('suiteRunFingerprint: per-suite fingerprint from the frozen case list + the suite inputs', () => {
  const ctx = (config: string | null): SuiteContext => ({ config, outDir: '/tmp', args: {}, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false });
  const cases: Array<EvalCase & { ask?: string }> = [{ id: 'a', ask: 'one' }, { id: 'b', ask: 'two' }, { id: 'r', ask: 'old', retired: 'gone' }];
  const mk = (inputs?: Suite['fingerprintInputs'], cs = cases): Suite<EvalCase> => ({ name: 's', kind: 'deterministic', description: 's', cases: () => cs, runCase: async (c) => ({ id: c.id, pass: true, failures: [] }), ...(inputs ? { fingerprintInputs: inputs } : {}) });
  const git = { sha: 'c'.repeat(40), dirty: false };

  it('hashes every non-retired case input; a changed case input changes the id; --only narrows it', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const fp = suiteRunFingerprint(mk(), ctx(null), { git });
    expect(Object.keys(fp.prompts).sort()).toEqual(['case:a', 'case:b']);
    expect(fp.models).toBeNull(); // the suite declares none: unknown, not []
    expect(fp.tools).toBeNull();
    expect(suiteRunFingerprint(mk(undefined, [{ id: 'a', ask: 'ONE' } as EvalCase, cases[1]]), ctx(null), { git }).id).not.toBe(fp.id);
    expect(Object.keys(suiteRunFingerprint(mk(), ctx(null), { git, only: new Set(['b']) }).prompts)).toEqual(['case:b']);
  });

  it('merges the suite inputs (system prompts, tools, models, staging) into the fingerprint', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const fp = suiteRunFingerprint(mk(() => ({ prompts: { 'system:x': 'S' }, tools: [{ name: 't' }], models: ['openai:m'], staging: { name: 'cfg', value: { env: {} } } })), ctx('cfg'), { git });
    expect(Object.keys(fp.prompts).sort()).toEqual(['case:a', 'case:b', 'system:x']);
    expect(fp.tools).toMatch(/^[0-9a-f]{64}$/);
    expect(fp.models).toEqual(['openai:m']);
    expect(fp.staging_config.name).toBe('cfg');
    expect(fp.config).toBe('cfg');
  });

  it('ask-mindy requestedModels: explicit models only; none requested → null (the server default is unknown here)', async () => {
    const { requestedModels } = await import('./suites/ask-mindy');
    expect(requestedModels({ env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_ANSWER_FALLBACKS: 'openai:gpt-6-luna, groq:openai/gpt-oss-120b' } }))
      .toEqual(['openai:gpt-6.1-terra', 'fallback:openai:gpt-6-luna', 'fallback:groq:openai/gpt-oss-120b']);
    expect(requestedModels({ env: {}, answerPrimary: 'forced-failure' })).toEqual(['answer-primary:forced-failure']);
    expect(requestedModels({ env: { ASK_MINDY_RESEARCH_MODEL: 'claude-haiku-5-5' } })).toEqual(['research:anthropic:claude-haiku-5-5']);
    expect(requestedModels({ env: {} })).toBeNull();
  });
});

describe('settings that can change a verdict are in the fingerprint (Codex pre-check on #3032)', () => {
  const ctx = (args: Record<string, string | undefined> = {}, config: string | null = null): SuiteContext => ({ config, outDir: '/tmp', args, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false });
  const git = { sha: 'd'.repeat(40), dirty: false };

  it('runs per case: --runs 1 and --runs 3 never share an id', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const s: Suite<EvalCase> = { name: 'm', kind: 'model', description: 'm', cases: () => [{ id: 'a' }], runCase: async (c) => ({ id: c.id, pass: true, failures: [] }) };
    const one = suiteRunFingerprint(s, ctx(), { git, runs: 1 });
    const three = suiteRunFingerprint(s, ctx(), { git, runs: 3 });
    expect(one.settings).toMatchObject({ runs_per_case: 1 });
    expect(three.settings).toMatchObject({ runs_per_case: 3 });
    expect(one.id).not.toBe(three.id);
    expect(suiteRunFingerprint(s, ctx(), { git }).settings).toMatchObject({ runs_per_case: 3 }); // model default
  });

  it('ask-mindy: the target host and the judge (on/off + model) change the id', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const { askMindySuite } = await import('./suites/ask-mindy');
    const suite = askMindySuite() as unknown as Suite<EvalCase>;
    const a = suiteRunFingerprint(suite, ctx({ host: 'https://a.vercel.app' }, 'current'), { git });
    const b = suiteRunFingerprint(suite, ctx({ host: 'https://b.vercel.app' }, 'current'), { git });
    const judged = suiteRunFingerprint(suite, ctx({ host: 'https://a.vercel.app', judge: 'true' }, 'current'), { git });
    expect(a.settings).toMatchObject({ host: 'https://a.vercel.app', judge_sha256: null });
    expect(a.id).not.toBe(b.id);
    expect(judged.settings?.judge_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(judged.settings).not.toHaveProperty('judge'); // never the raw value (it can be a mis-set credential)
    expect(judged.id).not.toBe(a.id);
  });

  it('the summary line says when the dirty state is unknown (never prints it as clean)', async () => {
    const { summaryMarkdown, summarize } = await import('./harness');
    const fp = buildRunFingerprint({ ...base, git: { sha: 'e'.repeat(40), dirty: null } });
    const run = { suite: 's', kind: 'deterministic' as const, config: null, sha: null, at: '2030-01-01T00:00:00Z', runs_per_case: 1, results: [], stopped: null, fingerprint: fp };
    expect(summaryMarkdown(summarize(run), fp)).toContain('(dirty state unknown)');
    expect(summaryMarkdown(summarize(run), { ...fp, git_dirty: false })).not.toContain('dirty');
  });
});

describe('pre-check @ 33672dda: no secret in a fingerprint; judge/budget parity; repeated objects kept', () => {
  const ctx = (args: Record<string, string | undefined> = {}, config: string | null = 'current'): SuiteContext => ({ config, outDir: '/tmp', args, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false });
  const git = { sha: 'f'.repeat(40), dirty: false };

  it('P0: a --host with credentials or a token is recorded as its origin only', async () => {
    const { safeHost } = await import('./fingerprint');
    expect(safeHost('https://user:pass@x.vercel.app/path?x-vercel-protection-bypass=SECRET#f')).toBe('https://x.vercel.app');
    expect(safeHost('http://localhost:3000/?token=abc')).toBe('http://localhost:3000');
    expect(safeHost('not a url')).toBeNull();
    expect(safeHost(undefined)).toBeNull();
    const { suiteRunFingerprint } = await import('./harness');
    const { askMindySuite } = await import('./suites/ask-mindy');
    const fp = suiteRunFingerprint(askMindySuite() as unknown as Suite<EvalCase>, ctx({ host: 'https://u:p@x.vercel.app/?bypass=SECRET' }), { git });
    expect(JSON.stringify(fp)).not.toMatch(/SECRET|u:p@/);
    expect(fp.settings?.host).toBe('https://x.vercel.app');
  });

  it('P1: the judge is recorded exactly when the suite judges (any --judge value)', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const { askMindySuite } = await import('./suites/ask-mindy');
    const s = askMindySuite() as unknown as Suite<EvalCase>;
    expect(suiteRunFingerprint(s, ctx({ host: 'https://x.vercel.app', judge: 'false' }), { git }).settings?.judge_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(suiteRunFingerprint(s, ctx({ host: 'https://x.vercel.app' }), { git }).settings?.judge_sha256).toBeNull();
  });

  it('P0/P1 @ 64efd485: two different judge models get different hashes, and neither raw value is recorded', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const { askMindySuite } = await import('./suites/ask-mindy');
    const s = askMindySuite() as unknown as Suite<EvalCase>;
    const prev = process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL;
    try {
      process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL = 'openaiXa9fKq2LmZ7tR4vB9xY';
      const one = suiteRunFingerprint(s, ctx({ host: 'https://x.vercel.app', judge: 'true' }), { git });
      process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL = 'openaiQq1wErTyUiOp3asDfG';
      const two = suiteRunFingerprint(s, ctx({ host: 'https://x.vercel.app', judge: 'true' }), { git });
      expect(one.settings?.judge_sha256).not.toBe(two.settings?.judge_sha256);
      expect(JSON.stringify([one, two])).not.toMatch(/openaiXa9f|openaiQq1w/);
    } finally {
      if (prev === undefined) delete process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL; else process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL = prev;
    }
  });

  it('P1: a model run budget is in the fingerprint; deterministic suites carry none', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const model: Suite<EvalCase> = { name: 'm', kind: 'model', description: 'm', cases: () => [{ id: 'a' }], runCase: async (c) => ({ id: c.id, pass: true, failures: [] }) };
    expect(suiteRunFingerprint(model, ctx(), { git, budgetUsd: 1 }).id).not.toBe(suiteRunFingerprint(model, ctx(), { git, budgetUsd: 10 }).id);
    const det: Suite<EvalCase> = { ...model, kind: 'deterministic' };
    expect(suiteRunFingerprint(det, ctx(), { git, budgetUsd: 1 }).settings).not.toHaveProperty('budget_usd');
  });

  it('P1: a case that reuses one object in two fields keeps both (never dropped)', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const shared = { k: 1 };
    const mk = (c: EvalCase): Suite<EvalCase> => ({ name: 's', kind: 'deterministic', description: 's', cases: () => [c], runCase: async (x) => ({ id: x.id, pass: true, failures: [] }) });
    const both = suiteRunFingerprint(mk({ id: 'a', x: shared, y: shared } as EvalCase), ctx(null), { git });
    const onlyX = suiteRunFingerprint(mk({ id: 'a', x: shared } as EvalCase), ctx(null), { git });
    expect(both.prompts['case:a']).not.toBe(onlyX.prompts['case:a']);
  });
});

describe('W0-2a: the judge rubric and judge identity are in a judged run fingerprint (evaluation principle 8)', () => {
  const ctx = (args: Record<string, string | undefined> = {}): SuiteContext => ({ config: 'current', outDir: '/tmp', args, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false });
  const git = { sha: 'f'.repeat(40), dirty: false };
  const judged = { host: 'https://x.vercel.app', judge: 'true' };

  /** The ask-mindy suite as built against a judge module whose rubric differs from the real one by `edit`. */
  async function suiteWithRubric(edit: ((r: { extract: { system: string; schema: unknown }; check: { system: string; schema: unknown } }) => typeof r) | null) {
    const { vi } = await import('vitest');
    vi.resetModules();
    if (edit) {
      vi.doMock('@/lib/chat/eval/benchmark-judge', async (importOriginal) => {
        const real = await importOriginal<typeof import('@/lib/chat/eval/benchmark-judge')>();
        return { ...real, judgeRubricSha256: () => real.judgeRubricSha256(edit(JSON.parse(JSON.stringify(real.JUDGE_RUBRIC)))) };
      });
    } else vi.doUnmock('@/lib/chat/eval/benchmark-judge');
    const { suiteRunFingerprint } = await import('./harness');
    const { askMindySuite } = await import('./suites/ask-mindy');
    const s = askMindySuite() as unknown as Suite<EvalCase>;
    vi.doUnmock('@/lib/chat/eval/benchmark-judge');
    return (args: Record<string, string | undefined>) => suiteRunFingerprint(s, ctx(args), { git });
  }

  it('identical runs except the judge rubric text get different ids', async () => {
    const real = (await suiteWithRubric(null))(judged);
    const edited = (await suiteWithRubric((r) => ({ ...r, check: { ...r.check, system: `${r.check.system}\nAlso flag tone.` } })))(judged);
    expect(real.settings?.judge_rubric_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(edited.settings?.judge_rubric_sha256).not.toBe(real.settings?.judge_rubric_sha256);
    expect(edited.id).not.toBe(real.id);
    // Only the rubric differs: every other part of the fingerprint is the same.
    const { id: _a, settings: sa, ...ra } = real; const { id: _b, settings: sb, ...rb } = edited;
    void _a; void _b;
    expect(rb).toEqual(ra);
    expect({ ...sb, judge_rubric_sha256: null }).toEqual({ ...sa, judge_rubric_sha256: null });
  });

  it('identical runs except the judge model get different ids; the second judge is recorded as none', async () => {
    const run = await suiteWithRubric(null);
    const prev = process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL;
    try {
      process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL = 'claude-opus-5-5';
      const one = run(judged);
      process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL = 'google/gemini-4-neon';
      const two = run(judged);
      expect(two.id).not.toBe(one.id);
      expect(one.settings?.judge_rubric_sha256).toBe(two.settings?.judge_rubric_sha256);
      expect(one.settings).toHaveProperty('secondary_judge_sha256', null);
    } finally {
      if (prev === undefined) delete process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL; else process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL = prev;
    }
  });

  it('runs graded against different benchmark reference sets get different ids; no reference dir adds nothing', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const run = await suiteWithRubric(null);
    const prev = process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR;
    try {
      delete process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR;
      const none = run(judged);
      expect(none.settings).not.toHaveProperty('baseline_set_sha256');
      const a = mkdtempSync(join(tmpdir(), 'ref-a-')); writeFileSync(join(a, 'B1.json'), '{"answer":"one"}');
      const b = mkdtempSync(join(tmpdir(), 'ref-b-')); writeFileSync(join(b, 'B1.json'), '{"answer":"two"}');
      process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR = a; const ra = run(judged);
      process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR = b; const rb = run(judged);
      expect(ra.settings?.baseline_set_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(rb.id).not.toBe(ra.id);
      expect(ra.id).not.toBe(none.id);
    } finally {
      if (prev === undefined) delete process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR; else process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR = prev;
    }
  });

  it('a run without --judge keeps exactly the fingerprint settings it had before W0-2a (same id)', async () => {
    const fp = (await suiteWithRubric(null))({ host: 'https://x.vercel.app' });
    // The settings main recorded for this run, key for key: nothing judge-related is added when nothing is judged.
    expect(fp.settings).toEqual({ host: 'https://x.vercel.app', judge_sha256: null, profile_trade_sha256: null, runs_per_case: 3 });
    // And the id formula over judge-less settings is main's (pinned from origin/main).
    expect(buildRunFingerprint({ git: { sha: 'a'.repeat(40), dirty: false }, suite: 'ask-mindy', config: null, staging: null, models: null, prompts: { 'case:x': 'q' }, tools: null, cases: ['x'], settings: { host: 'https://x.vercel.app', judge_sha256: null, profile_trade_sha256: null, runs_per_case: 1 } }).id)
      .toBe('9333a4d2e03a6668f31bc7392135ffb5ac6fa056fa671ee27574ca7b89b91294');
  });
});

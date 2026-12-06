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
    expect(a.settings).toMatchObject({ host: 'https://a.vercel.app', judge: null });
    expect(a.id).not.toBe(b.id);
    expect(judged.settings?.judge).toEqual(expect.any(String));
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

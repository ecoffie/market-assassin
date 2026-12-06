import { describe, expect, it } from 'vitest';
import { buildFingerprint, fingerprintLine, stableJson, withObservedModels } from './fingerprint';
import { aggregate, summarize, summaryMarkdown } from './harness';
import { declaredModels, askMindyPromptText } from './suites/ask-mindy';
import { STAGING_MODEL_CONFIGS } from '@/lib/chat/staging-model-config';
import type { EvalCase, SuiteRun } from './types';
import { existsSync, readFileSync } from 'node:fs';
import { EXTRACTION_PIPELINE_FILES } from './extraction/run';
import { suiteRegistry } from './registry';

const cases: EvalCase[] = [{ id: 'a' }, { id: 'b', blocker: true }];
const files: Record<string, string> = { 'src/p.ts': 'export const v = 1;' };
const base = {
  suite: 's', kind: 'deterministic' as const, config: null, cases,
  parts: { prompts: { a: 'hello', b: 'world' }, tools: [{ name: 't1' }], pipelineFiles: ['src/p.ts'] },
  git: { sha: 'abc123', dirty: false },
  readFile: (f: string) => files[f] ?? null,
};

describe('run fingerprint', () => {
  it('is deterministic and key-order independent', () => {
    expect(buildFingerprint(base).id).toBe(buildFingerprint(base).id);
    expect(stableJson({ b: 1, a: { d: 2, c: 3 } })).toBe(stableJson({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it('changing ONE prompt changes exactly that case hash, the set hash and the id', () => {
    const a = buildFingerprint(base);
    const b = buildFingerprint({ ...base, parts: { ...base.parts, prompts: { a: 'hello', b: 'world!' } } });
    expect(b.prompts.by_case.a).toBe(a.prompts.by_case.a);
    expect(b.prompts.by_case.b).not.toBe(a.prompts.by_case.b);
    expect(b.prompts.set_hash).not.toBe(a.prompts.set_hash);
    expect(b.id).not.toBe(a.id);
  });

  it('tools, config definition, pipeline file content, git SHA and dirty flag each change the id', () => {
    const id = buildFingerprint(base).id;
    expect(buildFingerprint({ ...base, parts: { ...base.parts, tools: [{ name: 't2' }] } }).id).not.toBe(id);
    expect(buildFingerprint({ ...base, parts: { ...base.parts, configDefinition: { model: 'm' } } }).id).not.toBe(id);
    expect(buildFingerprint({ ...base, readFile: () => 'export const v = 2;' }).id).not.toBe(id);
    expect(buildFingerprint({ ...base, git: { sha: 'def456', dirty: false } }).id).not.toBe(id);
    expect(buildFingerprint({ ...base, git: { sha: 'abc123', dirty: true } }).id).not.toBe(id);
  });

  it('a missing pipeline file is recorded, never skipped', () => {
    const fp = buildFingerprint({ ...base, parts: { ...base.parts, pipelineFiles: ['src/p.ts', 'gone.ts'] } });
    expect(fp.pipeline?.files['gone.ts']).toBe('missing');
  });

  it('without declared prompts, each case itself is hashed; without tools, tools is null', () => {
    const fp = buildFingerprint({ ...base, parts: undefined });
    expect(fp.prompts.count).toBe(2);
    expect(fp.tools).toBeNull();
    expect(fp.pipeline).toBeNull();
    expect(buildFingerprint({ ...base, parts: undefined, cases: [{ id: 'a' }, { id: 'b' }] }).prompts.by_case.b)
      .not.toBe(fp.prompts.by_case.b); // the blocker flag is part of case b
  });

  it('observed models are the union over cases and do not change the id (the id covers inputs only)', () => {
    const fp = buildFingerprint(base);
    const obs = withObservedModels(fp, [{ models: ['gpt-x', 'gpt-y'] }, { models: ['gpt-x'] }, {}]);
    expect(obs.models.observed).toEqual(['gpt-x', 'gpt-y']);
    expect(obs.id).toBe(fp.id);
    expect(withObservedModels(fp, [{}]).models.observed).toBeNull();
  });

  it('aggregate unions models across k runs; the summary carries the fingerprint line', () => {
    const r = aggregate({ id: 'a' }, [{ id: 'a', pass: true, failures: [], models: ['m1'] }, { id: 'a', pass: true, failures: [], models: ['m2', 'm1'] }], 2);
    expect(r.models).toEqual(['m1', 'm2']);
    const fp = withObservedModels(buildFingerprint(base), [r]);
    const run: SuiteRun = { suite: 's', kind: 'deterministic', config: null, sha: 'abc123', at: '2015-01-01T00:00:00Z', runs_per_case: 2, results: [r], stopped: null, fingerprint: fp };
    const md = summaryMarkdown(summarize(run));
    expect(md).toContain(`fingerprint ${fp.id}`);
    expect(md).toContain('models m1,m2 ·');
    expect(fingerprintLine({ ...fp, git: { sha: 'abc12345678', dirty: true } })).toContain('sha abc12345+dirty');
  });

  it('ask-mindy declares the config models and sends each case prompt', () => {
    expect(declaredModels(STAGING_MODEL_CONFIGS['luna-low'])).toEqual(['gpt-6-luna', 'openai:gpt-4o-mini']);
    expect(declaredModels(STAGING_MODEL_CONFIGS.current)).toEqual(['(deployment default)']);
    expect(declaredModels(null)).toEqual([]);
    expect(askMindyPromptText({ id: 'r10:x', set: 'r10', scenario: { prompt: 'Who buys janitorial?' } as never })).toBe('Who buys janitorial?');
  });

  it('every declared pipeline file exists, so a real run never hashes "missing" (extraction and every suite)', async () => {
    for (const f of EXTRACTION_PIPELINE_FILES) expect(existsSync(f), f).toBe(true);
    for (const [name, make] of Object.entries(suiteRegistry())) {
      const s = make();
      if (!s.fingerprint || s.kind === 'model') continue; // the model suite imports the live tool registry; covered below
      const parts = await s.fingerprint(null);
      for (const f of parts.pipelineFiles ?? []) expect(existsSync(f), `${name}: ${f}`).toBe(true);
    }
  });

  it('the extraction fingerprint changes when a pipeline prompt/code file changes', () => {
    const real = (f: string) => readFileSync(f, 'utf8');
    const mk = (read: (f: string) => string | null) => buildFingerprint({
      suite: 'extraction', kind: 'model', config: 'm', cases: [{ id: 'n1' }],
      parts: { models: ['m'], pipelineFiles: [...EXTRACTION_PIPELINE_FILES] }, git: { sha: 'x', dirty: false }, readFile: read,
    });
    const a = mk(real);
    const b = mk((f) => (f.endsWith('compliance-matrix.ts') ? real(f) + '\n// prompt edit' : real(f)));
    expect(b.pipeline?.files['src/lib/proposal/compliance-matrix.ts']).not.toBe(a.pipeline?.files['src/lib/proposal/compliance-matrix.ts']);
    expect(b.id).not.toBe(a.id);
  });
});

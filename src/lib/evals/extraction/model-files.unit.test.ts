import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateModelSpec, type ModelSpec } from './model-client';

const DIR = join(process.cwd(), 'scripts', 'extraction-eval');

describe.each(['models.json', 'models-openrouter.json'])('%s', (file) => {
  const models = (JSON.parse(readFileSync(join(DIR, file), 'utf8')) as { models: ModelSpec[] }).models;

  it('lists valid, uniquely named models', () => {
    expect(models.length).toBeGreaterThan(0);
    expect(models.flatMap(validateModelSpec)).toEqual([]);
    expect(new Set(models.map((m) => m.id)).size).toBe(models.length);
  });

  it('says where every price came from', () => {
    for (const m of models) expect(m.price_source, m.id).toBeTruthy();
  });
});

describe('models-openrouter.json', () => {
  const models = (JSON.parse(readFileSync(join(DIR, 'models-openrouter.json'), 'utf8')) as { models: ModelSpec[] }).models;

  it('pins each production baseline to its production provider, with no fallback', () => {
    const baselines = models.filter((m) => m.id.startsWith('baseline/'));
    expect(baselines.map((m) => m.model)).toEqual([
      'meta-llama/llama-3.1-8b-instruct',
      'meta-llama/llama-3.3-70b-instruct',
      'openai/gpt-4o-mini',
    ]);
    for (const m of baselines) {
      expect(m.extra_body?.provider, m.id).toMatchObject({ allow_fallbacks: false });
    }
  });
});

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertAllowedSystems, benchmarkModelId } from '../../scripts/eval/mcp-arm/model-guard.mts';

const DIR = join(__dirname, '../../scripts/eval/mcp-arm');

describe('benchmark model-maker guard', () => {
  it('refuses a Chinese-origin model before any request', () => {
    expect(() => assertAllowedSystems([{ id: 'q', model: 'qwen/qwen3-235b' }])).toThrow(/qwen/);
    expect(() => assertAllowedSystems([{ id: 'd', model: 'deepseek/deepseek-r1-distill-llama-70b' }])).toThrow(/deepseek/);
  });
  it('reads a Bedrock vendor prefix as the maker', () => {
    expect(benchmarkModelId('openai.gpt-oss-120b-1:0')).toBe('openai/gpt-oss-120b-1:0');
    expect(() => assertAllowedSystems([{ id: 'b', model: 'openai.gpt-oss-120b-1:0' }])).not.toThrow();
  });
  it('every committed systems file passes', () => {
    for (const f of readdirSync(DIR).filter((x) => /^systems.*\.json$/.test(x))) {
      const { systems } = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
      expect(() => assertAllowedSystems(systems), f).not.toThrow();
    }
  });
});

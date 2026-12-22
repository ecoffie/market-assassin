import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@/lib/llm/usage-cost', () => ({ recordLlmUsage: vi.fn(), perplexityUsageFields: () => ({}) }));

/** Perplexity model IDs that no longer serve ("Invalid model" since February 2025). */
const RETIRED_PERPLEXITY = [
  'llama-3.1-sonar-small-128k-online',
  'llama-3.1-sonar-large-128k-online',
  'llama-3.1-sonar-huge-128k-online',
  'llama-3.1-sonar-small-128k-chat',
  'llama-3.1-sonar-large-128k-chat',
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p, out); }
    else if (/\.(tsx?|mts)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('Perplexity models', () => {
  it('no source file or script sends a retired Perplexity model', () => {
    const offenders: string[] = [];
    for (const f of [...walk('src'), ...walk('scripts')]) {
      const text = readFileSync(f, 'utf8');
      for (const id of RETIRED_PERPLEXITY) if (text.includes(`'${id}'`) || text.includes(`"${id}"`)) offenders.push(`${f}: ${id}`);
    }
    expect(offenders).toEqual([]);
  });

  it('agency intel verification sends the current sonar model', async () => {
    vi.stubEnv('PERPLEXITY_API_KEY', 'test-key');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"verified": true, "confidence": 90, "sources": [], "notes": "ok"}' } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { verifyIntelligence, PERPLEXITY_VERIFY_MODEL } = await import('./verifier');
    expect(PERPLEXITY_VERIFY_MODEL).toBe('sonar');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await verifyIntelligence({ agency_name: 'Test Agency', intel_type: 'pain_point', title: 't', description: 'd' } as any);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('sonar');
  });
});

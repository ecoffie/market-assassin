/**
 * Orbital's owner bucket uses the same file classifier as the merge gate.
 * A script is HIGH when its added lines introduce --apply or --go, and that
 * signal lives in the patch. Dropping the patch makes the PR look MEDIUM.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyMerge } from '@/lib/release/merge-tier';

const sources = readFileSync(join(__dirname, 'sources.ts'), 'utf8');

describe('Orbital approval readiness keeps the file patch', () => {
  it('an added script whose patch contains --apply needs owner approval', () => {
    const call = sources.slice(sources.indexOf('classifyMerge('), sources.indexOf('classifyMerge(') + 260);
    expect(call).toMatch(/patch/);
    const kept = classifyMerge([{
      filename: 'scripts/customer-export.ts',
      status: 'added',
      patch: "@@ -0,0 +1 @@\n+process.argv.includes('--apply')\n",
    }], []);
    const dropped = classifyMerge([{ filename: 'scripts/customer-export.ts', status: 'added' }], []);
    expect(kept.tier).toBe('HIGH');
    expect(kept.needsOwner).toBe(true);
    expect(dropped.needsOwner).toBe(false);
  });

  it('forwards previous_filename so a rename out of a HIGH or Eric-only path keeps its tier', () => {
    const call = sources.slice(sources.indexOf('classifyMerge('), sources.indexOf('classifyMerge(') + 260);
    expect(call).toMatch(/previous_filename/);
    for (const from of ['.github/workflows/merge-gate.yml', 'src/lib/api-auth.ts']) {
      const kept = classifyMerge([{ filename: 'docs/x.md', status: 'renamed', previous_filename: from }], []);
      expect(kept).toMatchObject({ tier: 'HIGH', needsOwner: true, needsCodex: true });
    }
    const eric = classifyMerge([{ filename: 'docs/x.md', status: 'renamed', previous_filename: 'docs/strategy/MINDY-OPERATING-THESIS.md' }], []);
    expect(eric).toMatchObject({ tier: 'ERIC_ONLY', needsOwner: true });
    const dropped = classifyMerge([{ filename: 'docs/x.md', status: 'renamed' }], []);
    expect(dropped.tier).toBe('LOW');
  });
});

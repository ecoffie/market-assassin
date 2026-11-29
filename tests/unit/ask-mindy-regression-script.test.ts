import { describe, it, expect } from 'vitest';
import { selectPrompts } from '../../scripts/ask-mindy-regression';
import { regressionPrompts } from '../../src/lib/chat/eval/regression-run';

const all = regressionPrompts(
  [{ id: 'C1', group: 'A', prompt: 'a', surface: 'app' }, { id: 'C31', group: 'F', prompt: 'b', surface: 'app', follow_up_of: 'C1' }, { id: 'C2', group: 'A', prompt: 'c', surface: 'app' }],
  [{ id: 'B1', prompt: 'x', surface: 'app', mode: 'research', dimensions: ['dates'] }],
);
describe('selectPrompts', () => {
  it('picks the set, and --only pulls in a follow-up\'s parent', () => {
    expect(selectPrompts(all, 'baseline', null).map((p) => p.id)).toEqual(['B1']);
    expect(selectPrompts(all, 'competition', ['C31']).map((p) => p.id)).toEqual(['C1', 'C31']);
    expect(selectPrompts(all, 'all', null)).toHaveLength(4);
  });
  it('never prints the token (source check)', async () => {
    const src = (await import('node:fs')).readFileSync((await import('node:path')).join(process.cwd(), 'scripts/ask-mindy-regression.ts'), 'utf8');
    expect(src).not.toMatch(/console\.(?:log|error)\([^)]*\$\{token\}/);
  });
});

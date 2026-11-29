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

describe('cli never prints the token (runtime, Reviewer A #2733)', () => {
  const TOKEN = 'CANARY-TOKEN-7f3a';
  const BYPASS = 'CANARY-BYPASS-91c2';
  const env = { ASK_MINDY_REGRESSION_EMAIL: 'regress@example.com', ASK_MINDY_REGRESSION_TOKEN: TOKEN, VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS };
  const host = 'https://market-assassin-git-x-eric-coffies-projects.vercel.app';
  const capture = () => {
    const lines: string[] = [];
    const files: string[] = [];
    return { lines, files, io: { log: (s: string) => lines.push(s), error: (s: string) => lines.push(s), write: (_p: string, t: string) => files.push(t) } };
  };
  it('success, failure and error paths print neither the token nor the bypass secret', async () => {
    const { cli } = await import('../../scripts/ask-mindy-regression');
    const ok = capture();
    let sentToken = '';
    const code = await cli(['--preview', host, '--only', 'C1', '--out', 'x.json', '--md', 'x.md'], env, { ...ok.io, run: async (o) => { sentToken = o.token; return { host: o.host, at: 'now', prompts: 1, pass: 1, fail: 0, ungraded: 0, passed: true, results: [] }; } });
    expect(code).toBe(0);
    expect(sentToken).toBe(TOKEN);
    const thrown = capture();
    expect(await cli(['--preview', host, '--only', 'C1'], env, { ...thrown.io, run: async () => { throw new Error(`upstream echoed ${TOKEN} and ${BYPASS}`); } })).toBe(2);
    const bad = capture();
    expect(await cli(['--preview', 'https://market-assassin-evil.vercel.app'], env, bad.io)).toBe(2);
    for (const c of [ok, thrown, bad]) {
      const all = [...c.lines, ...c.files].join('\n');
      expect(all).not.toContain(TOKEN);
      expect(all).not.toContain(BYPASS);
    }
    expect(thrown.lines.join('\n')).toContain('[redacted]');
  });
});

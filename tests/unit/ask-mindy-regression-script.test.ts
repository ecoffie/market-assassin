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
  const host = 'https://market-assassin-x1y2z3-eric-coffies-projects.vercel.app';
  const SHA = 'abc1234def5678abc1234def5678abc1234def56';
  const gh = (async (path: string) => {
    if (path.includes('/branches-where-head')) return [{ name: 'feat/x' }];
    if (path.includes('/pulls/')) return { head: { sha: SHA, repo: { full_name: 'ecoffie/market-assassin' } } };
    if (path.includes('/statuses')) return [{ state: 'success', environment_url: host, creator: { login: 'vercel[bot]' } }];
    return [{ id: 1, creator: { login: 'vercel[bot]' } }];
  }) as never;
  const capture = () => {
    const lines: string[] = [];
    const files: string[] = [];
    return { lines, files, io: { log: (s: string) => lines.push(s), error: (s: string) => lines.push(s), write: (_p: string, t: string) => files.push(t) } };
  };
  it('success, failure and error paths print neither the token nor the bypass secret', async () => {
    const { cli } = await import('../../scripts/ask-mindy-regression');
    const ok = capture();
    let sentToken = '';
    const code = await cli(['--preview', host, '--sha', SHA, '--only', 'C1', '--out', 'x.json', '--md', 'x.md'], env, { ...ok.io, gh, run: async (o) => { sentToken = o.token; return { host: o.host, at: 'now', prompts: 1, pass: 1, fail: 0, ungraded: 0, passed: true, results: [] }; } });
    expect(code).toBe(0);
    expect(sentToken).toBe(TOKEN);
    const thrown = capture();
    expect(await cli(['--preview', host, '--sha', SHA, '--only', 'C1'], env, { ...thrown.io, gh, run: async () => { throw new Error(`upstream echoed ${TOKEN} and ${BYPASS}`); } })).toBe(2);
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

describe('cli --pr resolves the PR\'s own Vercel deployment (Release Bay on #2733)', () => {
  const env = { ASK_MINDY_REGRESSION_EMAIL: 'regress@example.com', ASK_MINDY_REGRESSION_TOKEN: 't' };
  const SHA = 'abc1234def5678abc1234def5678abc1234def56';
  const PREVIEW = 'market-assassin-x1y2z3-eric-coffies-projects.vercel.app';
  const gh = (async (path: string) => {
    if (path.includes('/branches-where-head')) return [{ name: 'feat/x' }];
    if (path.includes('/pulls/')) return { head: { sha: SHA, repo: { full_name: 'ecoffie/market-assassin' } } };
    if (path.includes('/statuses')) return [{ state: 'success', environment_url: `https://${PREVIEW}`, creator: { login: 'vercel[bot]' } }];
    return [{ id: 1, creator: { login: 'vercel[bot]' } }];
  }) as never;
  const io = () => { const lines: string[] = []; return { lines, io: { log: (s: string) => lines.push(s), error: (s: string) => lines.push(s), write: () => {} } }; };
  it('--pr with no --preview runs against the recorded deployment, passing the sha for the check', async () => {
    const { cli } = await import('../../scripts/ask-mindy-regression');
    const c = io();
    let seen: { host: string; deployment?: { sha: string } } | null = null;
    const code = await cli(['--pr', '2733', '--only', 'C1'], env, { ...c.io, gh, run: async (o) => { seen = o; return { host: o.host, at: 'now', prompts: 1, pass: 1, fail: 0, ungraded: 0, passed: true, results: [] }; } });
    expect(code).toBe(0);
    expect(seen).toMatchObject({ host: `https://${PREVIEW}`, deployment: { sha: SHA } });
  });
  it('a preview host with neither --pr nor --sha is refused', async () => {
    const { cli } = await import('../../scripts/ask-mindy-regression');
    const c = io();
    expect(await cli(['--preview', `https://${PREVIEW}`], env, { ...c.io, gh })).toBe(2);
    expect(c.lines.join('\n')).toMatch(/needs --pr/);
  });
});

describe('cli: token cleaning and explicit auth failure (2026-11-30)', () => {
  const host = 'https://getmindy.ai';
  const io = () => { const lines: string[] = []; return { lines, io: { log: (s: string) => lines.push(s), error: (s: string) => lines.push(s), write: () => {} } }; };
  const sum = (error: string | null) => ({ host, at: 'now', prompts: 1, pass: 0, fail: 0, ungraded: 1, passed: false, results: [{ set: 'competition', prompt_id: 'C1', pass: null, failed_checks: [], error, engine: null, ms: 1 }] });
  it('a token ending in a literal "\\n" is sent cleaned', async () => {
    const { cli } = await import('../../scripts/ask-mindy-regression');
    let sent = '';
    await cli(['--preview', host, '--only', 'C1'], { ASK_MINDY_REGRESSION_EMAIL: 'r@example.com', ASK_MINDY_REGRESSION_TOKEN: 'eyJhIjoxfQ.c2ln\\n' }, { ...io().io, run: async (o) => { sent = o.token; return sum(null) as never; } });
    expect(sent).toBe('eyJhIjoxfQ.c2ln');
  });
  it('a 401 result exits 2 with "authentication failed", not a quiet ungraded table', async () => {
    const { cli } = await import('../../scripts/ask-mindy-regression');
    const c = io();
    const code = await cli(['--preview', host, '--only', 'C1'], { ASK_MINDY_REGRESSION_EMAIL: 'r@example.com', ASK_MINDY_REGRESSION_TOKEN: 'eyJhIjoxfQ.c2ln' }, { ...c.io, run: async () => sum('HTTP 401') as never });
    expect(code).toBe(2);
    expect(c.lines.join('\n')).toMatch(/authentication failed \(HTTP 401\/403\)/);
  });
});

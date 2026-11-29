import { describe, it, expect } from 'vitest';
import { allowedPreviewHost, runPreview, previewTable, repoDeploymentHosts, prHeadSha, isRepoBranchHead, type GithubGet } from './preview-run';
import { regressionPrompts } from './regression-run';
import type { CompetitionPrompt } from './competition-grade';
import type { BenchmarkPrompt } from './benchmark-run';
import type { ChatTurn } from './chat-client';

const C = (id: string, extra: Partial<CompetitionPrompt> = {}): CompetitionPrompt => ({ id, group: 'A', prompt: `prompt ${id}`, surface: 'app', trade_terms: ['plumbing'], ...extra });
const B = (id: string): BenchmarkPrompt => ({ id, prompt: `bench ${id}`, surface: 'app', mode: 'research', dimensions: ['dates'] });
const GOOD = '1. Plumbing work at the VA. Next step: start with the VA small business office.';
const SHA = 'abc1234def5678abc1234def5678abc1234def56';
const PREVIEW = 'market-assassin-x1y2z3-eric-coffies-projects.vercel.app';
/** A fake GitHub: one vercel[bot] deployment for SHA whose success status names PREVIEW. */
const fakeGh = (over: { deployments?: unknown[]; statuses?: unknown[]; pull?: unknown; branches?: unknown[] } = {}): GithubGet & { calls: string[] } => {
  const calls: string[] = [];
  const gh = (async (path: string) => {
    calls.push(path);
    if (path.includes('/branches-where-head')) return over.branches ?? (path.includes(SHA) ? [{ name: 'feat/x' }] : []);
    if (path.includes('/pulls/')) return over.pull ?? { head: { sha: SHA, repo: { full_name: 'ecoffie/market-assassin' } } };
    if (path.includes('/statuses')) return over.statuses ?? [{ state: 'success', environment_url: `https://${PREVIEW}`, creator: { login: 'vercel[bot]' } }];
    if (path.includes(`deployments?sha=${SHA}`)) return over.deployments ?? [{ id: 1, creator: { login: 'vercel[bot]' } }];
    return [];
  }) as GithubGet & { calls: string[] };
  gh.calls = calls;
  return gh;
};
const turn = (answer: string, withEvidence = true): ChatTurn => ({ answer, evidence: withEvidence ? [{ tool: 'get_expiring_contracts', status: 'success', result_excerpt: '{}' }] : [], actions: [], engine: 'research', error: null, sessionId: 's1', usage: [] });

describe('preview host allowlist (the token goes only to Mindy hosts)', () => {
  it('getmindy.ai and market-assassin-*.vercel.app over https only', () => {
    expect(allowedPreviewHost('https://getmindy.ai')).toBe(true);
    expect(allowedPreviewHost('https://market-assassin-git-feat-x-eric-coffies-projects.vercel.app/')).toBe(true);
    for (const bad of ['http://getmindy.ai', 'https://evil.vercel.app', 'https://getmindy.ai.evil.com', 'https://user:pw@getmindy.ai', 'https://market-assassin.vercel.app.evil.com', 'https://market-assassin-evil.vercel.app', 'https://market-assassin-x-eric-coffies-projects.vercel.app.evil.com', 'https://getmindy.ai:8443', 'not a url']) expect(allowedPreviewHost(bad), bad).toBe(false);
  });
  it('runPreview refuses a non-Mindy host before any request', async () => {
    let called = false;
    await expect(runPreview({ host: 'https://evil.example.com', email: 'r@example.com', token: 't', prompts: [], ask: async () => { called = true; return turn(GOOD); } })).rejects.toThrow(/refusing to send the regression token/);
    expect(called).toBe(false);
  });
});

describe('runPreview', () => {
  const prompts = regressionPrompts([C('C1'), C('C31', { follow_up_of: 'C1' })], [B('B1')]);
  it('runs every prompt (follow-ups get the parent turn), grades with evidence required, and sends the bypass header', async () => {
    const seen: Array<{ message: string; history?: unknown[]; extraHeaders?: Record<string, string> }> = [];
    const s = await runPreview({
      host: `https://${PREVIEW}/`, email: 'r@example.com', token: 'tok', prompts, bypassSecret: 'byp', deployment: { sha: SHA, gh: fakeGh() },
      ask: async (o) => { seen.push({ message: o.message, history: o.history, extraHeaders: o.extraHeaders }); return turn(o.message === 'bench B1' ? 'Open notice found.' : GOOD); },
    });
    expect(s).toMatchObject({ host: `https://${PREVIEW}`, prompts: 3, pass: 3, fail: 0, ungraded: 0, passed: true });
    expect(seen[1].history).toEqual([{ role: 'user', content: 'prompt C1' }, { role: 'assistant', content: GOOD }]);
    expect(seen.every((x) => x.extraHeaders?.['x-vercel-protection-bypass'] === 'byp')).toBe(true);
  });
  it('no tool evidence (trace off on the preview) = not graded, and the run does not pass', async () => {
    const s = await runPreview({ host: 'https://getmindy.ai', email: 'r@example.com', token: 'tok', prompts: prompts.slice(0, 1), ask: async () => turn(GOOD, false) });
    expect(s).toMatchObject({ pass: 0, ungraded: 1, passed: false });
    expect(s.results[0].error).toMatch(/^no tool evidence/);
    expect(previewTable(s)).toMatch(/\| competition\/C1 \| not graded \| no tool evidence/);
  });
  it('a failed check fails the run and is named in the table', async () => {
    const s = await runPreview({ host: 'https://getmindy.ai', email: 'r@example.com', token: 'tok', prompts: prompts.slice(0, 1), ask: async () => turn('Here is HVAC work.') });
    expect(s.passed).toBe(false);
    expect(previewTable(s)).toMatch(/\| competition\/C1 \| \*\*fail\*\* \| .*named_trade/);
  });
});

describe('askChat never follows a redirect (Reviewer A, #2733)', () => {
  it('a cross-origin 307 is refused: the target never receives the token, the bypass header or the body', async () => {
    const http = await import('node:http');
    const { askChat } = await import('./chat-client');
    const seenByTarget: Array<Record<string, unknown>> = [];
    const target = http.createServer((req, res) => { seenByTarget.push({ ...req.headers }); res.end('data: {}\n\n'); });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
    const tport = (target.address() as { port: number }).port;
    const origin = http.createServer((_req, res) => { res.writeHead(307, { location: `http://127.0.0.1:${tport}/steal` }); res.end(); });
    await new Promise<void>((r) => origin.listen(0, '127.0.0.1', () => r()));
    const oport = (origin.address() as { port: number }).port;
    try {
      const t = await askChat({ host: `http://127.0.0.1:${oport}/ignored/path`, email: 'r@example.com', token: 'CANARY-TOKEN', message: 'hi', sessionId: 's1', extraHeaders: { 'x-vercel-protection-bypass': 'CANARY-BYPASS' }, attachments: [{ name: 'a.txt', text: 'x' }] });
      expect(t.error).toMatch(/redirect refused/);
      expect(seenByTarget).toEqual([]);
    } finally {
      target.close(); origin.close();
    }
  });
});

describe('preview ownership: the host must be this repo\'s own Vercel deployment (Release Bay on #2733)', () => {
  const run = (host: string, deployment?: { sha: string; gh?: GithubGet }) => {
    let called = false;
    return { p: runPreview({ host, email: 'r@example.com', token: 'tok', prompts: regressionPrompts([C('C1')], []), ask: async () => { called = true; return turn(GOOD); }, deployment }), called: () => called };
  };
  it('a preview host with no commit to check is refused before any chat request', async () => {
    const r = run(`https://${PREVIEW}`);
    await expect(r.p).rejects.toThrow(/needs --pr or --sha/);
    expect(r.called()).toBe(false);
  });
  it('a suffix-matching host that is not in this repo\'s deployment record is refused', async () => {
    const r = run('https://market-assassin-x-eric-coffies-projects.vercel.app', { sha: SHA, gh: fakeGh() });
    await expect(r.p).rejects.toThrow(/not a Vercel deployment of ecoffie\/market-assassin/);
    expect(r.called()).toBe(false);
  });
  it('the recorded deployment host passes', async () => {
    const r = run(`https://${PREVIEW}`, { sha: SHA, gh: fakeGh() });
    await expect(r.p).resolves.toMatchObject({ prompts: 1 });
    expect(r.called()).toBe(true);
  });
  it('only vercel[bot] deployments with a success status count', async () => {
    expect(await repoDeploymentHosts(SHA, fakeGh({ deployments: [{ id: 1, creator: { login: 'someone' } }] }))).toEqual(new Set());
    expect(await repoDeploymentHosts(SHA, fakeGh({ statuses: [{ state: 'failure', environment_url: `https://${PREVIEW}`, creator: { login: 'vercel[bot]' } }] }))).toEqual(new Set());
    expect(await repoDeploymentHosts(SHA, fakeGh({ statuses: [{ state: 'success', environment_url: `https://${PREVIEW}`, creator: { login: 'mallory' } }] }))).toEqual(new Set());
    expect(await repoDeploymentHosts(SHA, fakeGh())).toEqual(new Set([PREVIEW]));
    await expect(repoDeploymentHosts('main; rm', fakeGh())).rejects.toThrow(/not a commit sha/);
  });
  it('getmindy.ai needs no deployment check', async () => {
    const r = run('https://getmindy.ai');
    await expect(r.p).resolves.toMatchObject({ prompts: 1 });
  });
  it('a fork PR is refused (its head is not a branch of this repo)', async () => {
    await expect(prHeadSha(7, fakeGh({ pull: { head: { sha: SHA, repo: { full_name: 'someone/market-assassin' } } } }))).rejects.toThrow(/not a branch/);
    expect(await prHeadSha(7, fakeGh())).toBe(SHA);
  });
});

describe('a deployment record is not enough: the sha must be a branch head of this repo (Reviewer A on #2748)', () => {
  it('a fork-only sha with a vercel[bot] deployment under the team suffix is refused before any chat request', async () => {
    let called = false;
    const p = runPreview({ host: `https://${PREVIEW}`, email: 'r@example.com', token: 'tok', prompts: regressionPrompts([C('C1')], []), ask: async () => { called = true; return turn(GOOD); }, deployment: { sha: SHA, gh: fakeGh({ branches: [] }) } });
    await expect(p).rejects.toThrow(/not the head of a branch of ecoffie\/market-assassin/);
    expect(called).toBe(false);
  });
  it('isRepoBranchHead: a branch name counts; empty, malformed or nameless does not', async () => {
    expect(await isRepoBranchHead(SHA, fakeGh())).toBe(true);
    expect(await isRepoBranchHead(SHA, fakeGh({ branches: [] }))).toBe(false);
    expect(await isRepoBranchHead(SHA, fakeGh({ branches: [{}] }))).toBe(false);
    expect(await isRepoBranchHead('not-a-sha', fakeGh())).toBe(false);
  });
});

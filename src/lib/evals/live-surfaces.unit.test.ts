import { describe, it, expect } from 'vitest';
import { allowedEvalHost, isProductionHost, mcpOriginFor } from './hosts';
import { checkSurface, liveSurfacesSuite, type HttpGet, type SurfaceCase } from './suites/live-surfaces';
import type { SuiteContext } from './types';

const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });
const resp = (status: number, h: Record<string, string>, body: string) => ({ status, headers: headers(h), text: async () => body });
const ctx = (args: Record<string, string>) => ({ args } as unknown as SuiteContext);

describe('hosts: production only in post-deploy mode', () => {
  it('previews and localhost are always allowed; plain http previews and other hosts are not', () => {
    expect(allowedEvalHost('https://x-git-y.vercel.app')).toBe(true);
    expect(allowedEvalHost('http://localhost:3000')).toBe(true);
    expect(allowedEvalHost('http://x.vercel.app')).toBe(false);
    expect(allowedEvalHost('https://example.com', { postDeploy: true })).toBe(false);
    expect(allowedEvalHost('not a url')).toBe(false);
  });
  it('production is refused unless postDeploy is set', () => {
    for (const u of ['https://getmindy.ai', 'https://www.getmindy.ai', 'https://mcp.getmindy.ai/mcp']) {
      expect(isProductionHost(u)).toBe(true);
      expect(allowedEvalHost(u)).toBe(false);
      expect(allowedEvalHost(u, { postDeploy: true })).toBe(true);
    }
  });
  it('the production project\'s own *.vercel.app aliases count as production; other previews do not', () => {
    for (const u of ['https://market-assassin.vercel.app', 'https://market-assassin-eric-coffies-projects.vercel.app', 'https://market-assassin-git-main-eric-coffies-projects.vercel.app']) {
      expect(isProductionHost(u)).toBe(true);
      expect(allowedEvalHost(u)).toBe(false);
      expect(allowedEvalHost(u, { postDeploy: true })).toBe(true);
    }
    expect(allowedEvalHost('https://market-assassin-git-feat-x-eric-coffies-projects.vercel.app')).toBe(true);
  });
  it('the MCP origin is derived for production and must be given elsewhere', () => {
    expect(mcpOriginFor('https://getmindy.ai')).toBe('https://mcp.getmindy.ai');
    expect(mcpOriginFor('https://x.vercel.app')).toBeNull();
    expect(mcpOriginFor('https://x.vercel.app', 'https://y.vercel.app/mcp')).toBe('https://y.vercel.app');
  });
});

describe('checkSurface', () => {
  it('passes when every declared axis holds', () => {
    const r = checkSurface({ status: 200, content_type: 'application/json', json: { ok: true }, json_keys: ['status'], max_ms: 100 },
      { status: 200, headers: headers({ 'content-type': 'application/json; charset=utf-8' }), body: '{"ok":true,"status":"ok"}', ms: 40 });
    expect(r.failures).toEqual([]);
    expect(r.axes).toEqual({ status: true, content_type: true, json: true, latency: true });
  });
  it('fails each axis independently with a reason', () => {
    const r = checkSurface({ status: 200, content_type: 'text/html', text: ['Mindy'], header: { 'www-authenticate': 'resource_metadata=' }, max_ms: 10 },
      { status: 302, headers: headers({ 'content-type': 'text/plain' }), body: 'login', ms: 50 });
    expect(Object.entries(r.axes).filter(([, ok]) => !ok).map(([a]) => a)).toEqual(['status', 'content_type', 'text', 'header:www-authenticate', 'latency']);
    expect(r.failures[0]).toBe('status: expected 200, got 302');
  });
  it('a non-JSON body or a wrong / missing field fails the json axis', () => {
    expect(checkSurface({ status: 200, json: { ok: true } }, { status: 200, headers: headers({}), body: '<html>', ms: 1 }).failures).toEqual(['json: body is not a JSON object']);
    expect(checkSurface({ status: 200, json: { ok: true }, json_keys: ['x'] }, { status: 200, headers: headers({}), body: '{"ok":false}', ms: 1 }).failures)
      .toEqual(['json: missing x; unexpected ok=false']);
  });
});

describe('live-surfaces suite', () => {
  const calls: string[] = [];
  const get: HttpGet = async (url) => { calls.push(url); return resp(200, { 'content-type': 'application/json' }, '{"ok":true,"status":"ok"}'); };
  const suite = liveSurfacesSuite(process.cwd(), get, () => 0);
  const byId = (id: string) => suite.cases().find((c) => c.id === id) as SurfaceCase;

  it('declares every case as its no-write post-deploy subset', () => {
    expect(suite.kind).toBe('http');
    expect(suite.postDeploy).toEqual(expect.objectContaining({ writes: false, cases: suite.cases().map((c) => c.id) }));
    expect(new Set(suite.cases().map((c) => c.id)).size).toBe(suite.cases().length);
    expect(suite.cases().filter((c) => c.blocker).map((c) => c.id)).toEqual(expect.arrayContaining(['health', 'mcp-auth-challenge']));
  });
  it('grades a case from an injected GET on the base origin', async () => {
    const out = await suite.runCase(byId('health'), ctx({ base: 'https://x.vercel.app/some/path' }));
    expect(out).toMatchObject({ id: 'health', pass: true, cost_usd: 0 });
    expect(calls.at(-1)).toBe('https://x.vercel.app/api/health');
  });
  it('refuses production without --post-deploy and allows it with', async () => {
    await expect(suite.runCase(byId('health'), ctx({ base: 'https://getmindy.ai' }))).rejects.toThrow(/production needs --post-deploy/);
    await expect(suite.runCase(byId('health'), ctx({ base: 'https://getmindy.ai', 'post-deploy': 'true' }))).resolves.toMatchObject({ pass: true });
  });
  it('an MCP case with no MCP origin is ungraded, never passed', async () => {
    const out = await suite.runCase(byId('mcp-auth-challenge'), ctx({ base: 'https://x.vercel.app' }));
    expect(out.pass).toBeNull();
    expect(out.error).toMatch(/--mcp-base/);
  });
  it('a failed request is ungraded with the reason', async () => {
    const failing = liveSurfacesSuite(process.cwd(), async () => { throw new Error('ECONNRESET'); });
    const out = await failing.runCase(byId('home'), ctx({ base: 'https://x.vercel.app' }));
    expect(out).toMatchObject({ pass: null, error: 'request failed: ECONNRESET' });
  });
});

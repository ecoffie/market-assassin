/** Published-URL check: list parsing, redirect following, firewall = unknown, loops, and the committed seed list. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import nextConfig from '../../../next.config';
import { checkPublishedUrl, checkPublishedUrls, parsePublishedUrls, MAX_REDIRECTS } from './published-urls';

const res = (status: number, headers: Record<string, string> = {}) => new Response(status === 204 ? null : 'x', { status, headers });
const noSleep = async () => {};

describe('parsePublishedUrls', () => {
  it('resolves paths on getmindy.ai, reads an optional expected status, skips comments', () => {
    const { urls, errors } = parsePublishedUrls('# c\n\n/trust\nhttps://mcp.getmindy.ai/mcp 401\n');
    expect(errors).toEqual([]);
    expect(urls).toEqual([
      { line: 3, url: 'https://getmindy.ai/trust', expect: 200 },
      { line: 4, url: 'https://mcp.getmindy.ai/mcp', expect: 401 },
    ]);
  });
  it('rejects http, credentials, bad status and extra tokens with the line number', () => {
    const { errors } = parsePublishedUrls('http://getmindy.ai/\nhttps://u:p@getmindy.ai/\n/x 2000\n/x 200 extra');
    expect(errors.map((e) => e.split(':')[0])).toEqual(['line 1', 'line 2', 'line 3', 'line 4']);
  });
});

describe('the committed list', () => {
  const text = readFileSync(join(process.cwd(), 'docs/ops/published-urls.txt'), 'utf8');
  const { urls, errors } = parsePublishedUrls(text);
  it('parses cleanly and covers the URLs Eric found broken on a deck, plus pricing and the connector', () => {
    expect(errors).toEqual([]);
    const set = new Set(urls.map((u) => u.url));
    for (const u of ['/trust', '/security', '/app/trust', '/pricing', '/prime-lookup']) expect(set.has(`https://getmindy.ai${u}`)).toBe(true);
    expect(urls.find((u) => u.url === 'https://mcp.getmindy.ai/mcp')?.expect).toBe(401);
  });
  it('is bundled into the cron route', () => {
    const inc = (nextConfig as { outputFileTracingIncludes?: Record<string, string[]> }).outputFileTracingIncludes || {};
    expect(inc['/api/cron/published-urls/**/*']).toContain('./docs/ops/published-urls.txt');
  });
});

describe('checkPublishedUrl', () => {
  it('follows redirects to a final 200 and records the chain', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(res(308, { location: '/trust' }))
      .mockResolvedValueOnce(res(200));
    const r = await checkPublishedUrl({ line: 1, url: 'https://getmindy.ai/security', expect: 200 }, f, noSleep);
    expect(r).toMatchObject({ status: 'pass', final_status: 200, chain: ['308 → https://getmindy.ai/trust'] });
  });

  it('a final 404 fails with a readable reason', async () => {
    const r = await checkPublishedUrl({ line: 1, url: 'https://getmindy.ai/trust', expect: 200 }, vi.fn().mockResolvedValue(res(404)), noSleep);
    expect(r).toMatchObject({ status: 'fail', final_status: 404, reason: 'got 404, expected 200' });
  });

  it('a Vercel firewall challenge is retried, then reported unknown (never fail)', async () => {
    const challenged = () => res(403, { 'x-vercel-mitigated': 'challenge' });
    const f = vi.fn().mockImplementation(async () => challenged());
    const r = await checkPublishedUrl({ line: 1, url: 'https://getmindy.ai/blog', expect: 200 }, f, noSleep);
    expect(r).toMatchObject({ status: 'unknown', reason: 'Vercel firewall (challenge)' });
    expect(f).toHaveBeenCalledTimes(4);
    const ok = vi.fn().mockResolvedValueOnce(challenged()).mockResolvedValueOnce(res(200));
    expect((await checkPublishedUrl({ line: 1, url: 'https://getmindy.ai/blog', expect: 200 }, ok, noSleep)).status).toBe('pass');
  });

  it('network errors are unknown; 5xx is a failure; loops and long chains fail', async () => {
    expect((await checkPublishedUrl({ line: 1, url: 'https://getmindy.ai/', expect: 200 }, vi.fn().mockRejectedValue(new TypeError('fetch failed')), noSleep))).toMatchObject({ status: 'unknown', reason: 'network_error' });
    expect((await checkPublishedUrl({ line: 1, url: 'https://getmindy.ai/', expect: 200 }, vi.fn().mockResolvedValue(res(500)), noSleep)).status).toBe('fail');
    const loop = vi.fn().mockImplementation(async (u: string) => res(307, { location: u.endsWith('/a') ? '/b' : '/a' }));
    expect((await checkPublishedUrl({ line: 1, url: 'https://getmindy.ai/a', expect: 200 }, loop, noSleep)).reason).toMatch(/redirect loop/);
    let n = 0;
    const chain = vi.fn().mockImplementation(async () => res(301, { location: `/p${++n}` }));
    expect((await checkPublishedUrl({ line: 1, url: 'https://getmindy.ai/p0', expect: 200 }, chain, noSleep)).reason).toBe(`more than ${MAX_REDIRECTS} redirects`);
  });

  it('an expected 3xx or 401 is matched without following', async () => {
    const f = vi.fn().mockResolvedValue(res(401));
    expect((await checkPublishedUrl({ line: 1, url: 'https://mcp.getmindy.ai/mcp', expect: 401 }, f, noSleep)).status).toBe('pass');
  });

  it('checks run one at a time (a parallel burst trips the firewall)', async () => {
    let inFlight = 0; let max = 0;
    const f = vi.fn().mockImplementation(async () => { inFlight++; max = Math.max(max, inFlight); await new Promise((r) => setTimeout(r, 1)); inFlight--; return res(200); });
    await checkPublishedUrls([1, 2, 3].map((i) => ({ line: i, url: `https://getmindy.ai/${i}`, expect: 200 })), f, noSleep);
    expect(max).toBe(1);
  });
});

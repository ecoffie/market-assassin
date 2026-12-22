import { afterEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../../../../next.config';
import { GET } from './route';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('OpenAI plugin domain verification', () => {
  it.each([undefined, '', '  \n'])('is a plain-text 404 while the token is %j', (value) => {
    vi.stubEnv('OPENAI_APPS_CHALLENGE', value);
    const res = GET();
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('text/plain');
  });

  it('returns the exact token as plain text', async () => {
    vi.stubEnv('OPENAI_APPS_CHALLENGE', 'token-from-portal\n');
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toBe('token-from-portal');
  });

  it('is served at the address OpenAI fetches, on every host', async () => {
    const rewrites = await nextConfig.rewrites!();
    const before = Array.isArray(rewrites) ? rewrites : rewrites.beforeFiles ?? [];
    const rule = before.find((r) => r.source === '/.well-known/openai-apps-challenge');
    expect(rule).toEqual({ source: '/.well-known/openai-apps-challenge', destination: '/api/openai-apps-challenge' });
  });
});

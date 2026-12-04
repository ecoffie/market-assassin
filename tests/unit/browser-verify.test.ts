import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { main, renderedAppSignIn, seedAuthOptions } from '../../scripts/browser-verify.mjs';

const launch = vi.hoisted(() => vi.fn());
vi.mock('puppeteer', () => ({ default: { launch } }));

const preview = 'https://preview.example.test/app';
const regressionEmail = 'regression@example.test';

describe('browser verify', () => {
  it('identifies the rendered sign-in and verification code screens on /app', () => {
    expect(renderedAppSignIn(preview, preview, 'Sign in to Mindy')).toBe(true);
    expect(renderedAppSignIn(preview, preview, 'Enter verification code')).toBe(true);
    expect(renderedAppSignIn(preview, 'https://preview.example.test/login', 'Welcome')).toBe(true);
    expect(renderedAppSignIn(preview, preview, 'Your dashboard')).toBe(false);
  });

  it('returns UNVERIFIED for an HTTP 200 sign-in screen even when the page assertion would pass', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    launch.mockResolvedValueOnce({
      close,
      newPage: async () => ({
        setViewport: vi.fn(),
        on: vi.fn(),
        goto: async () => ({ status: () => 200 }),
        waitForNetworkIdle: async () => {},
        evaluate: async () => 'Sign in to Mindy',
        url: () => preview,
        screenshot: async () => {},
      }),
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await main(['--url', preview, '--contains', 'Sign in to Mindy'])).toBe(1);
      expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({ verdict: 'UNVERIFIED', httpStatus: 200 });
      expect(close).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it('uses the configured regression email and accepts the older env name as a fallback', () => {
    const env = {
      ASK_MINDY_REGRESSION_EMAIL: ` ${regressionEmail} `,
      CLICKTHROUGH_EMAIL: 'other@example.test',
    };
    expect(seedAuthOptions(preview, true, false, env)).toEqual({ email: regressionEmail });
    expect(seedAuthOptions(preview, true, false, { CLICKTHROUGH_EMAIL: regressionEmail })).toEqual({ email: regressionEmail });
    expect(seedAuthOptions(preview, regressionEmail, false, env)).not.toHaveProperty('email');
  });

  it('requires a bare production opt-in and matches the normalized hostname', () => {
    const env = { ASK_MINDY_REGRESSION_EMAIL: regressionEmail };
    const production = 'https://GETMINDY.ai./app';
    expect(seedAuthOptions(production, true, 'false', env)).toHaveProperty('reason');
    expect(seedAuthOptions(production, true, true, env)).toEqual({ email: regressionEmail });
    expect(seedAuthOptions(production, false, false, env)).toEqual({});
  });

  it.each([
    [preview, /requires ASK_MINDY_REGRESSION_EMAIL or CLICKTHROUGH_EMAIL/],
    ['/app', /Refusing --seed-auth against production/],
  ])('exits as UNVERIFIED before launching a browser for %s', (url, reason) => {
    const run = spawnSync(process.execPath, ['scripts/browser-verify.mjs', '--seed-auth', '--url', url], {
      env: { ...process.env, ASK_MINDY_REGRESSION_EMAIL: '', CLICKTHROUGH_EMAIL: '', PUPPETEER_EXECUTABLE_PATH: '/nonexistent' },
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ verdict: 'UNVERIFIED', reason: expect.stringMatching(reason) });
  });
});

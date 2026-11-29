/**
 * Credential health: every classification, unknown never becomes fail, one call per distinct SAM key, and no secret
 * (key, prefix, provider body text) ever reaches a result.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  alertHtml, checkAnthropic, checkOAuthClient, checkResend, checkSamKeys, runCredentialHealth, summarize, REASONS,
} from './credential-health';

const SECRET = 'sk-ant-SUPERSECRET-0123456789';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchReturning = (...responses: Array<Response | Error>) => {
  const f = vi.fn();
  for (const r of responses) {
    if (r instanceof Error) f.mockRejectedValueOnce(r);
    else f.mockResolvedValueOnce(r);
  }
  return f;
};
const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

describe('Anthropic', () => {
  it('200 pass, 401 fail, 429/5xx/network unknown, missing fail', async () => {
    expect(await checkAnthropic({ ANTHROPIC_API_KEY: SECRET }, fetchReturning(json(200, { data: [] })))).toMatchObject({ status: 'pass', http_status: 200 });
    expect(await checkAnthropic({ ANTHROPIC_API_KEY: SECRET }, fetchReturning(json(401, { error: SECRET })))).toMatchObject({ status: 'fail', http_status: 401, reason: 'rejected' });
    expect(await checkAnthropic({ ANTHROPIC_API_KEY: SECRET }, fetchReturning(json(429, {})))).toMatchObject({ status: 'unknown', reason: 'throttled' });
    expect(await checkAnthropic({ ANTHROPIC_API_KEY: SECRET }, fetchReturning(json(529, {})))).toMatchObject({ status: 'unknown', reason: 'provider_error' });
    expect(await checkAnthropic({ ANTHROPIC_API_KEY: SECRET }, fetchReturning(new TypeError('fetch failed')))).toMatchObject({ status: 'unknown', http_status: null, reason: 'network_error' });
    expect(await checkAnthropic({ ANTHROPIC_API_KEY: SECRET }, fetchReturning(abortError()))).toMatchObject({ status: 'unknown', reason: 'timeout' });
    expect(await checkAnthropic({}, vi.fn())).toMatchObject({ status: 'fail', reason: 'missing' });
  });

  it('calls the models list with the key in a header', async () => {
    const f = fetchReturning(json(200, {}));
    await checkAnthropic({ ANTHROPIC_API_KEY: SECRET }, f);
    expect(f.mock.calls[0]![0]).toBe('https://api.anthropic.com/v1/models?limit=1');
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ 'x-api-key': SECRET });
  });
});

describe('SAM keys', () => {
  it('probes every key the sync rotation uses (samKeySlots: _N, base, backup) plus specialty keys, once per distinct value', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json(401, {}))   // SAM_API_KEY_2
      .mockResolvedValueOnce(json(429, {}))   // SAM_API_KEY_3 (rate-limited)
      .mockResolvedValueOnce(json(401, {}));  // SAM_API_KEY
    const env = { SAM_API_KEY: 'BASE', SAM_API_KEY_2: 'TWO', SAM_API_KEY_3: 'THREE', SAM_API_KEY_BACKUP: 'TWO', SAM_GOV_API_KEY: 'THREE' };
    const r = await checkSamKeys(env, f, new Date(Date.UTC(2026, 10, 29)));
    expect(f).toHaveBeenCalledTimes(3);
    expect(String(f.mock.calls[0]![0])).toContain('postedFrom=11%2F29%2F2026');
    const by = Object.fromEntries(r.map((x) => [x.credential, x]));
    expect(by['sam:SAM_API_KEY_2']).toMatchObject({ status: 'fail', http_status: 401 });
    expect(by['sam:SAM_API_KEY_3']).toMatchObject({ status: 'unknown', http_status: 429, reason: 'throttled' }); // 429 is never a failure
    expect(by['sam:SAM_API_KEY']).toMatchObject({ status: 'fail', http_status: 401 });
    // BACKUP equals _2 by value, so samKeySlots drops it from the rotation; GOV equals _3: shares its result, no new call.
    expect(by['sam:SAM_GOV_API_KEY']).toMatchObject({ status: 'unknown', reason: 'duplicate_key', same_as: 'sam:SAM_API_KEY_3' });
    expect(by['sam:SAM_ENTITY_API_KEY']).toMatchObject({ status: 'not_configured' });
  });

  it('no rotation key at all is a failure; a duplicate never leaks a value', async () => {
    const r = await checkSamKeys({}, vi.fn());
    expect(r[0]).toMatchObject({ credential: 'sam:rotation', status: 'fail', reason: 'missing' });
    const d = await checkSamKeys({ SAM_API_KEY: 'SECRET-VALUE-123', SAM_HIERARCHY_API_KEY: 'SECRET-VALUE-123' }, vi.fn().mockResolvedValue(json(200, {})));
    expect(JSON.stringify(d)).not.toContain('SECRET-VALUE-123');
  });
});

describe('Resend', () => {
  it('verified sending domain passes; unverified or missing domain fails; restricted key passes', async () => {
    const env = { RESEND_API_KEY: SECRET };
    expect(await checkResend(env, fetchReturning(json(200, { data: [{ name: 'mail.getmindy.ai', status: 'verified' }] })))).toMatchObject({ status: 'pass' });
    expect(await checkResend(env, fetchReturning(json(200, { data: [{ name: 'mail.getmindy.ai', status: 'pending' }] })))).toMatchObject({ status: 'fail', reason: 'domain_not_verified' });
    expect(await checkResend(env, fetchReturning(json(200, { data: [] })))).toMatchObject({ status: 'fail', reason: 'domain_missing' });
    expect(await checkResend(env, fetchReturning(json(401, { name: 'restricted_api_key', message: SECRET })))).toMatchObject({ status: 'pass', reason: 'restricted_key' });
    expect(await checkResend(env, fetchReturning(json(401, { name: 'validation_error' })))).toMatchObject({ status: 'fail', reason: 'rejected' });
  });
});

describe('OAuth clients (no user consent)', () => {
  const env = { CONNECTED_APPS_GOOGLE_CLIENT_ID: 'cid', CONNECTED_APPS_GOOGLE_CLIENT_SECRET: SECRET, CONNECTED_APPS_MICROSOFT_CLIENT_ID: 'mid', CONNECTED_APPS_MICROSOFT_CLIENT_SECRET: SECRET };

  it('invalid_grant = valid client; invalid_client / unauthorized_client = fail; no token request without discovery', async () => {
    expect(await checkOAuthClient('google', env, fetchReturning(json(200, {}), json(400, { error: 'invalid_grant', error_description: SECRET })))).toMatchObject({ status: 'pass', http_status: 400 });
    expect(await checkOAuthClient('google', env, fetchReturning(json(200, {}), json(401, { error: 'invalid_client' })))).toMatchObject({ status: 'fail', reason: 'invalid_client' });
    expect(await checkOAuthClient('microsoft', env, fetchReturning(json(200, {}), json(400, { error: 'unauthorized_client' })))).toMatchObject({ status: 'fail', reason: 'unauthorized_client' });
    const f = fetchReturning(json(503, {}));
    expect(await checkOAuthClient('microsoft', env, f)).toMatchObject({ status: 'unknown', reason: 'discovery_failed' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('posts a deliberately invalid code to the provider token endpoint', async () => {
    const f = fetchReturning(json(200, {}), json(400, { error: 'invalid_grant' }));
    await checkOAuthClient('microsoft', env, f);
    expect(f.mock.calls[1]![0]).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/token');
    const body = new URLSearchParams(String((f.mock.calls[1]![1] as RequestInit).body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toMatch(/invalid/);
  });

  it('not configured is not a failure', async () => {
    expect(await checkOAuthClient('google', {}, vi.fn())).toMatchObject({ status: 'not_configured' });
  });
});

describe('no secrets leave the module', () => {
  it('results, summary line and alert HTML never contain a key, a prefix, or provider body text', async () => {
    const env = {
      ANTHROPIC_API_KEY: SECRET, SAM_API_KEY: SECRET, RESEND_API_KEY: SECRET,
      CONNECTED_APPS_GOOGLE_CLIENT_ID: 'cid', CONNECTED_APPS_GOOGLE_CLIENT_SECRET: SECRET,
    };
    // Every provider echoes the secret back in its body.
    const f = vi.fn(async () => json(401, { error: 'invalid_client', name: 'x', message: SECRET, error_description: SECRET }));
    const results = await runCredentialHealth(env, f);
    const s = summarize(results);
    const blob = JSON.stringify(results) + s.line + alertHtml(results, '2026-11-29T00:00:00Z');
    expect(blob).not.toContain(SECRET);
    expect(blob).not.toContain(SECRET.slice(0, 10));
    for (const r of results) expect(REASONS).toContain(r.reason);
  });

  it('unknown alone is outcome unknown, not fail', () => {
    expect(summarize([{ credential: 'anthropic', status: 'unknown', http_status: null, reason: 'network_error' }]).outcome).toBe('unknown');
    expect(summarize([{ credential: 'anthropic', status: 'pass', http_status: 200, reason: 'ok' }, { credential: 'resend', status: 'fail', http_status: 401, reason: 'rejected' }]).outcome).toBe('fail');
  });
});

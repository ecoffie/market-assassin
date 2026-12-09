/** #3093 item 6: the health check flags missing private account settings without echoing their values. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import * as cronAuth from '@/lib/cron/cron-request-auth';
import { GET, privateAccountConfigCheck } from './route';

const VALID = JSON.stringify({ advocates: [{ email: 'a@example.org' }], compTestimonial: ['comp@example.org'], internalCanaries: ['canary@example.org'] });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Private Account Config check', () => {
  it('passes when both settings are usable', () => {
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', VALID);
    vi.stubEnv('INTERNAL_TEST_EMAILS', 'tester@example.org');
    expect(privateAccountConfigCheck()).toMatchObject({ passed: true });
  });

  it('fails on an empty INTERNAL_TEST_EMAILS and never echoes a value', () => {
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', VALID);
    vi.stubEnv('INTERNAL_TEST_EMAILS', '');
    const r = privateAccountConfigCheck();
    expect(r.passed).toBe(false);
    expect(r.message).toContain('INTERNAL_TEST_EMAILS is empty');
    expect(JSON.stringify(r)).not.toContain('@example.org');
  });

  it('fails on a missing registry in production', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', '');
    vi.stubEnv('INTERNAL_TEST_EMAILS', 'tester@example.org');
    const r = privateAccountConfigCheck();
    expect(r.passed).toBe(false);
    expect(r.message).toContain('MINDY_PRIVATE_ACCOUNT_REGISTRIES is missing');
  });

  it('flags a malformed INTERNAL_TEST_EMAILS entry (including consecutive dots) without echoing it', () => {
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', VALID);
    vi.stubEnv('INTERNAL_TEST_EMAILS', 'tester@example.org,tester.example.org,tester@example..org');
    const r = privateAccountConfigCheck();
    expect(r.passed).toBe(false);
    expect(r.message).toContain('2 malformed entries');
    expect(JSON.stringify(r)).not.toContain('tester.example.org');
    expect(JSON.stringify(r)).not.toContain('tester@example..org');
  });

  it('flags malformed MINDY_PRIVATE_ACCOUNT_REGISTRIES without echoing addresses in result or console.error', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sentinel = 'sentinel-secret@example.org';
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', `{"advocates":[{"email":"${sentinel}"}`); // invalid JSON
    vi.stubEnv('INTERNAL_TEST_EMAILS', 'tester@example.org');
    const r = privateAccountConfigCheck();
    expect(r.passed).toBe(false);
    expect(r.message).toContain('MINDY_PRIVATE_ACCOUNT_REGISTRIES is malformed');
    expect(JSON.stringify(r)).not.toContain(sentinel);
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain(sentinel);
  });
});

it('rejects requests through the shared cron guard when no secret is configured', async () => {
  vi.stubEnv('CRON_SECRET', undefined);
  const guard = vi.spyOn(cronAuth, 'hasValidCronSecret');
  const request = new NextRequest('http://localhost/api/cron/health-check');

  const response = await GET(request);

  expect(guard).toHaveBeenCalledWith(request);
  expect(response.status).toBe(401);
});

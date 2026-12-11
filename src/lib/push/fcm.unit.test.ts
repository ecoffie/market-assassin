import { generateKeyPairSync } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('rechecks device ownership after authorization and omits a revoked FCM recipient', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  vi.stubEnv('FCM_SERVICE_ACCOUNT_JSON', JSON.stringify({
    project_id: 'fixture-project',
    client_email: 'fixture@example.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }));
  let revoked = false;
  const transport = vi.fn(async (url: string) => {
    expect(url).toBe('https://oauth2.googleapis.com/token');
    revoked = true;
    return Response.json({ access_token: 'temporary-fixture', expires_in: 300 });
  });
  vi.stubGlobal('fetch', transport);
  const { sendFcm } = await import('./fcm');
  const outcome = await sendFcm(['fixture-token'], { title: 'Test', body: 'Test', url: '/app' }, async (tokens) => {
    return revoked ? [] : tokens;
  });
  expect(outcome).toEqual([]);
  expect(transport).toHaveBeenCalledTimes(1);
});

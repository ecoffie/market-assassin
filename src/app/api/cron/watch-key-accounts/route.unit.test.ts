import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { sendOpsAlert } from '@/lib/ops-alert';
import { GET } from './route';

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('logs and skips account reads and email when the watched account is missing', async () => {
  vi.stubEnv('WATCH_KEY_ACCOUNT_EMAIL', undefined);
  vi.stubEnv('CRON_SECRET', 'test-dispatch-token');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const response = await GET(new NextRequest('https://example.com/api/cron/watch-key-accounts', {
    headers: { authorization: 'Bearer test-dispatch-token' },
  }));
  expect(response.status).toBe(503);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('WATCH_KEY_ACCOUNT_EMAIL'));
  expect(createClient).not.toHaveBeenCalled();
  expect(sendOpsAlert).not.toHaveBeenCalled();
});

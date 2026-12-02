/**
 * Only a dispatcher-authorised run (the CRON_SECRET bearer) records the job's outcome; a manual ?password= run must not
 * overwrite the record of a missed scheduled run (Reviewer B on #2837).
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const report = vi.fn(async () => {});
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: report }));
vi.mock('@/lib/gov-contacts/refresh-dodaac-directory', () => ({
  refreshDodaacDirectory: vi.fn(async () => ({ upserted: 1 })),
  refreshSamOfficeNames: vi.fn(async () => ({ updated: 1 })),
  refreshOfficeEarlySignal: vi.fn(async () => ({ scored: 1 })),
}));

const env = { CRON_SECRET: process.env.CRON_SECRET, ADMIN_PASSWORD: process.env.ADMIN_PASSWORD };
beforeEach(() => { process.env.CRON_SECRET = 'test-cron-secret-value'; process.env.ADMIN_PASSWORD = 'test-admin-password'; report.mockClear(); });
afterEach(() => {
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const call = async (url: string, headers: Record<string, string> = {}) => {
  const { GET } = await import('./route');
  return GET(new NextRequest(url, { headers }));
};

describe('refresh-dodaac-directory outcome reporting', () => {
  it('a dispatcher run (CRON_SECRET bearer) records its outcome', async () => {
    const r = await call('https://getmindy.ai/api/cron/refresh-dodaac-directory', { authorization: 'Bearer test-cron-secret-value' });
    expect(r.status).toBe(200);
    expect(report).toHaveBeenCalledWith('refresh-dodaac-directory', 'success', undefined);
  });
  it('a manual ?password= run does the work but records nothing', async () => {
    const r = await call('https://getmindy.ai/api/cron/refresh-dodaac-directory?password=test-admin-password');
    expect(r.status).toBe(200);
    expect(report).not.toHaveBeenCalled();
  });
  it('a dry run records nothing even from the dispatcher', async () => {
    await call('https://getmindy.ai/api/cron/refresh-dodaac-directory?dry=1', { authorization: 'Bearer test-cron-secret-value' });
    expect(report).not.toHaveBeenCalled();
  });
});

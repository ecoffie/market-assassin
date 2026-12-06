/**
 * KV outage: rate limiting never becomes "unlimited", and a failing KV is VISIBLE (split from #1973).
 *
 * (a) checkRateLimit on a KV error enforces the same limit per instance (was `allowed: true`)
 * (b) the KV-failure ops signal fires at most once per instance per 15 minutes, and checks delivery
 * (c) NOT shipped here, pinned so it cannot slip in: access checks do not serve a last-known value during an
 *     outage (24h stale-access serving is an entitlement-policy decision for Eric).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const kvMock = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), del: vi.fn(), incr: vi.fn(), expire: vi.fn(), ttl: vi.fn() }));
const opsMock = vi.hoisted(() => ({ sendOpsAlert: vi.fn(async () => ({ ok: true })) }));
vi.mock('@vercel/kv', () => ({ kv: kvMock }));
vi.mock('@/lib/ops-alert', () => opsMock);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2015-06-15T12:00:00Z'));
  for (const fn of Object.values(kvMock)) fn.mockReset();
  opsMock.sendOpsAlert.mockReset();
  opsMock.sendOpsAlert.mockImplementation(async () => ({ ok: true }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('checkRateLimit when KV throws', () => {
  it('enforces the same limit per instance instead of allowing everything', async () => {
    kvMock.incr.mockRejectedValue(new Error('ERR max requests limit exceeded'));
    const { checkRateLimit } = await import('./rate-limit');
    const limit = 5;
    for (let i = 0; i < limit; i++) expect((await checkRateLimit('test:a@b.com', limit, 3600)).allowed).toBe(true);
    const blocked = await checkRateLimit('test:a@b.com', limit, 3600);
    expect(blocked).toMatchObject({ allowed: false, remaining: 0, limit });
    expect((await checkRateLimit('test:other@b.com', limit, 3600)).allowed).toBe(true); // own window per key
    vi.advanceTimersByTime(3601 * 1000);
    expect((await checkRateLimit('test:a@b.com', limit, 3600)).allowed).toBe(true); // window resets
  });

  it('healthy KV path is unchanged', async () => {
    kvMock.incr.mockResolvedValue(3);
    kvMock.ttl.mockResolvedValue(100);
    const { checkRateLimit } = await import('./rate-limit');
    expect(await checkRateLimit('k', 5, 3600)).toMatchObject({ allowed: true, remaining: 2, limit: 5 });
    expect(kvMock.expire).not.toHaveBeenCalled();
  });
});

describe('KV ops signal', () => {
  it('fires once per instance per interval', async () => {
    const { signalKvFailure, KV_OPS_SIGNAL_INTERVAL_MS } = await import('./kv-ops-signal');
    expect(signalKvFailure('quota_exceeded', 'x')).toBe(true);
    expect(signalKvFailure('quota_exceeded', 'x')).toBe(false);
    expect(signalKvFailure('circuit_open', 'y')).toBe(false);
    expect(opsMock.sendOpsAlert).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(KV_OPS_SIGNAL_INTERVAL_MS + 1);
    expect(signalKvFailure('circuit_open', 'y')).toBe(true);
    expect(opsMock.sendOpsAlert).toHaveBeenCalledTimes(2);
  });

  it('many quota errors from rate limiting and access checks produce a single alert', async () => {
    kvMock.incr.mockRejectedValue(new Error('ERR max requests limit exceeded'));
    kvMock.get.mockRejectedValue(new Error('ERR max requests limit exceeded'));
    const { checkRateLimit } = await import('./rate-limit');
    const { hasBriefingsAccessResilient } = await import('./kv-resilience');
    for (let i = 0; i < 20; i++) { await checkRateLimit(`k${i}`, 5, 60); await hasBriefingsAccessResilient(`u${i}@x.com`); }
    expect(opsMock.sendOpsAlert).toHaveBeenCalledTimes(1);
  });

  it('a post that reached nobody is logged, not silently dropped', async () => {
    opsMock.sendOpsAlert.mockImplementation(async () => ({ ok: false, error: 'SLACK_OPS_CHANNEL unset' }));
    const { signalKvFailure } = await import('./kv-ops-signal');
    signalKvFailure('kv_error', 'x');
    await vi.runAllTimersAsync();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('SLACK_OPS_CHANNEL unset'));
  });

  it('the alert text does not promise last-known access serving', async () => {
    const { signalKvFailure } = await import('./kv-ops-signal');
    signalKvFailure('circuit_open', 'x');
    const html = String((opsMock.sendOpsAlert.mock.calls[0] as unknown as [{ html: string }])[0].html);
    expect(html).not.toMatch(/last-known|24h/);
    expect(html).toMatch(/N x the limit/);
  });
});

describe('NOT shipped: no stale-access serving during an outage', () => {
  it('a holder seen while KV was healthy is not served from memory once KV errors past the cache TTL', async () => {
    const { hasBriefingsAccessResilient } = await import('./kv-resilience');
    kvMock.get.mockResolvedValue(true);
    expect(await hasBriefingsAccessResilient('paid@x.com')).toBe(true);
    vi.advanceTimersByTime(31_000); // past the 30s access cache
    kvMock.get.mockRejectedValue(new Error('ERR max requests limit exceeded'));
    expect(await hasBriefingsAccessResilient('paid@x.com')).toBe(false); // behaviour as on main: fallback, else deny
  });
});

describe('audit-kv-only-entitlements never prints raw emails by default (Reviewer A on #2980)', () => {
  it('its --self-test passes: masked by default, revealed only with --reveal', async () => {
    vi.useRealTimers();
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync(process.execPath, ['scripts/audit-kv-only-entitlements.mjs', '--self-test'], { encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('masked by default');
  });
});

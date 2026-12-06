import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// KV store fake: get (peek) vs getdel (consume) are tracked separately.
const store = new Map<string, unknown>();
const getdel = vi.fn(async (k: string) => { const v = store.get(k) ?? null; store.delete(k); return v; });
const get = vi.fn(async (k: string) => store.get(k) ?? null);
vi.mock('@vercel/kv', () => ({ kv: { get: (k: string) => get(k), getdel: (k: string) => getdel(k), set: vi.fn() } }));

const req = (token: string) => new NextRequest('https://getmindy.ai/api/access-links/consume', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
});
async function consume(token: string) {
  const { POST } = await import('./route');
  return POST(req(token));
}

beforeEach(() => { store.clear(); get.mockClear(); getdel.mockClear(); });
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('access-link consume when TWO_FACTOR_SECRET is missing (Codex pre-check P1)', () => {
  it('a briefings link returns 503 and is NOT consumed — the same link works after recovery', async () => {
    store.set('access-link:tok-b', { email: 'u@example.com', destination: 'briefings', createdAt: 'x' });
    vi.stubEnv('TWO_FACTOR_SECRET', '');
    vi.stubEnv('ADMIN_PASSWORD', 'admin-password-value');
    const res = await consume('tok-b');
    expect(res.status).toBe(503);
    expect(getdel).not.toHaveBeenCalled();
    expect(store.has('access-link:tok-b')).toBe(true);

    vi.stubEnv('TWO_FACTOR_SECRET', 'real-two-factor-secret');
    vi.resetModules();
    const ok = await consume('tok-b');
    const body = await ok.json();
    expect(ok.status).toBe(200);
    expect(body.sessionToken).toBeTruthy();
  });

  it('a preferences link still works without the secret (never mints a session)', async () => {
    store.set('access-link:tok-p', { email: 'u@example.com', destination: 'preferences', createdAt: 'x' });
    vi.stubEnv('TWO_FACTOR_SECRET', '');
    const res = await consume('tok-p');
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.destination).toBe('preferences');
    expect(body.sessionToken).toBeUndefined();
    expect(getdel).toHaveBeenCalledTimes(1);
  });
});

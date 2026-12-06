import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  authed: true, flag: true, limited: false,
  scope: { kind: 'client', email: 'coach@example.com', workspaceId: 'ws-1', vaultEmail: 'ws-1@clients.getmindy.ai' } as Record<string, unknown>,
  runArgs: [] as unknown[],
  limitCalls: 0,
}));
vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: async (_r: unknown, email: string) => (h.authed ? { authenticated: true, email } : { authenticated: false, error: 'Unauthorized' }) }));
vi.mock('@/lib/vault/flags', () => ({ vaultDocEnabledFor: () => h.flag }));
vi.mock('@/lib/vault/rate-limits', () => ({ checkVaultLimit: async () => { h.limitCalls += 1; return h.limited ? { allowed: false, retryAfterSeconds: 60, message: 'slow down' } : { allowed: true }; } }));
vi.mock('@/lib/chat/chat-acting-scope', async (orig) => ({ ...(await orig<typeof import('@/lib/chat/chat-acting-scope')>()), resolveChatActingScope: async () => h.scope }));
vi.mock('@/lib/chat/generate-document-tool', () => ({ makeGenerateDocumentTool: () => ({ execute: async () => ({ ok: true, version: 1, files: [{ format: 'docx', document_id: 'd1' }] }) }) }));
vi.mock('@/lib/capstat-rebuild/deps', () => ({ productionRebuildDeps: () => ({ sam: vi.fn(), awards: vi.fn(), upload: vi.fn(), writer: vi.fn(), today: () => '2026-11-29', save: vi.fn() }) }));
vi.mock('@/lib/client-package/store', async (orig) => ({ ...(await orig<typeof import('@/lib/client-package/store')>()), clientBusinessName: async () => 'Example Client LLC', findLatestRecipeDocument: async () => null }));
vi.mock('@/lib/client-package/runner', () => ({ runClientPackage: async (input: unknown, deps: { clientWorkspaceId: string; clientName: string }) => { h.runArgs.push({ input, ws: deps.clientWorkspaceId, name: deps.clientName }); return { ok: true, packageId: 'pkg-1', rows: [], index: { documentId: 'i1', version: 1 } }; } }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ storage: {}, from: () => ({}) }) }));

const req = (body: Record<string, unknown>) => new NextRequest('http://localhost/api/app/client-package', { method: 'POST', body: JSON.stringify({ email: 'coach@example.com', uei: 'ZZTEST000001', ...body }) });

describe('POST /api/app/client-package', () => {
  beforeEach(() => { h.authed = true; h.flag = true; h.limited = false; h.scope = { kind: 'client', email: 'coach@example.com', workspaceId: 'ws-1', vaultEmail: 'ws-1@clients.getmindy.ai' }; h.runArgs = []; h.limitCalls = 0; });

  it('gates: bad UEI 400, signed out 401, flag off 404, rate limit 429; nothing runs', async () => {
    const { POST } = await import('./route');
    expect((await POST(req({ uei: 'x' }))).status).toBe(400);
    h.authed = false; expect((await POST(req({}))).status).toBe(401); h.authed = true;
    h.flag = false; expect((await POST(req({}))).status).toBe(404); h.flag = true;
    h.limited = true; expect((await POST(req({}))).status).toBe(429);
    expect(h.runArgs).toEqual([]);
  });

  it('refuses outside an authorized client scope (own workspace or unconfirmed): 409, nothing runs', async () => {
    const { POST } = await import('./route');
    h.scope = { kind: 'own', email: 'coach@example.com' };
    const res = await POST(req({}));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('client_scope_required');
    h.scope = { kind: 'unavailable', email: 'coach@example.com' };
    expect((await POST(req({}))).status).toBe(409);
    expect(h.runArgs).toEqual([]);
    expect(h.limitCalls).toBe(0); // a refused run never uses one of the hourly runs
  });

  it('in client scope: runs for that client workspace with the org’s client name and returns the index', async () => {
    const { POST } = await import('./route');
    const res = await POST(req({ target_agency: 'Department of the Navy' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, packageId: 'pkg-1', index: { documentId: 'i1' } });
    expect(h.runArgs[0]).toEqual({ input: { uei: 'ZZTEST000001', targetAgency: 'Department of the Navy', uploadDocumentId: null }, ws: 'ws-1', name: 'Example Client LLC' });
  });
});

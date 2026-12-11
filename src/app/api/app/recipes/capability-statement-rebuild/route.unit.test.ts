import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  authed: true,
  flag: true,
  limited: false,
  scope: { kind: 'own', email: 'pro@example.com' } as Record<string, unknown>,
  samCalls: [] as Array<{ cacheOnly: boolean }>,
  cached: null as unknown,
  live: null as unknown,
  liveStatus: 'not_found',
  uploadOwner: [] as string[],
  executeArgs: [] as unknown[],
  llm: vi.fn(),
  del: false,
  order: [] as string[],
  toolDeps: [] as Array<{ epoch?: Record<string, string> }>,
}));

vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: async (_r: unknown, email: string) => (h.order.push('auth'), h.authed ? { authenticated: true, email } : { authenticated: false, error: 'Unauthorized' }) }));
vi.mock('@/lib/vault/flags', () => ({ vaultDocEnabledFor: () => h.flag, vaultCompleteDeletionEnabled: () => h.del }));
vi.mock('@vercel/kv', async () => { const { fakeKv } = await import('@/lib/vault/fake-kv.testing'); return { kv: { ...fakeKv.kv, get: async (k: string) => { h.order.push('epoch-read'); return fakeKv.kv.get(k); } } }; });
vi.mock('@/lib/vault/rate-limits', () => ({ checkVaultLimit: async () => (h.limited ? { allowed: false, retryAfterSeconds: 60, message: 'slow down' } : { allowed: true }) }));
vi.mock('@/lib/chat/chat-acting-scope', async (orig) => ({ ...(await orig<typeof import('@/lib/chat/chat-acting-scope')>()), resolveChatActingScope: async () => h.scope }));
vi.mock('@/lib/chat/generate-document-tool', () => ({ makeGenerateDocumentTool: (deps: { epoch?: Record<string, string> }) => (h.toolDeps.push(deps), { execute: async (a: unknown) => { h.executeArgs.push(a); return { ok: true, files: [{ format: 'pdf', document_id: 'd1' }] }; } }) }));
vi.mock('@/mcp/tools/sam-entity', () => ({
  lookupSamEntity: async (_i: unknown, o: { cacheOnly?: boolean } = {}) => {
    h.samCalls.push({ cacheOnly: !!o.cacheOnly });
    return o.cacheOnly ? { entity: h.cached } : { entity: h.live, _meta: { lookup_status: h.liveStatus } };
  },
}));
vi.mock('@/lib/capstat-rebuild/firm-awards', () => ({ fetchFirmAwardHistory: async () => ({ history: { state: 'known', awards: [] }, totalAwards: 0 }) }));
vi.mock('@/lib/llm/call-llm', () => ({ callLLM: (...a: unknown[]) => h.llm(...a) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const q: Record<string, unknown> = {};
    const chain = () => q;
    Object.assign(q, { select: chain, is: chain, eq: (col: string, v: string) => { if (col === 'user_email') h.uploadOwner.push(v); return q; }, maybeSingle: async () => ({ data: { id: '00000000-0000-4000-8000-000000000001', original_filename: 'current.pdf', extracted_text: 'Application development for federal agencies\nContact: pat@example.com (555) 010-0199' }, error: null }) });
    return { from: () => q, storage: {} };
  },
}));

const ENTITY = { ueiSAM: 'ZZTEST000001', cageCode: '0ZZ01', legalBusinessName: 'Example Systems LLC', naicsList: [{ naicsCode: '541512', isPrimary: true }], registrationStatus: 'Active', isActive: true };
const req = (body: Record<string, unknown>) => new NextRequest('http://localhost/api/app/recipes/capability-statement-rebuild', { method: 'POST', body: JSON.stringify({ email: 'pro@example.com', uei: 'ZZTEST000001', ...body }) });

describe('POST /api/app/recipes/capability-statement-rebuild', () => {
  beforeEach(() => {
    h.authed = true; h.flag = true; h.limited = false; h.scope = { kind: 'own', email: 'pro@example.com' };
    h.samCalls = []; h.cached = ENTITY; h.live = null; h.liveStatus = 'not_found'; h.uploadOwner = []; h.executeArgs = []; h.del = false; h.order = []; h.toolDeps = [];
    h.llm.mockReset(); h.llm.mockResolvedValue({ text: JSON.stringify({ value_statement: [], competencies: [{ text: 'Registered under NAICS 541512.', cites: ['sam.naics.541512'] }], differentiators: [] }) });
  });

  it('gates: bad UEI 400, signed out 401, flag off 404, rate limit 429, workspace unconfirmed 409; nothing is written', async () => {
    const { POST } = await import('./route');
    expect((await POST(req({ uei: 'short' }))).status).toBe(400);
    h.authed = false; expect((await POST(req({}))).status).toBe(401); h.authed = true;
    h.flag = false; expect((await POST(req({}))).status).toBe(404); h.flag = true;
    h.limited = true; expect((await POST(req({}))).status).toBe(429); h.limited = false;
    h.scope = { kind: 'unavailable', email: 'pro@example.com' }; expect((await POST(req({}))).status).toBe(409);
    expect(h.llm).not.toHaveBeenCalled();
    expect(h.executeArgs).toEqual([]);
  });

  it('happy path: SAM from the cache (no live call), one LLM write (sensitive data class), saved via create_document, notes returned', async () => {
    const { POST } = await import('./route');
    const res = await POST(req({}));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, title: 'Example Systems LLC Capability Statement', files: [{ format: 'pdf', document_id: 'd1' }] });
    expect(body.notes.history).toBe('Thin federal award history (0 awards found)');
    expect(h.samCalls).toEqual([{ cacheOnly: true }]);
    expect(h.llm).toHaveBeenCalledTimes(1);
    expect(h.llm.mock.calls[0]![0]).toMatchObject({ dataClass: 'sensitive', tool: 'capstat_rebuild', json: true });
    expect((h.executeArgs[0] as { doc_model: { kind: string } }).doc_model.kind).toBe('capability_statement');
  });

  it('SAM: live only on a mirror miss; a live failure is 503 (never "not registered"); a true miss is 404', async () => {
    const { POST } = await import('./route');
    h.cached = null; h.live = ENTITY;
    expect((await POST(req({}))).status).toBe(200);
    expect(h.samCalls).toEqual([{ cacheOnly: true }, { cacheOnly: false }]);
    h.live = null; h.liveStatus = 'lookup_failed';
    expect((await POST(req({}))).status).toBe(503);
    h.liveStatus = 'not_found';
    expect((await POST(req({}))).status).toBe(404);
  });

  it("coach acting for a client: the upload is read from the CLIENT's Vault", async () => {
    h.scope = { kind: 'client', email: 'coach@example.com', workspaceId: 'ws1', vaultEmail: 'client-ws1@clients.example' };
    const { POST } = await import('./route');
    const res = await POST(req({ document_id: '00000000-0000-4000-8000-000000000001' }));
    expect(res.status).toBe(200);
    expect(h.uploadOwner).toEqual(['client-ws1@clients.example']);
    expect((await res.json()).notes.before[0]).toBe('Application development for federal agencies');
  });

  it('VAULT_COMPLETE_DELETION on: the deletion epoch is read BEFORE authentication and handed to the document tool; flag off: no epoch, no KV read', async () => {
    const { POST } = await import('./route');
    expect((await POST(req({}))).status).toBe(200);
    expect(h.order).toEqual(['auth']);
    expect(h.toolDeps[0].epoch).toEqual({});
    h.order = []; h.toolDeps = []; h.del = true;
    expect((await POST(req({}))).status).toBe(200);
    expect(h.order.indexOf('epoch-read')).toBeGreaterThanOrEqual(0);
    expect(h.order.indexOf('epoch-read')).toBeLessThan(h.order.indexOf('auth'));
    expect(Object.keys(h.toolDeps[0].epoch ?? {})).toHaveLength(1);
  });
});

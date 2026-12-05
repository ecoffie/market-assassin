/**
 * Ask Mindy history: pinned conversations. GET returns pinned_at (pinned rows fetched separately so the
 * 100-row Recents cap cannot drop them), survives the pinned_at column not existing yet, and PATCH pins /
 * unpins only the caller's own conversation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const ME = 'pro@example.com';
const OTHER = 'someone@else.com';
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const S3 = '33333333-3333-4333-8333-333333333333';
const THEIRS = '44444444-4444-4444-8444-444444444444';

type Row = { id: string; user_email: string; title: string; message_count: number; updated_at: string; pinned_at?: string | null };
const state: {
  rows: Row[];
  columnMissing: boolean;
  limits: number[];
  updates: Array<{ values: Record<string, unknown>; filters: Record<string, unknown> }>;
} = { rows: [], columnMissing: false, limits: [], updates: [] };

const MISSING = { code: '42703', message: 'column mindy_chat_sessions.pinned_at does not exist' };

vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: async (_r: unknown, email: string) => ({ authenticated: true, email }) }));
vi.mock('@/lib/access/chat-access', () => ({ canUseAskMindy: async () => true }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));

function builder() {
  const eq: Record<string, unknown> = {};
  let selectCols = '';
  let pinnedFilter: 'not-null' | 'null' | null = null;
  let limit = Infinity;
  let order: string | null = null;
  let update: Record<string, unknown> | null = null;
  const q: Record<string, unknown> = {};
  q.select = (cols: string) => { selectCols = cols; return q; };
  q.update = (values: Record<string, unknown>) => { update = values; return q; };
  q.eq = (k: string, v: unknown) => { eq[k] = v; return q; };
  q.not = (k: string, op: string, v: unknown) => { if (k === 'pinned_at' && op === 'is' && v === null) pinnedFilter = 'not-null'; return q; };
  q.is = (k: string, v: unknown) => { if (k === 'pinned_at' && v === null) pinnedFilter = 'null'; return q; };
  q.order = (k: string) => { order = order ?? k; return q; };
  q.limit = (n: number) => { limit = n; state.limits.push(n); return q; };
  q.then = (res: (v: unknown) => unknown) => {
    const touchesPinned = selectCols.includes('pinned_at') || pinnedFilter !== null || (update && 'pinned_at' in update);
    if (state.columnMissing && touchesPinned) return Promise.resolve({ data: null, error: MISSING, count: null }).then(res);
    let rows = state.rows.filter((r) => Object.entries(eq).every(([k, v]) => (r as Record<string, unknown>)[k] === v));
    if (update) {
      state.updates.push({ values: update, filters: { ...eq } });
      rows.forEach((r) => Object.assign(r, update));
      return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null, count: rows.length }).then(res);
    }
    if (pinnedFilter === 'not-null') rows = rows.filter((r) => r.pinned_at);
    if (pinnedFilter === 'null') rows = rows.filter((r) => !r.pinned_at);
    const key = (order || 'updated_at') as keyof Row;
    rows = [...rows].sort((a, b) => String(b[key]).localeCompare(String(a[key]))).slice(0, limit);
    const cols = selectCols.split(',').map((c) => c.trim());
    const data = rows.map((r) => Object.fromEntries(cols.map((c) => [c, (r as Record<string, unknown>)[c] ?? null])));
    return Promise.resolve({ data, error: null }).then(res);
  };
  return q;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => builder() }) }));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'srk');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  state.columnMissing = false; state.limits = []; state.updates = [];
  state.rows = [
    { id: S1, user_email: ME, title: 'Navy cyber', message_count: 4, updated_at: '2026-12-03T00:00:00Z', pinned_at: null },
    { id: S2, user_email: ME, title: 'VA IT', message_count: 2, updated_at: '2026-12-01T00:00:00Z', pinned_at: '2026-12-04T00:00:00Z' },
    { id: S3, user_email: ME, title: '8(a) basics', message_count: 2, updated_at: '2026-12-02T00:00:00Z', pinned_at: null },
    { id: THEIRS, user_email: OTHER, title: 'Not yours', message_count: 1, updated_at: '2026-12-05T00:00:00Z', pinned_at: null },
  ];
});

async function route() {
  vi.resetModules();
  return import('./route');
}
async function list() {
  const { GET } = await route();
  const res = await GET({ nextUrl: new URL(`https://getmindy.ai/api/app/chat-sessions?email=${ME}`) } as never);
  return { status: res.status, body: await res.json() };
}
async function patch(body: Record<string, unknown>) {
  const { PATCH } = await route();
  const res = await PATCH({ json: async () => body } as never);
  return { status: res.status, body: await res.json() };
}

describe('chat-sessions GET: pinned_at', () => {
  it('returns pinned_at on every row, only the caller’s rows, newest-updated first', async () => {
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.sessions.map((s: Row) => s.id)).toEqual([S1, S3, S2]);
    expect(body.sessions.find((s: Row) => s.id === S2).pinned_at).toBe('2026-12-04T00:00:00Z');
    expect(body.sessions.find((s: Row) => s.id === S1).pinned_at).toBeNull();
    expect(JSON.stringify(body)).not.toContain('Not yours');
  });

  it('a pinned conversation older than the 100 most recent is still returned', async () => {
    const recent = Array.from({ length: 120 }, (_, i) => ({
      id: `r${i}`, user_email: ME, title: `chat ${i}`, message_count: 1,
      updated_at: `2026-11-${String(10 + (i % 18)).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00Z`, pinned_at: null,
    }));
    state.rows = [...recent, { id: S2, user_email: ME, title: 'Old pinned', message_count: 1, updated_at: '2025-01-01T00:00:00Z', pinned_at: '2026-12-04T00:00:00Z' }];
    const { body } = await list();
    expect(body.sessions.some((s: Row) => s.id === S2)).toBe(true);
    expect(body.sessions.filter((s: Row) => !s.pinned_at)).toHaveLength(100);
  });

  it('survives the pinned_at column not existing yet: lists everything as unpinned', async () => {
    state.columnMissing = true;
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.sessions.map((s: Row) => s.id)).toEqual([S1, S3, S2]);
    expect(body.sessions.every((s: Row) => s.pinned_at === null)).toBe(true);
    expect(console.warn).toHaveBeenCalled();
    expect(state.limits).toContain(100);
  });
});

describe('chat-sessions PATCH: pin / unpin', () => {
  it('pins the caller’s own conversation (pinned_at = now) and returns the row', async () => {
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(200);
    expect(body.session.id).toBe(S1);
    expect(typeof body.session.pinned_at).toBe('string');
    expect(Number.isNaN(Date.parse(body.session.pinned_at))).toBe(false);
    expect(state.updates[0].filters).toEqual({ id: S1, user_email: ME });
  });

  it('unpins (pinned_at = null)', async () => {
    const { status, body } = await patch({ email: ME, sessionId: S2, pinned: false });
    expect(status).toBe(200);
    expect(body.session.pinned_at).toBeNull();
    expect(state.updates[0].values).toEqual({ pinned_at: null });
  });

  it('404s for a conversation that is not the caller’s, and does not change it', async () => {
    const { status, body } = await patch({ email: ME, sessionId: THEIRS, pinned: true });
    expect(status).toBe(404);
    expect(body.error).toBe('conversation not found');
    expect(state.rows.find((r) => r.id === THEIRS)!.pinned_at).toBeNull();
  });

  it('rejects a non-boolean pinned and a non-uuid sessionId without writing', async () => {
    expect((await patch({ email: ME, sessionId: S1, pinned: 'yes' })).status).toBe(400);
    expect((await patch({ email: ME, sessionId: 'nope', pinned: true })).status).toBe(400);
    expect(state.updates).toEqual([]);
  });

  it('says clearly when the pinned_at column is missing', async () => {
    state.columnMissing = true;
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(409);
    expect(body.error).toBe('pinning_unavailable');
  });
});

/**
 * Ask Mindy history: pinned conversations. GET returns pinned_at from ONE query (pinned first, then newest,
 * limit 120; pins are capped at 20 so none can fall outside it) and survives the pinned_at column not existing
 * yet. PATCH validates its body, applies the same Ask Mindy entitlement as GET, enforces the 20-pin cap
 * (refusing when the count is unknown), and pins / unpins only the caller's own conversation. A pin change that
 * was received before a newer one (a late original statement) is refused by the pin_changed_at compare-and-set
 * (#3025 P1-1), and the route keeps working before that column exists.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ME = 'pro@example.com';
const OTHER = 'someone@else.com';
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const S3 = '33333333-3333-4333-8333-333333333333';
const THEIRS = '44444444-4444-4444-8444-444444444444';

type Row = { id: string; user_email: string; title: string; message_count: number | null; updated_at: string; pinned_at?: string | null; pin_changed_at?: string | null };
type Query = {
  selectCols: string; head: boolean; counted: boolean; eq: Record<string, unknown>; neq: Record<string, unknown>;
  orExpr: string | null;
  pinnedFilter: 'not-null' | null; orders: Array<[string, Record<string, unknown> | undefined]>; limit: number | null;
  update: Record<string, unknown> | null;
};
const state: {
  rows: Row[];
  columnMissing: boolean;
  /** pin_changed_at (the compare-and-set column) does not exist yet. */
  casColumnMissing: boolean;
  /** Gates for the next UPDATE statements: each one waits for its gate before it executes (a statement still queued in Postgres). */
  heldUpdates: Array<Promise<void>>;
  heldCount: number;
  nullCount: boolean;
  entitled: boolean;
  authOk: boolean;
  missingError: { code: string; message: string };
  queries: Query[];
  updates: Array<{ values: Record<string, unknown>; filters: Record<string, unknown> }>;
} = { rows: [], columnMissing: false, casColumnMissing: false, heldUpdates: [], heldCount: 0, nullCount: false, entitled: true, authOk: true, missingError: { code: '', message: '' }, queries: [], updates: [] };

const MISSING = { code: '42703', message: 'column mindy_chat_sessions.pinned_at does not exist' };

vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: async (_r: unknown, email: string) =>
    state.authOk ? { authenticated: true, email } : { authenticated: false, error: 'Unauthorized' },
}));
vi.mock('@/lib/access/chat-access', () => ({ canUseAskMindy: async () => state.entitled }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));

function builder() {
  const qs: Query = { selectCols: '', head: false, counted: false, eq: {}, neq: {}, orExpr: null, pinnedFilter: null, orders: [], limit: null, update: null };
  state.queries.push(qs);
  const q: Record<string, unknown> = {};
  q.select = (cols: string, opts?: { head?: boolean; count?: string }) => { qs.selectCols = cols; qs.head = !!opts?.head; qs.counted = opts?.count === 'exact'; return q; };
  q.update = (values: Record<string, unknown>) => { qs.update = values; return q; };
  q.eq = (k: string, v: unknown) => { qs.eq[k] = v; return q; };
  q.neq = (k: string, v: unknown) => { qs.neq[k] = v; return q; };
  q.or = (expr: string) => { qs.orExpr = expr; return q; };
  q.not = (k: string, op: string, v: unknown) => { if (k === 'pinned_at' && op === 'is' && v === null) qs.pinnedFilter = 'not-null'; return q; };
  q.order = (k: string, o?: Record<string, unknown>) => { qs.orders.push([k, o]); return q; };
  q.limit = (n: number) => { qs.limit = n; return q; };
  const exec = (): Promise<unknown> => {
    const touchesPinned = qs.selectCols.includes('pinned_at') || qs.pinnedFilter !== null
      || qs.orders.some(([k]) => k === 'pinned_at') || (qs.update && 'pinned_at' in qs.update);
    // Real supabase-js: a HEAD error response has no body, so the error arrives as { message: '' } (no code, no
    // column name). Only a request with a body carries the Postgres error.
    if (state.columnMissing && touchesPinned) return Promise.resolve({ data: null, error: qs.head ? { message: '' } : state.missingError, count: null });
    const touchesCas = qs.selectCols.includes('pin_changed_at') || (qs.update && 'pin_changed_at' in qs.update)
      || (qs.orExpr?.includes('pin_changed_at') ?? false);
    if (state.casColumnMissing && touchesCas) {
      return Promise.resolve({ data: null, error: { code: '42703', message: 'column mindy_chat_sessions.pin_changed_at does not exist' }, count: null });
    }
    let rows = state.rows.filter((r) => Object.entries(qs.eq).every(([k, v]) => (r as Record<string, unknown>)[k] === v))
      .filter((r) => Object.entries(qs.neq).every(([k, v]) => (r as Record<string, unknown>)[k] !== v));
    if (qs.orExpr === 'message_count.is.null,message_count.neq.0') {
      rows = rows.filter((r) => r.message_count === null || r.message_count !== 0);
    }
    if (qs.pinnedFilter === 'not-null') rows = rows.filter((r) => r.pinned_at);
    // The compare-and-set predicate, evaluated NOW (when the statement runs), like Postgres does after any lock wait.
    const cas = qs.update ? /^pin_changed_at\.is\.null,pin_changed_at\.lt\.(.+)$/.exec(qs.orExpr ?? '') : null;
    if (cas) rows = rows.filter((r) => !r.pin_changed_at || Date.parse(r.pin_changed_at) < Date.parse(cas[1]));
    if (qs.head) return Promise.resolve({ data: null, error: null, count: state.nullCount ? null : rows.length });
    if (qs.counted && !qs.update) {
      const total = state.nullCount ? null : rows.length;
      const page = qs.limit !== null ? rows.slice(0, qs.limit) : rows;
      return Promise.resolve({ data: page.map((r) => ({ id: r.id })), error: null, count: total });
    }
    if (qs.update) {
      if (rows.length) state.updates.push({ values: qs.update, filters: { ...qs.eq } }); // only statements that wrote a row
      rows.forEach((r) => Object.assign(r, qs.update));
      return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null, count: rows.length });
    }
    // Apply orders: pinned_at desc nulls last, then updated_at desc.
    rows = [...rows].sort((a, b) => {
      for (const [k] of qs.orders) {
        const av = (a as Record<string, unknown>)[k] as string | null | undefined;
        const bv = (b as Record<string, unknown>)[k] as string | null | undefined;
        if (!av && !bv) continue;
        if (!av) return 1;
        if (!bv) return -1;
        const c = String(bv).localeCompare(String(av));
        if (c) return c;
      }
      return 0;
    });
    if (qs.limit !== null) rows = rows.slice(0, qs.limit);
    const cols = qs.selectCols.split(',').map((c) => c.trim());
    const data = rows.map((r) => Object.fromEntries(cols.map((c) => [c, (r as Record<string, unknown>)[c] ?? null])));
    return Promise.resolve({ data, error: null });
  };
  q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
    const gate = qs.update && state.heldUpdates.length ? state.heldUpdates.shift()! : null;
    if (gate) state.heldCount += 1;
    return (gate ? gate.then(exec) : Promise.resolve().then(exec)).then(res, rej);
  };
  return q;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => builder() }) }));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'srk');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  state.columnMissing = false; state.casColumnMissing = false; state.heldUpdates = []; state.heldCount = 0; state.nullCount = false; state.entitled = true; state.authOk = true; state.missingError = MISSING;
  state.queries = []; state.updates = [];
  state.rows = [
    { id: S1, user_email: ME, title: 'Navy cyber', message_count: 4, updated_at: '2024-12-03T00:00:00Z', pinned_at: null },
    { id: S2, user_email: ME, title: 'VA IT', message_count: 2, updated_at: '2024-12-01T00:00:00Z', pinned_at: '2024-12-04T00:00:00Z' },
    { id: S3, user_email: ME, title: '8(a) basics', message_count: 2, updated_at: '2024-12-02T00:00:00Z', pinned_at: null },
    { id: THEIRS, user_email: OTHER, title: 'Not yours', message_count: 1, updated_at: '2024-12-05T00:00:00Z', pinned_at: null },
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
async function patchRaw(json: () => Promise<unknown>) {
  const { PATCH } = await route();
  const res = await PATCH({ json } as never);
  return { status: res.status, body: await res.json() };
}
const patch = (body: unknown) => patchRaw(async () => body);
function pinnedRows(n: number): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i}`, user_email: ME, title: `pinned ${i}`, message_count: 1,
    updated_at: '2025-01-01T00:00:00Z', pinned_at: `2024-11-${String(10 + (i % 18)).padStart(2, '0')}T00:00:00Z`,
  }));
}

describe('chat-sessions GET: pinned_at', () => {
  it('ONE query, ordered pinned_at desc nulls last then updated_at desc, limit 120; returns pinned_at', async () => {
    const { status, body } = await list();
    expect(status).toBe(200);
    const listQueries = state.queries.filter((q) => !q.head && !q.counted && !q.update);
    expect(listQueries).toHaveLength(1);
    expect(listQueries[0].orders).toEqual([
      ['pinned_at', { ascending: false, nullsFirst: false }],
      ['updated_at', { ascending: false }],
    ]);
    expect(listQueries[0].limit).toBe(120);
    expect(body.sessions.map((s: Row) => s.id)).toEqual([S1, S3, S2]); // returned newest-updated first
    expect(body.sessions.find((s: Row) => s.id === S2).pinned_at).toBe('2024-12-04T00:00:00Z');
    expect(body.sessions.find((s: Row) => s.id === S1).pinned_at).toBeNull();
    expect(JSON.stringify(body)).not.toContain('Not yours');
  });

  it('20 old pinned conversations behind 200 newer ones are all returned', async () => {
    const recent = Array.from({ length: 200 }, (_, i) => ({
      id: `r${i}`, user_email: ME, title: `chat ${i}`, message_count: 1,
      updated_at: `2024-11-${String(10 + (i % 18)).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00Z`, pinned_at: null,
    }));
    state.rows = [...recent, ...pinnedRows(20)];
    const { body } = await list();
    expect(body.sessions.filter((s: Row) => s.pinned_at)).toHaveLength(20);
    expect(body.sessions).toHaveLength(120);
  });

  it('survives the pinned_at column not existing yet: retries without it, lists everything as unpinned', async () => {
    state.columnMissing = true;
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.sessions.map((s: Row) => s.id)).toEqual([S1, S3, S2]);
    expect(body.sessions.every((s: Row) => s.pinned_at === null)).toBe(true);
    expect(console.warn).toHaveBeenCalled();
    const retry = state.queries[state.queries.length - 1];
    expect(retry.selectCols).not.toContain('pinned_at');
    expect(retry.orders.map(([k]) => k)).toEqual(['updated_at']);
  });
});

describe('chat-sessions PATCH: pin / unpin', () => {
  it('pins the caller’s own conversation (pinned_at = now) and returns the row', async () => {
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(200);
    expect(body.session.id).toBe(S1);
    expect(Number.isNaN(Date.parse(body.session.pinned_at))).toBe(false);
    expect(state.updates[0].filters).toEqual({ id: S1, user_email: ME });
  });

  it('unpins (pinned_at = null) without counting pins', async () => {
    const { status, body } = await patch({ email: ME, sessionId: S2, pinned: false });
    expect(status).toBe(200);
    expect(body.session.pinned_at).toBeNull();
    expect(Object.keys(state.updates[0].values).sort()).toEqual(['pin_changed_at', 'pinned_at']);
    expect(state.updates[0].values.pinned_at).toBeNull();
    expect(state.queries.some((q) => q.head || q.counted)).toBe(false);
  });

  it('404s for a conversation that is not the caller’s, and does not change it', async () => {
    const { status, body } = await patch({ email: ME, sessionId: THEIRS, pinned: true });
    expect(status).toBe(404);
    expect(body.error).toBe('conversation not found');
    expect(state.rows.find((r) => r.id === THEIRS)!.pinned_at).toBeNull();
  });

  it('403s without the Ask Mindy entitlement (same shape as GET) and writes nothing', async () => {
    state.entitled = false;
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(403);
    expect(body).toEqual({ error: 'pro_required', upgrade: true });
    expect(state.updates).toEqual([]);
  });

  it('409 pin_limit when the caller already has 20 other pinned conversations', async () => {
    state.rows.push(...pinnedRows(19)); // + S2 = 20 pinned
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(409);
    expect(body).toEqual({ error: 'pin_limit', message: 'You can pin up to 20 conversations. Unpin one first.' });
    expect(state.updates).toEqual([]);
    const countQ = state.queries.find((q) => q.counted)!;
    expect(countQ.head).toBe(false); // a HEAD error has no body (see the mock)
    expect(countQ.limit).toBe(1);    // tiny body; count:'exact' is still the full total
    expect(countQ.eq).toEqual({ user_email: ME });
    expect(countQ.pinnedFilter).toBe('not-null');
  });

  it('at 19 pinned the 20th pin is allowed', async () => {
    state.rows.push(...pinnedRows(18)); // + S2 = 19
    expect((await patch({ email: ME, sessionId: S1, pinned: true })).status).toBe(200);
  });

  it('503 (never allowed) when the pin count comes back null', async () => {
    state.nullCount = true;
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(503);
    expect(body.error).toBe('pin_count_unavailable');
    expect(state.updates).toEqual([]);
  });

  it.each([
    ['null body', null],
    ['array body', [1]],
    ['string body', 'pin'],
    ['numeric email', { email: 5, sessionId: S1, pinned: true }],
    ['object sessionId', { email: ME, sessionId: { id: S1 }, pinned: true }],
    ['string pinned', { email: ME, sessionId: S1, pinned: 'yes' }],
    ['non-uuid sessionId', { email: ME, sessionId: 'nope', pinned: true }],
  ])('400 for a malformed body (%s), never a throw', async (_label, body) => {
    const { status } = await patch(body);
    expect(status).toBe(400);
    expect(state.updates).toEqual([]);
  });

  it('400 for unparseable JSON', async () => {
    const { status } = await patchRaw(async () => { throw new SyntaxError('bad json'); });
    expect(status).toBe(400);
  });

  it('says clearly when the pinned_at column is missing', async () => {
    state.columnMissing = true;
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(409);
    expect(body.error).toBe('pinning_unavailable');
  });

  it('the pin COUNT query is not HEAD, so a missing column on PIN is 409, not a bodyless 500', async () => {
    // Before the fix the count query was `head: true`; real supabase-js turns that bodyless 400 into
    // { message: '' }, which no classifier can read, and pinning answered 500 before the migration / after rollback.
    state.columnMissing = true;
    state.missingError = { code: '42703', message: 'column mindy_chat_sessions.pinned_at does not exist' };
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(409);
    expect(body.error).toBe('pinning_unavailable');
    expect(state.queries.find((q) => q.counted)?.head).toBe(false);
    expect(state.updates).toEqual([]);
  });

  it('PGRST204 naming pinned_at on UNPIN (no count query) is also 409 pinning_unavailable', async () => {
    state.columnMissing = true;
    state.missingError = { code: 'PGRST204', message: "Could not find the 'pinned_at' column of 'mindy_chat_sessions' in the schema cache" };
    const { status, body } = await patch({ email: ME, sessionId: S2, pinned: false });
    expect(status).toBe(409);
    expect(body.error).toBe('pinning_unavailable');
    expect(state.queries.some((q) => q.head || q.counted)).toBe(false);
  });

  it('a missing column that is NOT pinned_at stays a 500, never "pinning unavailable"', async () => {
    state.columnMissing = true;
    state.missingError = { code: '42703', message: 'column mindy_chat_sessions.some_other_col does not exist' };
    const { status, body } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(500);
    expect(body.error).not.toBe('pinning_unavailable');
  });

  it('401 when the identity is not verified for the claimed email, with zero DB calls', async () => {
    state.authOk = false;
    const { status } = await patch({ email: ME, sessionId: S1, pinned: true });
    expect(status).toBe(401);
    expect(state.queries).toEqual([]);
    expect(state.updates).toEqual([]);
  });
});

describe('chat-sessions PATCH: late-write compare-and-set (#3025 P1-1)', () => {
  const T0 = Date.parse('2026-12-11T10:00:00.000Z');
  const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
  const row = (id: string) => state.rows.find((r) => r.id === id)!;
  const hold = () => {
    let release!: () => void;
    state.heldUpdates.push(new Promise<void>((r) => { release = r; }));
    return release;
  };

  // Not vi.waitFor: with fake timers it ADVANCES the faked clock while it polls, which would move the receive time.
  const statementHeld = async () => {
    for (let i = 0; i < 400 && state.heldCount < 1; i++) await new Promise((r) => setTimeout(r, 5));
    expect(state.heldCount).toBe(1);
  };

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('a late original PIN (gateway timeout, retry, unpin, original commits last) does not re-pin', async () => {
    vi.setSystemTime(T0);
    const releaseOriginal = hold();
    const original = patch({ email: ME, sessionId: S1, pinned: true }); // its statement is still queued in Postgres
    await statementHeld();

    vi.setSystemTime(T0 + 10_000); // the panel's retry
    expect((await patch({ email: ME, sessionId: S1, pinned: true })).status).toBe(200);
    expect(row(S1).pinned_at).toBe(at(10));

    vi.setSystemTime(T0 + 20_000); // then the user unpins
    expect((await patch({ email: ME, sessionId: S1, pinned: false })).status).toBe(200);
    expect(row(S1).pinned_at).toBeNull();

    releaseOriginal(); // the original statement finally runs, last
    const late = await original;
    expect(row(S1).pinned_at).toBeNull();
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('pin_conflict');
    expect(late.body.session.pinned_at).toBeNull();
    // The write that was refused never reached the row.
    expect(state.updates.map((u) => u.values.pinned_at)).toEqual([at(10), null]);
  });

  it('a late original UNPIN does not undo a newer pin either', async () => {
    row(S2).pinned_at = at(-100);
    vi.setSystemTime(T0);
    const release = hold();
    const original = patch({ email: ME, sessionId: S2, pinned: false });
    await statementHeld();
    vi.setSystemTime(T0 + 5_000);
    expect((await patch({ email: ME, sessionId: S2, pinned: false })).status).toBe(200);
    vi.setSystemTime(T0 + 9_000);
    expect((await patch({ email: ME, sessionId: S2, pinned: true })).status).toBe(200);
    release();
    const late = await original;
    expect(row(S2).pinned_at).toBe(at(9));
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('pin_conflict');
  });

  it('a stale request whose outcome is already the current state succeeds (a retry that lost to its own original)', async () => {
    vi.setSystemTime(T0);
    const release = hold();
    const original = patch({ email: ME, sessionId: S1, pinned: true });
    await statementHeld();
    vi.setSystemTime(T0 + 3_000);
    expect((await patch({ email: ME, sessionId: S1, pinned: true })).status).toBe(200);
    release();
    const late = await original;
    expect(late.status).toBe(200);
    expect(late.body.session.pinned_at).toBe(at(3));
    expect(row(S1).pinned_at).toBe(at(3));
  });

  it('sequential changes in time order all apply (the guard never blocks an in-order write)', async () => {
    for (const [sec, pinned] of [[0, true], [1, false], [2, true], [3, false]] as const) {
      vi.setSystemTime(T0 + sec * 1000);
      expect((await patch({ email: ME, sessionId: S1, pinned })).status).toBe(200);
      expect(Boolean(row(S1).pinned_at)).toBe(pinned);
    }
    expect(row(S1).pin_changed_at).toBe(at(3));
  });

  it('the first change to a conversation that has no pin_changed_at yet applies', async () => {
    vi.setSystemTime(T0);
    expect(row(S2).pin_changed_at).toBeUndefined(); // an existing pin from before the migration
    expect((await patch({ email: ME, sessionId: S2, pinned: false })).status).toBe(200);
    expect(row(S2).pinned_at).toBeNull();
  });

  it('stamps pinned_at and pin_changed_at with the time the request was RECEIVED, before any await', async () => {
    vi.setSystemTime(T0);
    const release = hold();
    const p = patch({ email: ME, sessionId: S1, pinned: true });
    await statementHeld();
    vi.setSystemTime(T0 + 60_000); // the statement runs a minute later
    release();
    expect((await p).status).toBe(200);
    expect(row(S1).pinned_at).toBe(at(0));
    expect(row(S1).pin_changed_at).toBe(at(0));
  });

  it('still 404s a conversation that is not the caller’s (never a pin_conflict, never a write)', async () => {
    vi.setSystemTime(T0);
    const { status, body } = await patch({ email: ME, sessionId: THEIRS, pinned: true });
    expect(status).toBe(404);
    expect(body.error).toBe('conversation not found');
    expect(row(THEIRS).pinned_at).toBeNull();
  });

  describe('before migration 20261211 is applied (pin_changed_at absent)', () => {
    beforeEach(() => { state.casColumnMissing = true; });

    it('pin and unpin still work, with the unguarded update', async () => {
      vi.setSystemTime(T0);
      const pin = await patch({ email: ME, sessionId: S1, pinned: true });
      expect(pin.status).toBe(200);
      expect(pin.body.session.pinned_at).toBe(at(0));
      expect(state.updates).toHaveLength(1);
      expect(Object.keys(state.updates[0].values)).toEqual(['pinned_at']);

      vi.setSystemTime(T0 + 1_000);
      const unpin = await patch({ email: ME, sessionId: S1, pinned: false });
      expect(unpin.status).toBe(200);
      expect(row(S1).pinned_at).toBeNull();
    });

    it('a conversation that is not the caller’s is still a 404', async () => {
      const { status, body } = await patch({ email: ME, sessionId: THEIRS, pinned: true });
      expect(status).toBe(404);
      expect(body.error).toBe('conversation not found');
    });

    it('pin_changed_at AND pinned_at both missing is still 409 pinning_unavailable', async () => {
      state.columnMissing = true;
      state.missingError = { code: '42703', message: 'column mindy_chat_sessions.pinned_at does not exist' };
      const { status, body } = await patch({ email: ME, sessionId: S2, pinned: false });
      expect(status).toBe(409);
      expect(body.error).toBe('pinning_unavailable');
    });

    it('listing is unaffected (GET never reads pin_changed_at)', async () => {
      const { status, body } = await list();
      expect(status).toBe(200);
      expect(body.sessions).toHaveLength(3);
      expect(state.queries.every((q) => !q.selectCols.includes('pin_changed_at'))).toBe(true);
    });
  });

  it('a missing column that is NOT pin_changed_at stays a 500 (no silent unguarded fallback)', async () => {
    state.columnMissing = true;
    state.missingError = { code: '42703', message: 'column mindy_chat_sessions.some_other_col does not exist' };
    const { status, body } = await patch({ email: ME, sessionId: S2, pinned: false });
    expect(status).toBe(500);
    expect(body.error).not.toBe('pin_conflict');
    expect(state.updates).toEqual([]);
  });
});

describe('chat-sessions GET: unrelated missing column', () => {
  it('does NOT fall back to the legacy select for a missing column other than pinned_at', async () => {
    state.columnMissing = true;
    state.missingError = { code: '42703', message: 'column mindy_chat_sessions.some_other_col does not exist' };
    const { status } = await list();
    expect(status).not.toBe(200);
  });

  it('filters 0-message stub sessions in the DB query before .limit(120) while keeping NULL-count sessions', async () => {
    const stubs: Row[] = Array.from({ length: 130 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      user_email: ME,
      title: `Failed stub ${i}`,
      message_count: 0,
      updated_at: `2029-12-06T12:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
      pinned_at: null,
    }));
    const validOlder: Row = {
      id: S1, user_email: ME, title: 'Valid older chat', message_count: 2, updated_at: '2029-11-01T10:00:00Z', pinned_at: null,
    };
    const legacyNullCount: Row = {
      id: S2, user_email: ME, title: 'Legacy null-count chat', message_count: null, updated_at: '2029-10-01T10:00:00Z', pinned_at: null,
    };
    state.rows = [...stubs, validOlder, legacyNullCount];

    const primary = await list();
    expect(primary.status).toBe(200);
    expect(primary.body.sessions.map((s: { id: string }) => s.id)).toEqual([S1, S2]);
    expect(state.queries[0]?.orExpr).toBe('message_count.is.null,message_count.neq.0');

    // Legacy fallback (when pinned_at column is missing) must also filter in the query before .limit(120).
    state.queries = [];
    state.columnMissing = true;
    state.missingError = MISSING;
    const legacy = await list();
    expect(legacy.status).toBe(200);
    expect(legacy.body.sessions.map((s: { id: string }) => s.id)).toEqual([S1, S2]);
    expect(state.queries[1]?.orExpr).toBe('message_count.is.null,message_count.neq.0');
  });
});

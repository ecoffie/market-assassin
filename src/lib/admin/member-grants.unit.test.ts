/**
 * Regression: Command Center Team grants reported "GRANTED" while access_team
 * stayed false (2026-09-28, a paying $499/mo Team subscriber).
 *
 * Cause: applyMemberGrant stamped `user_profiles.tier = 'team'|'pro'`, but that
 * column is the legacy Content Reaper tier with
 *   CHECK (tier IN ('free','content-engine','full-fix'))
 * so Postgres rejected the whole update. Pro survived via its KV key; Team has
 * no KV gate, so the grant was a no-op that still returned success.
 *
 * The fake client below enforces that CHECK exactly like production.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ALLOWED_TIERS = new Set(['free', 'content-engine', 'full-fix']);

type Row = Record<string, unknown>;
const db: {
  profiles: Row[];
  grants: Row[];
  updates: Row[];
  grantPageCap: number | null;
  grantCountOverride: number | null | 'omit';
  grantFailOnOffset: number | null;
  grantNullDataOnOffset: number | null;
  profileSelectError: string | null;
  profileUpdateError: string | null;
} = {
  profiles: [],
  grants: [],
  updates: [],
  grantPageCap: null,
  grantCountOverride: null,
  grantFailOnOffset: null,
  grantNullDataOnOffset: null,
  profileSelectError: null,
  profileUpdateError: null,
};

function fakeClient() {
  const table = (name: string) => {
    const state: {
      filters: Array<[string, unknown]>;
      orders: Array<{ col: string; ascending: boolean }>;
      range?: [number, number];
      payload?: Row;
      op?: 'update';
    } = { filters: [], orders: [] };
    const matchRows = () => {
      const source = name === 'user_profiles' ? db.profiles : name === 'mi_admin_grants' ? db.grants : [];
      const filtered = source.filter((r) => state.filters.every(([k, v]) => r[k] === v));
      if (state.orders.length) {
        filtered.sort((a, b) => {
          for (const o of state.orders) {
            const cmp = String(a[o.col] ?? '').localeCompare(String(b[o.col] ?? ''));
            if (cmp !== 0) return o.ascending ? cmp : -cmp;
          }
          return 0;
        });
      }
      return filtered;
    };
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (k: string, v: unknown) => {
        state.filters.push([k, v]);
        if (state.op === 'update') return Promise.resolve(runUpdate());
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        state.orders.push({ col, ascending: opts?.ascending !== false });
        return builder;
      },
      range: (from: number, to: number) => {
        state.range = [from, to];
        return builder;
      },
      not: () => builder,
      limit: () => builder,
      maybeSingle: async () => {
        if (name === 'user_profiles' && db.profileSelectError) return { data: null, error: { message: db.profileSelectError } };
        return { data: matchRows()[0] ?? null, error: null };
      },
      update: (payload: Row) => {
        state.op = 'update';
        state.payload = payload;
        return builder;
      },
      insert: async (payload: Row) => {
        if (name === 'mi_admin_grants') db.grants.push(payload);
        return { error: null };
      },
      then: (resolve: (v: unknown) => unknown) => {
        if (name !== 'mi_admin_grants') return resolve({ data: matchRows(), count: matchRows().length, error: null });
        const from = state.range ? state.range[0] : 0;
        const requestedTo = state.range ? state.range[1] : Number.MAX_SAFE_INTEGER;
        if (db.grantFailOnOffset !== null && from >= db.grantFailOnOffset) {
          return resolve({ data: null, count: null, error: { message: 'timeout on page' } });
        }
        if (db.grantNullDataOnOffset !== null && from >= db.grantNullDataOnOffset) {
          return resolve({ data: null, count: db.grants.length, error: null });
        }
        const matched = matchRows();
        // Match real PostgREST behavior: requesting an offset >= total count on a non-empty result returns PGRST103 (416).
        if (from > 0 && from >= matched.length) {
          return resolve({ data: null, count: null, error: { code: 'PGRST103', message: 'Requested range not satisfiable' } });
        }
        const cap = db.grantPageCap ?? (requestedTo - from + 1);
        const take = Math.min(requestedTo - from + 1, cap);
        const slice = matched.slice(from, from + take);
        const count = db.grantCountOverride === 'omit' ? null : db.grantCountOverride !== null ? db.grantCountOverride : matched.length;
        return resolve({ data: slice, count, error: null });
      },
    };
    function runUpdate() {
      if (name !== 'user_profiles') return { error: null };
      const payload = state.payload as Row;
      db.updates.push(payload);
      if (db.profileUpdateError) return { error: { message: db.profileUpdateError } };
      if ('tier' in payload && !ALLOWED_TIERS.has(String(payload.tier))) {
        return {
          error: { message: 'new row for relation "user_profiles" violates check constraint "user_profiles_tier_check"' },
        };
      }
      for (const r of matchRows()) Object.assign(r, payload);
      return { error: null };
    }
    return builder;
  };
  return {
    from: table,
    rpc: async () => ({ error: null }),
    auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
  };
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => fakeClient() }));
// The REAL revokeBriefingsAccess runs against a fake KV, so a KV delete failure reaches applyMemberGrant.
const kv = vi.hoisted(() => ({ del: vi.fn(async () => 1), get: vi.fn(async () => null), set: vi.fn(async () => 'OK') }));
vi.mock('@vercel/kv', () => ({ kv }));
vi.mock('@/lib/briefings/access', async (load) => ({
  ...(await load<typeof import('@/lib/briefings/access')>()),
  grantBriefingsAccess: vi.fn(async () => undefined),
}));
vi.mock('@/lib/app/workspace', () => ({ provisionTeamWorkspace: vi.fn(async () => undefined) }));

const EMAIL = 'team-buyer@example.com';

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  db.profiles = [{ email: EMAIL, user_id: 'u1', tier: 'free', access_briefings: true, access_team: false }];
  db.grants = [];
  db.updates = [];
  db.grantPageCap = null;
  db.grantCountOverride = null;
  db.grantFailOnOffset = null;
  db.grantNullDataOnOffset = null;
  db.profileSelectError = null;
  db.profileUpdateError = null;
  kv.del.mockClear();
});

describe('applyMemberGrant — Team', () => {
  it('actually sets access_team (never writes the legacy tier column)', async () => {
    const { applyMemberGrant } = await import('./member-grants');
    const r = await applyMemberGrant({
      targetEmail: EMAIL, actorEmail: 'staff@govcongiants.com', tier: 'team', action: 'grant', sendWelcome: false,
    });
    expect(r.success).toBe(true);
    expect(r.status.accessTeam).toBe(true);
    expect(db.profiles[0].access_team).toBe(true);
    expect(db.profiles[0].tier).toBe('free'); // untouched
    for (const u of db.updates) expect(u).not.toHaveProperty('tier');
  });

  it('reports failure (not GRANTED) when access_team does not land', async () => {
    // A user with no profile row and no auth account: Team cannot be stored.
    db.profiles = [];
    const { applyMemberGrant } = await import('./member-grants');
    const r = await applyMemberGrant({
      targetEmail: 'not-signed-up@example.com', actorEmail: 'staff@govcongiants.com', tier: 'team', action: 'grant',
      sendWelcome: false,
    });
    expect(r.success).toBe(false);
    expect(r.message).toMatch(/NOT granted/);
    expect(db.grants.at(-1)?.note).toMatch(/^\[NOT APPLIED:/);
  });
});

describe('applyMemberGrant — Pro', () => {
  it('writes access_briefings without touching the legacy tier column', async () => {
    db.profiles = [{ email: EMAIL, user_id: 'u1', tier: 'content-engine', access_briefings: false, access_team: false }];
    const { applyMemberGrant } = await import('./member-grants');
    const r = await applyMemberGrant({
      targetEmail: EMAIL, actorEmail: 'staff@govcongiants.com', tier: 'pro', action: 'grant', sendWelcome: false,
    });
    expect(r.success).toBe(true);
    expect(r.warning).toBeUndefined();
    expect(db.profiles[0].access_briefings).toBe(true);
    expect(db.profiles[0].tier).toBe('content-engine');
  });
});

// Codex on #2084: the ambassador term job and the admin Remove button trusted a revoke whose KV
// delete had failed, so expired Pro stayed live and the term was marked ended with no retry.
describe('applyMemberGrant — Pro revoke', () => {
  it('reports failure when deleting the Pro entitlement from KV fails', async () => {
    kv.del.mockRejectedValueOnce(new Error('KV unavailable'));
    const { applyMemberGrant } = await import('./member-grants');
    const r = await applyMemberGrant({
      targetEmail: EMAIL, actorEmail: 'staff@govcongiants.com', tier: 'pro', action: 'revoke', sendWelcome: false,
    });
    expect(r).toMatchObject({ success: false, error: 'KV unavailable' });
    expect(r.message).toMatch(/Failed to revoke access/);
  });

  it('succeeds when the KV delete succeeds', async () => {
    const { applyMemberGrant } = await import('./member-grants');
    const r = await applyMemberGrant({
      targetEmail: EMAIL, actorEmail: 'staff@govcongiants.com', tier: 'pro', action: 'revoke', sendWelcome: false,
    });
    expect(r.success).toBe(true);
    expect(kv.del).toHaveBeenCalledWith(`briefings:${EMAIL}`);
  });
});

// Reviewer B (Gemini) on #3080: the Stripe Pro Member revoke acked 200 and left Pro live when the profile read or write
// failed, because applyMemberGrant treated the profile flag as best-effort for a revoke too. These run the REAL function.
describe('applyMemberGrant — a revoke is fail-closed on the profile store', () => {
  const revoke = async (tier: 'pro' | 'team' = 'pro') => {
    const { applyMemberGrant } = await import('./member-grants');
    return applyMemberGrant({ targetEmail: EMAIL, actorEmail: 'staff@govcongiants.com', tier, action: 'revoke', sendWelcome: false });
  };

  it('a failed user_profiles UPDATE fails the revoke, writes no revoke audit row, and still clears KV (idempotent retry)', async () => {
    db.profileUpdateError = 'db down';
    const r = await revoke();
    expect(r.success).toBe(false);
    expect(r.error).toBe('db down');
    expect(r.message).toMatch(/Failed to revoke access/);
    expect(db.grants).toEqual([]);
    expect(kv.del).toHaveBeenCalledWith(`briefings:${EMAIL}`);
    expect(db.profiles[0].access_briefings).toBe(true); // the flag really is still on
  });

  it('a failed user_profiles SELECT is UNKNOWN, not "nothing to revoke": the revoke fails and writes no audit row', async () => {
    db.profileSelectError = 'timeout';
    const r = await revoke();
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/profile lookup failed: timeout/);
    expect(db.grants).toEqual([]);
    expect(db.updates).toEqual([]);
  });

  it('a Team revoke fails the same way (the profile row is its only gate)', async () => {
    db.profiles = [{ email: EMAIL, user_id: 'u1', tier: 'free', access_briefings: true, access_team: true }];
    db.profileUpdateError = 'db down';
    const r = await revoke('team');
    expect(r.success).toBe(false);
    expect(db.grants).toEqual([]);
    expect(db.profiles[0].access_team).toBe(true);
  });

  it('redelivery after the store recovers revokes and writes the audit row exactly once', async () => {
    db.profileUpdateError = 'db down';
    expect((await revoke()).success).toBe(false);
    db.profileUpdateError = null;
    const r = await revoke();
    expect(r.success).toBe(true);
    expect(db.profiles[0].access_briefings).toBe(false);
    expect(db.grants).toHaveLength(1);
    expect(db.grants[0]).toMatchObject({ action: 'revoke', tier: 'pro' });
  });

  it('a GRANT keeps the existing behavior: a profile write failure is a warning because KV is the primary gate', async () => {
    db.profiles = [{ email: EMAIL, user_id: 'u1', tier: 'free', access_briefings: false, access_team: false }];
    db.profileUpdateError = 'db down';
    const { applyMemberGrant } = await import('./member-grants');
    const r = await applyMemberGrant({ targetEmail: EMAIL, actorEmail: 'staff@govcongiants.com', tier: 'pro', action: 'grant', sendWelcome: false });
    expect(r.success).toBe(true);
    expect(r.warning).toMatch(/profile flags not written/);
  });

  it('a revoke for an email with no profile row at all still succeeds (nothing to revoke, KV cleared)', async () => {
    db.profiles = [];
    const r = await revoke();
    expect(r.success).toBe(true);
    expect(kv.del).toHaveBeenCalledWith(`briefings:${EMAIL}`);
  });
});

describe('liveNonAmbassadorGrantsFromLog (term job revokes only its own grant, Release Bay on #2084)', () => {
  const g = (action: 'grant' | 'revoke', created_at: string, note: string | null = null, tier: 'pro' | 'team' = 'pro') =>
    ({ action, tier, created_at, note, grant_source: null, actor_email: 'staff@example.com' });

  it('only the ambassador grant → nothing else live', async () => {
    const { liveNonAmbassadorGrantsFromLog, AMBASSADOR_GRANT_NOTE } = await import('./member-grants');
    expect(liveNonAmbassadorGrantsFromLog([g('grant', '2026-01-01', AMBASSADOR_GRANT_NOTE)])).toEqual([]);
  });

  it('a staff grant after the ambassador grant stays live', async () => {
    const { liveNonAmbassadorGrantsFromLog, AMBASSADOR_GRANT_NOTE } = await import('./member-grants');
    const live = liveNonAmbassadorGrantsFromLog([g('grant', '2026-03-01', 'Staff comp'), g('grant', '2026-01-01', AMBASSADOR_GRANT_NOTE)]);
    expect(live.map((e) => e.note)).toEqual(['Staff comp']);
  });

  it('a manual grant before the ambassador grant (no revoke between) stays live', async () => {
    const { liveNonAmbassadorGrantsFromLog, AMBASSADOR_GRANT_NOTE } = await import('./member-grants');
    expect(liveNonAmbassadorGrantsFromLog([g('grant', '2025-06-01', 'Bootcamp'), g('grant', '2026-01-01', AMBASSADOR_GRANT_NOTE)])).toHaveLength(1);
  });

  it('a Pro revoke clears every earlier grant', async () => {
    const { liveNonAmbassadorGrantsFromLog, AMBASSADOR_GRANT_NOTE } = await import('./member-grants');
    expect(liveNonAmbassadorGrantsFromLog([
      g('grant', '2025-06-01', 'Team seat', 'team'),
      g('grant', '2025-07-01', 'Staff comp'),
      g('revoke', '2025-09-01'),
      g('grant', '2026-01-01', AMBASSADOR_GRANT_NOTE),
    ])).toEqual([]);
  });

  // Codex on the #2084 fix: a Team revoke drops access_team only; Pro (access_briefings) stays on.
  it('a Team revoke clears nothing: the staff Pro grant before it stays live', async () => {
    const { liveNonAmbassadorGrantsFromLog, AMBASSADOR_GRANT_NOTE } = await import('./member-grants');
    const live = liveNonAmbassadorGrantsFromLog([
      g('grant', '2025-06-01', 'Staff comp'),
      g('revoke', '2025-09-01', null, 'team'),
      g('grant', '2026-01-01', AMBASSADOR_GRANT_NOTE),
    ]);
    expect(live.map((e) => e.note)).toEqual(['Staff comp']);
  });
});

// Reviewer B on #2084 (required item 1): full grant history pagination + fail-closed on incomplete/unreadable history.
describe('liveNonAmbassadorGrants (paginated DB history, Reviewer B on #2084)', () => {
  const row = (id: string, action: 'grant' | 'revoke', created_at: string, note: string | null = null, tier: 'pro' | 'team' = 'pro') => ({
    id,
    target_email: EMAIL,
    action,
    tier,
    created_at,
    note,
    grant_source: 'comp',
    actor_email: 'staff@example.com',
  });

  it('pages past a PostgREST cap and finds a live staff grant beyond the first page', async () => {
    const { liveNonAmbassadorGrants, AMBASSADOR_GRANT_NOTE } = await import('./member-grants');
    // Server caps every response to 2 rows; the live staff grant sits on page 3 (row 5).
    db.grantPageCap = 2;
    db.grants = [
      row('g-1', 'grant', '2025-01-01T00:00:00Z', 'Old comp'),
      row('g-2', 'revoke', '2025-02-01T00:00:00Z', null),
      row('g-3', 'grant', '2025-03-01T00:00:00Z', AMBASSADOR_GRANT_NOTE),
      row('g-4', 'grant', '2025-04-01T00:00:00Z', AMBASSADOR_GRANT_NOTE),
      row('g-5', 'grant', '2025-05-01T00:00:00Z', 'Newer staff grant'),
    ];
    const live = await liveNonAmbassadorGrants(EMAIL);
    expect(live.map((r) => r.note)).toEqual(['Newer staff grant']);
  });

  it('tie-breaks equal created_at deterministically by row id', async () => {
    const { liveNonAmbassadorGrants } = await import('./member-grants');
    db.grantPageCap = 1;
    db.grants = [
      row('0002', 'grant', '2025-05-01T00:00:00Z', 'Staff grant after same-ms revoke'),
      row('0001', 'revoke', '2025-05-01T00:00:00Z', null),
    ];
    const live = await liveNonAmbassadorGrants(EMAIL);
    expect(live.map((r) => r.note)).toEqual(['Staff grant after same-ms revoke']);
  });

  it('treats page-cap overflow as unknown (throws), never as "no grant"', async () => {
    const { liveNonAmbassadorGrants, AMBASSADOR_GRANT_NOTE } = await import('./member-grants');
    db.grantPageCap = 2;
    db.grants = [
      row('g-1', 'grant', '2025-01-01T00:00:00Z', AMBASSADOR_GRANT_NOTE),
      row('g-2', 'grant', '2025-02-01T00:00:00Z', AMBASSADOR_GRANT_NOTE),
      row('g-3', 'grant', '2025-03-01T00:00:00Z', AMBASSADOR_GRANT_NOTE),
      row('g-4', 'grant', '2025-04-01T00:00:00Z', AMBASSADOR_GRANT_NOTE),
      row('g-5', 'grant', '2025-05-01T00:00:00Z', 'Staff grant past cap'),
    ];
    await expect(liveNonAmbassadorGrants(EMAIL, { maxPages: 2 })).rejects.toThrow(/incomplete/i);
  });

  it('treats missing exact count, truncated count, or later-page error as unknown (throws)', async () => {
    const { liveNonAmbassadorGrants, AMBASSADOR_GRANT_NOTE } = await import('./member-grants');
    db.grants = [
      row('g-1', 'grant', '2025-01-01T00:00:00Z', AMBASSADOR_GRANT_NOTE),
      row('g-2', 'grant', '2025-02-01T00:00:00Z', AMBASSADOR_GRANT_NOTE),
      row('g-3', 'grant', '2025-03-01T00:00:00Z', 'Staff grant'),
    ];
    db.grantCountOverride = 'omit';
    await expect(liveNonAmbassadorGrants(EMAIL)).rejects.toThrow(/unknown count/i);

    db.grantCountOverride = 10; // DB says 10 rows exist, but only 3 were returned
    await expect(liveNonAmbassadorGrants(EMAIL)).rejects.toThrow(/incomplete|Requested range not satisfiable/i);

    db.grantCountOverride = null;
    db.grantPageCap = 2;
    db.grantFailOnOffset = 2;
    await expect(liveNonAmbassadorGrants(EMAIL)).rejects.toThrow(/grant log read failed/i);

    db.grantFailOnOffset = null;
    db.grantNullDataOnOffset = 2;
    await expect(liveNonAmbassadorGrants(EMAIL)).rejects.toThrow(/unreadable data/i);
  });
});

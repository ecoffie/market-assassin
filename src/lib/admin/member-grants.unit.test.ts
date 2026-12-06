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
const db: { profiles: Row[]; grants: Row[]; updates: Row[] } = { profiles: [], grants: [], updates: [] };

function fakeClient() {
  const table = (name: string) => {
    const state: { filters: Array<[string, unknown]>; payload?: Row; op?: 'update' } = { filters: [] };
    const matchRows = () =>
      name === 'user_profiles'
        ? db.profiles.filter((r) => state.filters.every(([k, v]) => r[k] === v))
        : [];
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (k: string, v: unknown) => {
        state.filters.push([k, v]);
        if (state.op === 'update') return Promise.resolve(runUpdate());
        return builder;
      },
      not: () => builder,
      limit: () => builder,
      maybeSingle: async () => ({ data: matchRows()[0] ?? null, error: null }),
      update: (payload: Row) => {
        state.op = 'update';
        state.payload = payload;
        return builder;
      },
      insert: async (payload: Row) => {
        if (name === 'mi_admin_grants') db.grants.push(payload);
        return { error: null };
      },
    };
    function runUpdate() {
      if (name !== 'user_profiles') return { error: null };
      const payload = state.payload as Row;
      db.updates.push(payload);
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

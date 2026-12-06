/**
 * Follow-ups to the workspace-sharing fix (Release Bay / Reviewer A, 2026-12-06), one case per item.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, writes: [] as string[], failNeq: false, failMemberLookup: false, failUpdate: false, onDelete: null as null | ((table: string) => void) }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async () => ({ error: null }),
    from: (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      let lim: number | null = null;
      let pending: { kind: 'update' | 'upsert' | 'delete' | 'insert'; payload: Row } | null = null;
      const rows = () => (db.tables[table] ||= []);
      const result = () => { let out = rows().filter((r) => filters.every((f) => f(r))); if (lim != null) out = out.slice(0, lim); return out; };
      const apply = () => {
        if (!pending) return result();
        db.writes.push(`${pending.kind}:${table}`);
        if (pending.kind === 'update') { if (db.failUpdate) { b.__fail = true; return []; } const hit = result(); hit.forEach((r) => Object.assign(r, pending!.payload)); return hit; }
        // onDelete simulates a concurrent write landing between the convergence check and the removal (#3105 item 2).
        if (pending.kind === 'delete') { db.onDelete?.(table); const hit = result(); db.tables[table] = rows().filter((r) => !hit.includes(r)); return hit; }
        if (pending.kind === 'insert') { const list = (Array.isArray(pending.payload) ? pending.payload : [pending.payload]) as Row[]; rows().push(...list.map((r) => ({ ...r }))); return list; }
        const p = pending.payload; const ex = rows().find((r) => r.workspace_id === p.workspace_id && r.user_email === p.user_email);
        if (ex) { Object.assign(ex, p); return [ex]; }
        const n = { id: `id-${rows().length + 1}`, created_at: new Date().toISOString(), ...p }; rows().push(n); return [n];
      };
      const b: Record<string, unknown> = {
        select: () => b, order: () => b,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
        neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); if (db.failNeq && table === 'mi_beta_team_members') b.__fail = true; return b; },
        in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
        limit: (n: number) => { lim = n; return b; },
        update: (payload: Row) => { pending = { kind: 'update', payload }; return b; },
        upsert: (payload: Row) => { pending = { kind: 'upsert', payload }; return b; },
        delete: () => { pending = { kind: 'delete', payload: {} }; return b; },
        insert: (payload: Row) => { pending = { kind: 'insert', payload }; return b; },
        range: () => b,
        maybeSingle: async () => (db.failMemberLookup && table === 'mi_beta_team_members' ? { data: null, error: { message: 'boom' } } : { data: apply()[0] ?? null, error: null }),
        single: async () => ({ data: apply()[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => res(b.__fail || (db.failUpdate && pending?.kind === 'update') ? { data: null, error: { message: 'boom' } } : { data: apply(), error: null }),
      };
      return b;
    },
  }),
}));

import { canCallerTouchRow, convergeBuyerTeams, ensureWorkspaceMember, getAppSupabase, isClientWorkspace, provisionTeamWorkspace, WorkspaceAccessUnknownError } from './workspace';
import { withAccessCheck } from './workspace-access-response';
import { loadOwnedPursuit } from '@/lib/outcomes/store';

const member = (workspace_id: string, user_email: string, o: Row = {}) => ({ id: `${workspace_id}:${user_email}`, workspace_id, user_email, role: 'member', status: 'active', invited_by: null, created_at: '2015-01-01T00:00:00Z', ...o });
const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, 'utf8');

beforeEach(() => { db.tables = { mi_beta_team_members: [], user_profiles: [], org_clients: [], org_members: [], user_pipeline: [], user_teaming_partners: [], user_target_list: [], mi_beta_contacts: [], mi_beta_contact_opportunity_links: [], mi_beta_user_settings: [], mi_beta_market_focuses: [], mi_beta_workspace_settings: [], pipeline_saved_views: [], mi_beta_comments: [], mi_beta_activity: [], mi_beta_pursuit_activity: [] }; db.writes = []; db.failNeq = false; db.failMemberLookup = false; db.failUpdate = false; db.onDelete = null; });

const pursuitDb = (row: Row) => ({ from: () => { const b: Record<string, unknown> = { select: () => b, eq: () => b, or: () => b, maybeSingle: async () => ({ data: row, error: null }) }; return b; } }) as never;

describe('workspace follow-ups', () => {
  it('(1) the outcomes loader honours an authorized coach\'s client context; unknown membership throws (503), never "not found"', async () => {
    const row = { id: 'p1', user_email: 'client@biz.example', workspace_id: 'client-ws', notice_id: null, family_id: null, stage: 'tracking' };
    expect(await loadOwnedPursuit(pursuitDb(row), 'p1', 'coach@coaching.example', 'client-ws', async () => false, { asClient: true })).toMatchObject({ id: 'p1' });
    expect(await loadOwnedPursuit(pursuitDb(row), 'p1', 'coach@coaching.example', 'client-ws', async () => false)).toBeNull();
    db.failMemberLookup = true;
    await expect(loadOwnedPursuit(pursuitDb(row), 'p1', 'mate@acme.example', 'client-ws')).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
    expect(read('src/app/api/app/pursuit-outcome/route.ts')).toMatch(/loadOwnedPursuit\(db, pursuitId, email, workspaceId \?\? null, undefined, \{ asClient \}\)/);
  });
  it('(2) unknown membership answers 503 "couldn\'t check access" on every workspace route; write guards raise it', async () => {
    const h = withAccessCheck(async () => { throw new WorkspaceAccessUnknownError(); });
    const res = await h();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'access_check_unavailable' });
    for (const p of ['src/app/api/pipeline/route.ts', 'src/app/api/app/comments/route.ts', 'src/app/api/app/workspace/route.ts', 'src/app/api/app/pipeline-views/route.ts', 'src/app/api/app/relationships/route.ts', 'src/app/api/app/market-focus/route.ts', 'src/app/api/teaming/route.ts']) {
      expect(read(p), p).toMatch(/const getChecked = withAccessCheck\(getHandler\);\nexport async function GET\(request: NextRequest\) \{\n  return getChecked\(request\);/);
    }
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }));
    db.tables.mi_beta_market_focuses = [{ id: 'f1', user_email: 'boss@acme.example', workspace_id: 'acme.example' }];
    db.failMemberLookup = true;
    await expect(canCallerTouchRow('mi_beta_market_focuses', 'f1', 'mate@acme.example', 'acme.example')).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
  });
  it('(3) a private saved view is deletable only by its creator', () => {
    expect(read('src/app/api/app/pipeline-views/route.ts')).toMatch(/viewRow\.is_shared === false && normalizeEmail\(String\(viewRow\.created_by \|\| ''\)\) !== normalizeEmail\(email\)/);
  });
  it('(4) contact links show only for contacts the caller may see', () => {
    expect(read('src/app/api/app/relationships/route.ts')).toMatch(/if \(!p \|\| !visibleContactIds\.has\(String\(l\.contact_id \|\| ''\)\)\) continue;/);
  });
  it('(5) Coach Mode: a focus saved in ANOTHER client workspace is neither listed nor writable from here', async () => {
    db.tables.org_clients.push({ org_id: 'o1', workspace_id: 'client-a', status: 'active' });
    expect(await isClientWorkspace('client-a')).toBe(true);
    expect(await isClientWorkspace('me@solo.example')).toBe(false);
    const mf = read('src/app/api/app/market-focus/route.ts');
    expect(mf).toMatch(/if \(ws === context\.workspaceId\) \{ ownRows\.push\(r\); continue; \}/);
    expect(mf).toMatch(/clientCache\.set\(ws, await isClientWorkspace\(ws\)\)/);
    expect(mf).toMatch(/if \(!row \|\| otherClient \|\|/);
  });
  it('(6) the dry run makes every table total unknown when any membership is unknown; (8) shared focuses are filtered before the limit', () => {
    expect(read('scripts/workspace-autojoin-dryrun.ts')).toMatch(/if \(u === 'unknown'\) \{ unknownMembers\+\+; for \(const t of TABLES\) failed\[t\] = \(failed\[t\] \|\| 0\) \+ 1; continue; \}/);
    expect(read('src/app/api/app/market-focus/route.ts')).toMatch(/for \(let page = 0; page < 10 && sharedVisible\.length < 25; page\+\+\)/);
  });
  it('(7) re-provisioning reuses a legacy email-keyed team the owner invited people into (no split)', async () => {
    db.tables.mi_beta_team_members.push(member('owner@solo.example', 'owner@solo.example', { role: 'owner' }), member('owner@solo.example', 'mate@else.example', { invited_by: 'owner@solo.example' }));
    const r = await provisionTeamWorkspace('owner@solo.example');
    expect(r).toEqual({ workspaceId: 'owner@solo.example', created: false });
  });
  it('(7) two concurrent upgrades for one buyer converge on ONE team', async () => {
    const [a, b] = await Promise.all([provisionTeamWorkspace('buyer@corp.example'), provisionTeamWorkspace('buyer@corp.example')]);
    expect(a.workspaceId).toBe(b.workspaceId);
    expect(db.tables.mi_beta_team_members.filter((m) => m.user_email === 'buyer@corp.example' && String(m.workspace_id).startsWith('team-'))).toHaveLength(1);
  });
});

describe('follow-ups round 2 (Codex pre-check + Reviewers A/B)', () => {
  it('F1: a failed membership lookup raises from ensureWorkspaceMember (no write, no personal fallback)', async () => {
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'mate@acme.example', { invited_by: 'boss@acme.example' }));
    db.failMemberLookup = true; // the per-workspace member lookups fail
    db.failNeq = true;          // and so do the peer lookups (an unknown candidate)
    await expect(ensureWorkspaceMember('boss@acme.example')).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
    expect(db.writes).toEqual([]);
  });
  it('a failed legacy-team lookup during provisioning is unknown (never a new, split workspace)', async () => {
    db.tables.mi_beta_team_members.push(member('owner@solo.example', 'owner@solo.example', { role: 'owner' }));
    db.failNeq = true;
    await expect(provisionTeamWorkspace('owner@solo.example')).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
  });
  it('winner rule: the earliest ACTIVE team wins; an inactive older row never wins; a race duplicate WITH records of its own is left alone', async () => {
    db.tables.mi_beta_team_members.push(
      member('team-oldinactive', 'buyer@corp.example', { role: 'owner', status: 'removed', created_at: '2014-01-01T00:00:00Z' }),
      member('team-aaa111', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:00:00Z' }),
      member('team-bbb222', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:03:00Z' }), // 3 min later: a race
    );
    db.tables.user_pipeline.push({ id: 'p1', user_email: 'buyer@corp.example', workspace_id: 'team-bbb222' });
    const winner = await convergeBuyerTeams('buyer@corp.example', getAppSupabase());
    expect(winner).toBe('team-aaa111');
    // the newer team already holds a record: an intentionally used workspace, never folded in or emptied
    expect(db.tables.user_pipeline[0].workspace_id).toBe('team-bbb222');
    expect(db.tables.mi_beta_team_members.some((m) => m.workspace_id === 'team-bbb222')).toBe(true);
    expect(db.tables.mi_beta_team_members.some((m) => m.workspace_id === 'team-oldinactive')).toBe(true); // untouched
  });
  it('a losing team someone else already joined is never removed (only the buyer\'s rows move)', async () => {
    db.tables.mi_beta_team_members.push(
      member('team-aaa111', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:00:00Z' }),
      member('team-bbb222', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:03:00Z' }), // 3 min later: a race
      member('team-bbb222', 'mate@corp.example', { invited_by: 'buyer@corp.example' }),
    );
    await convergeBuyerTeams('buyer@corp.example', getAppSupabase());
    expect(db.tables.mi_beta_team_members.filter((m) => m.workspace_id === 'team-bbb222')).toHaveLength(2);
  });
  it('F4: remove-pursuit raises on an unknown membership (503), never "not found"', async () => {
    const { removeOwnedPursuit } = await import('@/lib/pipeline/remove-pursuit');
    const row = { id: 'p1', title: 't', stage: 'tracking', user_email: 'boss@acme.example' };
    const fakeDb = { from: () => { const b: Record<string, unknown> = { select: () => b, eq: () => b, or: () => b, limit: async () => ({ data: [row], error: null }) }; return b; } } as never;
    db.failMemberLookup = true;
    await expect(removeOwnedPursuit(fakeDb, { workspaceId: 'acme.example', email: 'mate@acme.example' }, { id: 'p1' })).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
  });
  it('coach\'s own focuses are filtered before the limit; contact lookups are chunked (source checks)', () => {
    const mf = read('src/app/api/app/market-focus/route.ts');
    expect(mf).toMatch(/for \(let page = 0; page < 10 && ownRows\.length < 25; page\+\+\)/);
    expect(read('src/app/api/app/relationships/route.ts')).toMatch(/for \(let i = 0; i < contactIds\.length; i \+= 200\)/);
  });
});

describe('convergence touches only fresh duplicates (Codex on 4646d9c9)', () => {
  it('two LEGITIMATE teams with different members are left alone: nothing moves, nothing is removed', async () => {
    db.tables.mi_beta_team_members.push(
      member('team-aaa111', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:00:00Z' }),
      member('team-aaa111', 'alice@corp.example', { invited_by: 'buyer@corp.example' }),
      member('team-bbb222', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:03:00Z' }), // 3 min later: a race
      member('team-bbb222', 'bob@other.example', { invited_by: 'buyer@corp.example' }),
    );
    db.tables.user_pipeline.push({ id: 'p2', user_email: 'buyer@corp.example', workspace_id: 'team-bbb222' });
    expect(await convergeBuyerTeams('buyer@corp.example', getAppSupabase())).toBeNull();
    expect(db.tables.user_pipeline[0].workspace_id).toBe('team-bbb222'); // never moved into the other team
    expect(db.tables.mi_beta_team_members).toHaveLength(4);
  });
  it('a failed settings repoint aborts BEFORE the duplicate membership is removed (unknown, nothing stranded)', async () => {
    db.tables.mi_beta_team_members.push(
      member('team-aaa111', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:00:00Z' }),
      member('team-bbb222', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:03:00Z' }), // 3 min later: a race
    );
    db.failUpdate = true;
    await expect(convergeBuyerTeams('buyer@corp.example', getAppSupabase())).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
    expect(db.tables.mi_beta_team_members.some((m) => m.workspace_id === 'team-bbb222')).toBe(true);
  });
  it('the outcome route resolves the workspace inside its try (unknown -> 503, not a framework 500)', () => {
    const src = read('src/app/api/app/pursuit-outcome/route.ts');
    expect(src).toMatch(/try \{\n\s+\/\/ Workspace resolution inside the try[^\n]*\n\s+const \{ workspaceId, asClient \} = await resolveActiveWorkspace/);
  });
});

describe('last pre-open round (Codex round 3 on 4aaa9cb9)', () => {
  const dupes = () => db.tables.mi_beta_team_members.push(
    member('team-aaa111', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:00:00Z' }),
    member('team-bbb222', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:03:00Z' }), // 3 min later: a race
  );
  it('a race duplicate holding contacts or links of its own is left alone (nothing moved, nothing removed)', async () => {
    dupes();
    db.tables.mi_beta_contacts.push({ id: 'c1', user_email: 'buyer@corp.example', workspace_id: 'team-bbb222' });
    db.tables.mi_beta_contact_opportunity_links.push({ id: 'l1', created_by: 'buyer@corp.example', workspace_id: 'team-bbb222' });
    await convergeBuyerTeams('buyer@corp.example', getAppSupabase());
    expect(db.tables.mi_beta_contacts[0].workspace_id).toBe('team-bbb222');
    expect(db.tables.mi_beta_contact_opportunity_links[0].workspace_id).toBe('team-bbb222');
    expect(db.tables.mi_beta_team_members.some((m) => m.workspace_id === 'team-bbb222')).toBe(true);
  });
  it('two owner-only teams created FAR apart are separate workspaces: never converged', async () => {
    db.tables.mi_beta_team_members.push(
      member('team-aaa111', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:00:00Z' }),
      member('team-ccc333', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:11:00Z' }), // 11 min: not a race
    );
    await convergeBuyerTeams('buyer@corp.example', getAppSupabase());
    expect(db.tables.mi_beta_team_members.some((m) => m.workspace_id === 'team-ccc333')).toBe(true);
  });
  it('an empty race duplicate (created within minutes, no records) IS folded in', async () => {
    dupes();
    expect(await convergeBuyerTeams('buyer@corp.example', getAppSupabase())).toBe('team-aaa111');
    expect(db.tables.mi_beta_team_members.some((m) => m.workspace_id === 'team-bbb222')).toBe(false);
  });
  it('a convergence that failed earlier is retried by the next provisioning call (existing-team path)', async () => {
    dupes();
    const r = await provisionTeamWorkspace('buyer@corp.example');
    expect(r).toEqual({ workspaceId: 'team-aaa111', created: false });
    expect(db.tables.mi_beta_team_members.some((m) => m.workspace_id === 'team-bbb222')).toBe(false);
  });
  it('an unknown result while looking for an existing team raises (never a fresh, split team)', async () => {
    db.tables.mi_beta_team_members.push(member('corp.example', 'buyer@corp.example', { role: 'owner' }), member('corp.example', 'auto@corp.example'));
    db.failNeq = true; // peer lookups fail -> the domain membership's status is unknown
    await expect(provisionTeamWorkspace('buyer@corp.example')).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
    expect(db.tables.mi_beta_team_members.some((m) => String(m.workspace_id).startsWith('team-'))).toBe(false);
  });
  it('market focuses say "partial" when the bounded scan stops early (never silent)', () => {
    const mf = read('src/app/api/app/market-focus/route.ts');
    expect(mf).toMatch(/if \(page === 9 && ownRows\.length < 25\) partial = true;/);
    expect(mf).toMatch(/\.\.\.\(partial \? \{ partial: true, partial_reason:/);
  });
});

describe('pre-open notes (Reviewers A/B on 2cb74641)', () => {
  it('G2: convergence repoints the buyer\'s active-workspace setting off the duplicate (never dangling)', async () => {
    db.tables.mi_beta_team_members.push(
      member('team-aaa111', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:00:00Z' }),
      member('team-bbb222', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:03:00Z' }), // 3 min later: a race
    );
    db.tables.mi_beta_user_settings.push({ id: 's1', user_email: 'buyer@corp.example', workspace_id: 'team-bbb222' });
    await convergeBuyerTeams('buyer@corp.example', getAppSupabase());
    expect(db.tables.mi_beta_user_settings[0].workspace_id).toBe('team-aaa111');
  });
  it('N1: the team upgrade route answers 503 on an unknown membership, not 500', () => {
    const src = read('src/app/api/app/team/upgrade/route.ts');
    expect(src).toMatch(/if \(err instanceof WorkspaceAccessUnknownError\) \{\s*\n\s*return NextResponse\.json\(\{ success: false, error: 'access_check_unavailable' \}, \{ status: 503 \}\)/);
  });
  it('G1: the market research panel shows the partial reason when the list was capped', () => {
    const src = read('src/components/app/panels/MarketResearchPanel.tsx');
    expect(src).toMatch(/setMarketFocusesPartial\(data\.partial \? String\(data\.partial_reason/);
    expect(src).toMatch(/data-testid="market-focus-partial">\{marketFocusesPartial\}/);
  });
});

describe('#3105: convergence hardening after #3101', () => {
  const race = () => db.tables.mi_beta_team_members.push(
    member('team-aaa111', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:00:00Z' }),
    member('team-bbb222', 'buyer@corp.example', { role: 'owner', created_at: '2015-01-01T00:03:00Z' }), // 3 min later: a race
  );
  const loserKept = () => db.tables.mi_beta_team_members.some((m) => m.workspace_id === 'team-bbb222' && m.user_email === 'buyer@corp.example');

  it('control: an EMPTY race duplicate is still folded in', async () => {
    race();
    expect(await convergeBuyerTeams('buyer@corp.example', getAppSupabase())).toBe('team-aaa111');
    expect(loserKept()).toBe(false);
  });
  for (const [table, row] of [
    ['mi_beta_market_focuses', { id: 'f1', user_email: 'buyer@corp.example', workspace_id: 'team-bbb222' }],
    ['mi_beta_workspace_settings', { id: 's1', workspace_id: 'team-bbb222', company_name: 'Corp' }],
    ['pipeline_saved_views', { id: 'v1', created_by: 'buyer@corp.example', workspace_id: 'team-bbb222' }],
    ['mi_beta_comments', { id: 'c1', user_email: 'buyer@corp.example', workspace_id: 'team-bbb222' }],
    ['mi_beta_activity', { id: 'a1', user_email: 'buyer@corp.example', workspace_id: 'team-bbb222', action: 'deleted' }],
    ['mi_beta_pursuit_activity', { id: 'pa1', workspace_id: 'team-bbb222' }],
  ] as const) {
    it(`(1) a race duplicate holding only a ${table} row is a used workspace: left alone`, async () => {
      race();
      db.tables[table].push({ ...row });
      await convergeBuyerTeams('buyer@corp.example', getAppSupabase());
      expect(loserKept()).toBe(true);
    });
  }
  it('(2) a teammate who joins while the duplicate is being removed: the buyer\'s membership is restored', async () => {
    race();
    db.onDelete = (table) => {
      if (table !== 'mi_beta_team_members') return;
      db.onDelete = null;
      db.tables.mi_beta_team_members.push(member('team-bbb222', 'mate@corp.example', { invited_by: 'buyer@corp.example' }));
    };
    await convergeBuyerTeams('buyer@corp.example', getAppSupabase());
    expect(loserKept()).toBe(true);
    expect(db.tables.mi_beta_team_members.filter((m) => m.workspace_id === 'team-bbb222')).toHaveLength(2);
  });
  it('(2) a record saved in the duplicate while it is being removed: the buyer\'s membership is restored', async () => {
    race();
    db.onDelete = (table) => {
      if (table !== 'mi_beta_team_members') return;
      db.onDelete = null;
      db.tables.user_pipeline.push({ id: 'p9', user_email: 'buyer@corp.example', workspace_id: 'team-bbb222' });
    };
    await convergeBuyerTeams('buyer@corp.example', getAppSupabase());
    expect(loserKept()).toBe(true);
  });
});

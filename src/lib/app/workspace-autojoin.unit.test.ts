/**
 * Workspace auto-join limited to explicit membership (Release Bay, HIGH, 2026-12-06).
 * The old rule put every user of a non-personal email domain into ONE workspace keyed by the domain, with no invite,
 * and a shared workspace grants pursuit reads. Now: a new user starts in their own (email-keyed) workspace; an existing
 * auto-joined membership in a workspace others also auto-joined is not used; invites, provisioned teams and coach
 * contexts are unchanged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, writes: [] as string[], failNeq: false, failMemberLookup: false }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async () => ({ error: null }),
    from: (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      let lim: number | null = null;
      let pending: { kind: 'update' | 'upsert'; payload: Row } | null = null;
      const rows = () => (db.tables[table] ||= []);
      const result = () => { let out = rows().filter((r) => filters.every((f) => f(r))); if (lim != null) out = out.slice(0, lim); return out; };
      const apply = () => {
        if (!pending) return result();
        db.writes.push(`${pending.kind}:${table}`);
        if (pending.kind === 'update') { const hit = result(); hit.forEach((r) => Object.assign(r, pending!.payload)); return hit; }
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
        maybeSingle: async () => (db.failMemberLookup && table === 'mi_beta_team_members' ? { data: null, error: { message: 'boom' } } : { data: apply()[0] ?? null, error: null }),
        single: async () => ({ data: apply()[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => res(b.__fail ? { data: null, error: { message: 'boom' } } : { data: apply(), error: null }),
      };
      return b;
    },
  }),
}));

import { canCallerTouchRow, ensureWorkspaceMember, provisionTeamWorkspace, resolveActiveWorkspace, rowsVisibleToCaller, WorkspaceAccessUnknownError } from './workspace';
import { canAccessPursuit } from '@/lib/proposal/pursuit-access';

const noHeaders = { headers: { get: () => null } };
const member = (workspace_id: string, user_email: string, o: Row = {}) => ({ id: `${workspace_id}:${user_email}`, workspace_id, user_email, role: 'member', status: 'active', invited_by: null, created_at: '2015-01-01T00:00:00Z', ...o });

beforeEach(() => { db.tables = { mi_beta_team_members: [], user_profiles: [], org_clients: [], org_members: [], user_pipeline: [], user_teaming_partners: [], user_target_list: [] }; db.writes = []; db.failNeq = false; db.failMemberLookup = false; });

describe('new users are never auto-joined to a domain workspace', () => {
  it('a brand-new user on a shared provider gets their OWN workspace (the email), not the domain', async () => {
    db.tables.mi_beta_team_members.push(member('sharedmail.example', 'first@sharedmail.example', { role: 'owner' }));
    const r = await ensureWorkspaceMember('second@sharedmail.example');
    expect(r.workspaceId).toBe('second@sharedmail.example');
    expect(db.tables.mi_beta_team_members.find((m) => m.user_email === 'second@sharedmail.example')).toMatchObject({ workspace_id: 'second@sharedmail.example', role: 'owner' });
  });
  it('an invited teammate joins the inviter\'s workspace (unchanged)', async () => {
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'new@other.example', { status: 'invited', invited_by: 'boss@acme.example' }));
    expect((await ensureWorkspaceMember('new@other.example')).workspaceId).toBe('acme.example');
  });
});

describe('existing auto-joined members are protected in code (no data write)', () => {
  beforeEach(() => {
    db.tables.mi_beta_team_members.push(
      member('sharedmail.example', 'alice@sharedmail.example', { role: 'owner' }),
      member('sharedmail.example', 'bob@sharedmail.example', { role: 'member' }),
    );
  });
  it('an auto-joined member of a shared domain workspace resolves to their own workspace, writing nothing', async () => {
    const r = await resolveActiveWorkspace('bob@sharedmail.example', noHeaders);
    expect(r).toEqual({ workspaceId: 'bob@sharedmail.example', asClient: false });
    const a = await resolveActiveWorkspace('alice@sharedmail.example', noHeaders); // the auto-created "owner" too
    expect(a.workspaceId).toBe('alice@sharedmail.example');
    expect(db.writes).toEqual([]);
  });
  it('a stranger on the same domain cannot read another\'s pursuit; the author still can (by user_email)', async () => {
    const pursuit = { user_email: 'alice@sharedmail.example', workspace_id: 'sharedmail.example' };
    expect(await canAccessPursuit(pursuit, 'bob@sharedmail.example', noHeaders)).toBe(false);
    expect(await canAccessPursuit(pursuit, 'alice@sharedmail.example', noHeaders)).toBe(true);
  });
});

describe('no lockout: invited teams, provisioned teams, solo users and coaches keep access', () => {
  it('an invitee and the inviting owner share the workspace and can read each other\'s pursuits', async () => {
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'mate@acme.example', { invited_by: 'boss@acme.example' }));
    expect((await resolveActiveWorkspace('boss@acme.example', noHeaders)).workspaceId).toBe('acme.example');
    expect((await resolveActiveWorkspace('mate@acme.example', noHeaders)).workspaceId).toBe('acme.example');
    expect(await canAccessPursuit({ user_email: 'mate@acme.example', workspace_id: 'acme.example' }, 'boss@acme.example', noHeaders)).toBe(true);
    expect(await canAccessPursuit({ user_email: 'boss@acme.example', workspace_id: 'acme.example' }, 'mate@acme.example', noHeaders)).toBe(true);
  });
  it('an auto-joined stranger in an explicit team workspace is not readable by the team (author must be a real member)', async () => {
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'mate@acme.example', { invited_by: 'boss@acme.example' }), member('acme.example', 'stranger@acme.example'));
    expect(await canAccessPursuit({ user_email: 'stranger@acme.example', workspace_id: 'acme.example' }, 'boss@acme.example', noHeaders)).toBe(false);
    expect((await resolveActiveWorkspace('stranger@acme.example', noHeaders)).workspaceId).toBe('stranger@acme.example');
  });
  it('Team access ALONE never keeps a domain workspace others auto-joined; team-<id> workspaces are explicit', async () => {
    db.tables.mi_beta_team_members.push(member('corp.example', 'owner@corp.example', { role: 'owner' }), member('corp.example', 'auto@corp.example'));
    db.tables.user_profiles.push({ email: 'owner@corp.example', access_team: true });
    expect((await resolveActiveWorkspace('owner@corp.example', noHeaders)).workspaceId).toBe('owner@corp.example');
    db.tables.mi_beta_team_members.push(member('team-abc123', 'p@example.com', { role: 'owner' }), member('team-abc123', 'q@example.com'));
    expect((await resolveActiveWorkspace('q@example.com', noHeaders)).workspaceId).toBe('team-abc123');
  });
  it('a solo company user keeps their domain workspace (nothing shared), so their own records stay in place', async () => {
    db.tables.mi_beta_team_members.push(member('solo.example', 'me@solo.example', { role: 'owner' }));
    expect((await resolveActiveWorkspace('me@solo.example', noHeaders)).workspaceId).toBe('solo.example');
  });
  it('an authorized coach still operates in the client workspace (x-active-workspace)', async () => {
    db.tables.org_clients.push({ org_id: 'o1', workspace_id: 'client-ws', status: 'active', assigned_coach: 'coach@coaching.example' });
    db.tables.org_members.push({ org_id: 'o1', user_email: 'coach@coaching.example', status: 'active', role: 'coach' });
    const req = { headers: { get: (h: string) => (h === 'x-active-workspace' ? 'client-ws' : null) } };
    expect(await resolveActiveWorkspace('coach@coaching.example', req)).toEqual({ workspaceId: 'client-ws', asClient: true });
    expect(await canAccessPursuit({ user_email: 'client@biz.example', workspace_id: 'client-ws' }, 'coach@coaching.example', req)).toBe(true);
  });
  it('a member from ANOTHER domain (an older invite with no invited_by) keeps the team; the owner needs an invite they sent', async () => {
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'partner@elsewhere.example'));
    expect((await resolveActiveWorkspace('partner@elsewhere.example', noHeaders)).workspaceId).toBe('acme.example');
    // Reviewer A: the owner role proves nothing, and an unattributed member is not proof the owner invited them.
    expect((await resolveActiveWorkspace('boss@acme.example', noHeaders)).workspaceId).toBe('boss@acme.example');
  });
});

describe('Codex hardening', () => {
  it('a legacy DOMAIN that merely starts with "team-" is not a provisioned team', async () => {
    db.tables.mi_beta_team_members.push(member('team-example.com', 'a@team-example.com', { role: 'owner' }), member('team-example.com', 'b@team-example.com'));
    expect((await resolveActiveWorkspace('b@team-example.com', noHeaders)).workspaceId).toBe('b@team-example.com');
  });
  it('a failed peer lookup is never "solo": it is UNKNOWN and raises (the route answers 503), never a personal fallback', async () => {
    db.tables.mi_beta_team_members.push(member('solo.example', 'me@solo.example', { role: 'owner' }));
    db.failNeq = true;
    await expect(resolveActiveWorkspace('me@solo.example', noHeaders)).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
  });
  it('buying Team never claims a domain workspace other people are already in (a fresh team-<id>)', async () => {
    db.tables.mi_beta_team_members.push(member('corp.example', 'auto@corp.example', { role: 'owner' }));
    const r = await provisionTeamWorkspace('buyer@corp.example');
    expect(r.workspaceId).toMatch(/^team-[^.@]+$/);
    // two buyers on one unused domain: each gets a FRESH team, never both owners of the domain (no race to win)
    const [a, b] = await Promise.all([provisionTeamWorkspace('one@fresh.example'), provisionTeamWorkspace('two@fresh.example')]);
    expect(a.workspaceId).toMatch(/^team-[^.@]+$/);
    expect(b.workspaceId).toMatch(/^team-[^.@]+$/);
    expect(a.workspaceId).not.toBe(b.workspaceId);
  });
  it('an explicit team membership wins over an older solo domain workspace', async () => {
    db.tables.mi_beta_team_members.push(
      member('mine.example', 'me@mine.example', { role: 'owner', created_at: '2014-01-01T00:00:00Z' }),
      member('acme.example', 'boss@acme.example', { role: 'owner' }),
      member('acme.example', 'me@mine.example', { invited_by: 'boss@acme.example', created_at: '2015-06-01T00:00:00Z' }),
    );
    expect((await resolveActiveWorkspace('me@mine.example', noHeaders)).workspaceId).toBe('acme.example');
  });
  it('the comments route checks access with canAccessPursuit (no bare workspace equality)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(`${process.cwd()}/src/app/api/app/comments/route.ts`, 'utf8');
    expect(src.match(/await canAccessPursuit\(pipelineItem/g)?.length).toBe(2);
    expect(src).not.toMatch(/pipelineItem\.workspace_id === workspaceId/);
  });
});

describe('round 2 (Codex + Reviewers A/B)', () => {
  it('the "owner" role proves nothing: an accidental first-user owner is explicit only if THEY invited someone', async () => {
    db.tables.mi_beta_team_members.push(
      member('dom.example', 'first@dom.example', { role: 'owner' }),          // made owner by the old auto-join
      member('dom.example', 'auto@dom.example'),
      member('dom.example', 'guest@away.example', { invited_by: 'someone@else.example' }), // invited, but not by the owner
    );
    expect((await resolveActiveWorkspace('first@dom.example', noHeaders)).workspaceId).toBe('first@dom.example');
    db.tables.mi_beta_team_members.push(member('dom.example', 'mate@dom.example', { invited_by: 'first@dom.example' }));
    expect((await resolveActiveWorkspace('first@dom.example', noHeaders)).workspaceId).toBe('dom.example');
  });
  it('an auto-joined member who upgrades never "reuses" the domain workspace: a fresh team', async () => {
    db.tables.mi_beta_team_members.push(member('dom.example', 'boss@dom.example', { role: 'owner' }), member('dom.example', 'auto@dom.example', { role: 'admin' }));
    const r = await provisionTeamWorkspace('auto@dom.example');
    expect(r.workspaceId).toMatch(/^team-[^.@]+$/);
    expect(r.created).toBe(true);
  });
  it('list/feed reads keep only the caller\'s rows and rows of members who may share (focuses, pursuits, activity…)', async () => {
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'mate@acme.example', { invited_by: 'boss@acme.example' }), member('acme.example', 'stranger@acme.example'));
    const rows = [{ id: 1, user_email: 'mate@acme.example' }, { id: 2, user_email: 'stranger@acme.example' }, { id: 3, user_email: 'boss@acme.example' }];
    expect((await rowsVisibleToCaller(rows, 'boss@acme.example', 'acme.example')).map((r) => r.id)).toEqual([1, 3]);
    expect((await rowsVisibleToCaller(rows, 'boss@acme.example', 'acme.example', { asClient: true })).map((r) => r.id)).toEqual([1, 2, 3]); // coach client context
  });
  it('write guard: a teammate cannot edit/delete an auto-joined stranger\'s row; their own and a real member\'s, yes', async () => {
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'mate@acme.example', { invited_by: 'boss@acme.example' }), member('acme.example', 'stranger@acme.example'));
    db.tables.mi_beta_market_focuses = [{ id: 'f1', user_email: 'stranger@acme.example', workspace_id: 'acme.example' }, { id: 'f2', user_email: 'boss@acme.example', workspace_id: 'acme.example' }, { id: 'f3', user_email: 'mate@acme.example', workspace_id: 'acme.example' }];
    expect(await canCallerTouchRow('mi_beta_market_focuses', 'f1', 'mate@acme.example', 'acme.example')).toBe(false);
    expect(await canCallerTouchRow('mi_beta_market_focuses', 'f2', 'mate@acme.example', 'acme.example')).toBe(true);
    expect(await canCallerTouchRow('mi_beta_market_focuses', 'f3', 'mate@acme.example', 'acme.example')).toBe(true);
  });
  it('remove-pursuit never deletes a pursuit whose author may not share the workspace', async () => {
    const { removeOwnedPursuit } = await import('@/lib/pipeline/remove-pursuit');
    const row = { id: 'p1', title: 't', stage: 'tracking', user_email: 'stranger@acme.example' };
    const deleted: string[] = [];
    const fakeDb = { from: () => { const b: Record<string, unknown> = { select: () => b, eq: () => b, or: () => b, limit: async () => ({ data: [row], error: null }), delete: () => ({ eq: () => ({ or: async () => { deleted.push('p1'); return { error: null }; } }) }) }; return b; } } as never;
    const r = await removeOwnedPursuit(fakeDb, { workspaceId: 'acme.example', email: 'mate@acme.example' }, { id: 'p1' }, async () => false);
    expect(r).toEqual({ kind: 'not_found' });
    expect(deleted).toEqual([]);
  });
  it('the routes that read by workspace use the author rule (source check)', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, 'utf8');
    for (const p of ['src/app/api/pipeline/route.ts', 'src/app/api/teaming/route.ts', 'src/app/api/app/market-focus/route.ts', 'src/app/api/app/relationships/route.ts', 'src/app/api/app/pipeline-views/route.ts', 'src/app/api/app/workspace/route.ts']) {
      expect(read(p), p).toMatch(/rowsVisibleToCaller\(/);
    }
    const admin = read('src/app/api/admin/provision-team-workspace/route.ts');
    expect(admin).toMatch(/ownedTeamWorkspaceId\(owner\)\) \?\? freshTeamWorkspaceId\(\)/);
    expect(admin).not.toMatch(/= getWorkspaceId\(owner\)/);
  });
});

describe('round 3 (Codex round 2 + Reviewer B)', () => {
  const team = () => db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'mate@acme.example', { invited_by: 'boss@acme.example' }), member('acme.example', 'stranger@acme.example'));
  it('(1) comments: an auto-joined stranger\'s comment (and email) is hidden; the pursuit owner\'s always shows', async () => {
    team();
    const comments = [{ id: 'c1', user_email: 'stranger@acme.example' }, { id: 'c2', user_email: 'owner@solo.example' }, { id: 'c3', user_email: 'boss@acme.example' }];
    const out = await rowsVisibleToCaller(comments, 'mate@acme.example', 'acme.example', { alsoAllow: ['owner@solo.example'] });
    expect(out.map((c) => c.id)).toEqual(['c2', 'c3']);
  });
  it('(3) a failed membership lookup is UNKNOWN: rowsVisibleToCaller throws, never silently hides rows (no confident 0)', async () => {
    team();
    db.failMemberLookup = true;
    await expect(rowsVisibleToCaller([{ user_email: 'boss@acme.example' }], 'mate@acme.example', 'acme.example')).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
    // the caller's own rows need no lookup and still show
    expect(await rowsVisibleToCaller([{ user_email: 'mate@acme.example' }], 'mate@acme.example', 'acme.example')).toHaveLength(1);
    // a write guard on unknown raises too (the route answers 503 "couldn't check access", never "not found")
    db.tables.mi_beta_market_focuses = [{ id: 'f9', user_email: 'boss@acme.example', workspace_id: 'acme.example' }];
    await expect(canCallerTouchRow('mi_beta_market_focuses', 'f9', 'mate@acme.example', 'acme.example')).rejects.toBeInstanceOf(WorkspaceAccessUnknownError);
  });
  it('(2) links re-check the pursuit\'s CURRENT access; (4) the dry run never prints a partial sum; (R1) a stranger actor is blanked; comments use the owner allowance', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, 'utf8');
    const rel = read('src/app/api/app/relationships/route.ts');
    expect(rel).toMatch(/user_pipeline\(id,title,agency,stage,user_email,workspace_id\)/);
    expect(rel).toMatch(/await canAccessPursuit\(\{ user_email: p\.user_email \?\? null, workspace_id: p\.workspace_id \?\? null \}/);
    expect(read('scripts/workspace-autojoin-dryrun.ts')).toMatch(/unknown \(\$\{failed\[t\]\} count\(s\) could not be read; a partial sum is not a total\)/);
    const ws = read('src/app/api/app/workspace/route.ts');
    expect(ws).toMatch(/actor_email && !actorOk\.has\(String\(a\.actor_email\)\.toLowerCase\(\)\) \? \{ \.\.\.a, actor_email: null \}/);
    expect(read('src/app/api/app/comments/route.ts')).toMatch(/alsoAllow: \[pipelineItem\.user_email\]/);
  });
});


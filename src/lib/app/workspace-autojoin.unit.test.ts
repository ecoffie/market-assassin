/**
 * Workspace auto-join limited to explicit membership (Release Bay, HIGH, 2026-12-06).
 * The old rule put every user of a non-personal email domain into ONE workspace keyed by the domain, with no invite,
 * and a shared workspace grants pursuit reads. Now: a new user starts in their own (email-keyed) workspace; an existing
 * auto-joined membership in a workspace others also auto-joined is not used; invites, provisioned teams and coach
 * contexts are unchanged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, writes: [] as string[], failNeq: false }));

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
        maybeSingle: async () => ({ data: apply()[0] ?? null, error: null }),
        single: async () => ({ data: apply()[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => res(b.__fail ? { data: null, error: { message: 'boom' } } : { data: apply(), error: null }),
      };
      return b;
    },
  }),
}));

import { ensureWorkspaceMember, provisionTeamWorkspace, resolveActiveWorkspace } from './workspace';
import { canAccessPursuit } from '@/lib/proposal/pursuit-access';

const noHeaders = { headers: { get: () => null } };
const member = (workspace_id: string, user_email: string, o: Row = {}) => ({ id: `${workspace_id}:${user_email}`, workspace_id, user_email, role: 'member', status: 'active', invited_by: null, created_at: '2015-01-01T00:00:00Z', ...o });

beforeEach(() => { db.tables = { mi_beta_team_members: [], user_profiles: [], org_clients: [], org_members: [], user_pipeline: [], user_teaming_partners: [], user_target_list: [] }; db.writes = []; db.failNeq = false; });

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
  it('a Team-provisioned owner (access_team) keeps the team workspace; team-<id> workspaces are explicit', async () => {
    db.tables.mi_beta_team_members.push(member('corp.example', 'owner@corp.example', { role: 'owner' }), member('corp.example', 'auto@corp.example'));
    db.tables.user_profiles.push({ email: 'owner@corp.example', access_team: true });
    expect((await resolveActiveWorkspace('owner@corp.example', noHeaders)).workspaceId).toBe('corp.example');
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
  it('a member from ANOTHER domain (an older invite with no invited_by) keeps the team, and so does its owner', async () => {
    db.tables.mi_beta_team_members.push(member('acme.example', 'boss@acme.example', { role: 'owner' }), member('acme.example', 'partner@elsewhere.example'));
    expect((await resolveActiveWorkspace('partner@elsewhere.example', noHeaders)).workspaceId).toBe('acme.example');
    expect((await resolveActiveWorkspace('boss@acme.example', noHeaders)).workspaceId).toBe('acme.example');
  });
});

describe('Codex hardening', () => {
  it('a legacy DOMAIN that merely starts with "team-" is not a provisioned team', async () => {
    db.tables.mi_beta_team_members.push(member('team-example.com', 'a@team-example.com', { role: 'owner' }), member('team-example.com', 'b@team-example.com'));
    expect((await resolveActiveWorkspace('b@team-example.com', noHeaders)).workspaceId).toBe('b@team-example.com');
  });
  it('a failed peer lookup is never "solo" (fail closed)', async () => {
    db.tables.mi_beta_team_members.push(member('solo.example', 'me@solo.example', { role: 'owner' }));
    db.failNeq = true;
    expect((await resolveActiveWorkspace('me@solo.example', noHeaders)).workspaceId).toBe('me@solo.example');
  });
  it('buying Team never claims a domain workspace other people are already in (a fresh team-<id>)', async () => {
    db.tables.mi_beta_team_members.push(member('corp.example', 'auto@corp.example', { role: 'owner' }));
    const r = await provisionTeamWorkspace('buyer@corp.example');
    expect(r.workspaceId).toMatch(/^team-[^.@]+$/);
    const free = await provisionTeamWorkspace('first@fresh.example');
    expect(free.workspaceId).toBe('fresh.example'); // an unclaimed company domain is still the natural id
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


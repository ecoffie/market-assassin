/**
 * Route-level (Codex pre-check on the workspace follow-ups): GET /api/app/relationships returns a contact link only
 * when the contact is the caller's own or sits in the CURRENT workspace. A link left in client A's workspace after
 * the contact moved to client B is never returned to a coach working in client A.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';

type Row = Record<string, unknown>;
const t = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, usability: 'usable' as 'usable' | 'not_usable' | 'unknown', viaOwner: false, linkErr: false, rowCap: 1000 }));

vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: () => ({ ok: true }) }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));
vi.mock('@/lib/contractor-database', () => ({ searchContractors: async () => ({ contractors: [], total: 0 }) }));
vi.mock('@/lib/utils/command-info', () => ({ getAllCommands: () => [], getEnhancedAgencyInfo: () => null }));
vi.mock('@/lib/gov-contacts/contact-quality', () => ({ displayContactName: (x: unknown) => x }));
vi.mock('@/lib/proposal/pursuit-access', () => ({
  // When the test asks, defer to the route's owner-membership callback (the real canAccessPursuit does the same).
  canAccessPursuit: async (row: Row, _e: string, _r: unknown, _rw: unknown, ownerIsMember?: (o: string, w: string) => Promise<boolean>) =>
    t.viaOwner && ownerIsMember ? ownerIsMember(String(row.user_email), String(row.workspace_id)) : true,
}));
vi.mock('@/lib/app/workspace', async (orig) => ({
  ...(await orig<typeof import('@/lib/app/workspace')>()),
  // a coach authorized for client A
  resolveActiveWorkspace: async () => ({ workspaceId: 'client-a', asClient: true }),
  ensureWorkspaceMember: async () => ({ workspaceId: 'coach@coaching.example', member: null }),
  recordAppActivity: async () => {},
  memberUsabilityOf: async () => t.usability,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async () => ({ error: null }),
    from: (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      let win: [number, number] | null = null;
      let lim: number | null = null;
      let sorted = false;
      // PostgREST semantics: an un-ranged read is cut at the row cap; .range(from, to) returns that window.
      const rows = () => {
        let all = (t.tables[table] || []).filter((r) => filters.every((f) => f(r)));
        if (sorted) all = [...all].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        if (win) all = all.slice(win[0], win[1] + 1);
        return all.slice(0, Math.min(lim ?? Infinity, t.rowCap));
      };
      const err = () => (t.linkErr && table === 'mi_beta_contact_opportunity_links' ? { message: 'boom' } : null);
      const b: Record<string, unknown> = {
        select: () => b, not: () => b,
        // ids sort as strings, like a uuid/text primary key
        order: () => { sorted = true; return b; },
        limit: (n: number) => { lim = n; return b; },
        gt: (c: string, v: unknown) => { filters.push((r) => String(r[c]) > String(v)); return b; },
        range: (from: number, to: number) => { win = [from, to]; return b; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
        in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
        or: (expr: string) => {
          const parts = expr.split(',').map((p) => p.split('.eq.'));
          filters.push((r) => parts.some(([c, v]) => String(r[c]) === v));
          return b;
        },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => res(err() ? { data: null, error: err() } : { data: rows(), error: null }),
      };
      return b;
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
const pursuit = { id: 'p1', title: 'Roof repair', agency: 'Navy', stage: 'tracking', user_email: 'client@biz.example', workspace_id: 'client-a' };

beforeEach(() => {
  t.usability = 'usable'; t.viaOwner = false; t.linkErr = false; t.rowCap = 1000;
  t.tables = {
    mi_beta_contacts: [
      { id: 'c-moved', user_email: 'client@biz.example', workspace_id: 'client-b', full_name: 'Moved' },
      { id: 'c-here', user_email: 'client@biz.example', workspace_id: 'client-a', full_name: 'Here' },
      // the coach's OWN contact, now saved in another client's workspace
      { id: 'c-coach-moved', user_email: 'coach@coaching.example', workspace_id: 'client-b', full_name: 'Coach own' },
    ],
    mi_beta_contact_opportunity_links: [
      { id: 'l-moved', workspace_id: 'client-a', contact_id: 'c-moved', pipeline_id: 'p1', relationship_role: 'contact', user_pipeline: pursuit },
      { id: 'l-here', workspace_id: 'client-a', contact_id: 'c-here', pipeline_id: 'p1', relationship_role: 'contact', user_pipeline: pursuit },
      { id: 'l-coach-moved', workspace_id: 'client-a', contact_id: 'c-coach-moved', pipeline_id: 'p1', relationship_role: 'contact', user_pipeline: pursuit },
    ],
  };
});

describe('GET /api/app/relationships: links follow the contact\'s CURRENT workspace', () => {
  it('a link whose contact moved to another client is not returned (even the coach\'s OWN contact); a contact still here is', async () => {
    const { GET } = await import('./route');
    const res = await GET(new NextRequest('http://localhost/api/app/relationships?email=coach@coaching.example'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.links.map((l: { id: string }) => l.id)).toEqual(['l-here']);
  });

  it('an UNKNOWN pursuit-author membership marks the links partial (never a confident, possibly zero, count)', async () => {
    t.viaOwner = true;
    t.usability = 'unknown';
    const { GET } = await import('./route');
    const body = await (await GET(new NextRequest('http://localhost/api/app/relationships?email=coach@coaching.example'))).json();
    expect(body.links).toEqual([]);
    expect(body).toMatchObject({ partial: true, partialReason: 'pursuit_access_unknown' });
  });
  it('the panel shows a floor ("N+" or "—") when the links are partial', () => {
    const panel = readFileSync(`${process.cwd()}/src/components/app/panels/RelationshipsPanel.tsx`, 'utf8');
    expect(panel).toContain('setLinksPartial(data.partial === true);');
    expect(panel).toMatch(/linksPartial \? \(stats\.attached > 0 \? `\$\{stats\.attached\}\+` : '—'\) : stats\.attached/);
  });
  // #3105 item 3: a failed or capped link read is never presented as a complete list.
  it('a failed contact-link read marks the links partial (links_unreadable), never an empty complete list', async () => {
    t.linkErr = true;
    const { GET } = await import('./route');
    const body = await (await GET(new NextRequest('http://localhost/api/app/relationships?email=coach@coaching.example'))).json();
    expect(body.links).toEqual([]);
    expect(body).toMatchObject({ partial: true, partialReason: 'links_unreadable' });
  });
  it('more links than one page (1,000-row cap) are all read, page by page, and the result is not partial', async () => {
    const many = Array.from({ length: 1205 }, (_, i) => ({ id: `l-${String(i).padStart(5, '0')}`, workspace_id: 'client-a', contact_id: 'c-here', pipeline_id: 'p1', relationship_role: 'contact', user_pipeline: pursuit }));
    t.tables.mi_beta_contact_opportunity_links = many;
    const { GET } = await import('./route');
    const body = await (await GET(new NextRequest('http://localhost/api/app/relationships?email=coach@coaching.example'))).json();
    expect(body.links).toHaveLength(1205);
    expect(body.partial).toBeUndefined();
  });
  it('a row cap LOWER than the page size (500) still reads every link: a short page is not taken as the end', async () => {
    t.rowCap = 500;
    t.tables.mi_beta_contact_opportunity_links = Array.from({ length: 800 }, (_, i) => ({ id: `l-${String(i).padStart(5, '0')}`, workspace_id: 'client-a', contact_id: 'c-here', pipeline_id: 'p1', relationship_role: 'contact', user_pipeline: pursuit }));
    const { GET } = await import('./route');
    const body = await (await GET(new NextRequest('http://localhost/api/app/relationships?email=coach@coaching.example'))).json();
    expect(body.links).toHaveLength(800);
    expect(body.partial).toBeUndefined();
  });
});
